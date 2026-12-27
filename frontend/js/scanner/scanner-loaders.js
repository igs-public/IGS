/**
 * scanner-loaders.js — Script loaders and shared decode helpers
 * IGS Inventory App
 *
 * Exports: window.IGSScannerLoaders.createApi()
 * Provides: loadZxing, loadQrScannerLib, isZxingBlankFrame,
 *           loadQuagga, startQuaggaLocalizer
 */
window.IGSScannerLoaders = (function () {
  let _zxingLoadPromise       = null;
  let _qrScannerImportPromise = null;
  let _quaggaLoadPromise      = null;
  const _scannerDiagSeen      = new Map();
  const debug = window.IGSScannerDebug || function (...args) {
    if (window.IGS_SCANNER_DEBUG) console.log(...args);
  };

  function captureScanner(action, err, options = {}) {
    const message = err?.message || String(err || action);
    const throttleMs = options.throttleMs ?? 30000;
    const key = `${action}:${message}`;
    const now = Date.now();
    const last = _scannerDiagSeen.get(key) || 0;
    if (throttleMs !== 0 && now - last < throttleMs) return;
    _scannerDiagSeen.set(key, now);

    const extra = options.extra || {};
    if (window.IGSDiagnostics?.capture) {
      window.IGSDiagnostics.capture(`scanner:${action}`, err instanceof Error ? err : new Error(message), {
        toast: false,
        level: options.level || 'warn',
        extra,
      });
      return;
    }

    try {
      fetch('/api/client-log', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: `scanner:${action}`,
          level: options.level || 'warn',
          message,
          detail: extra,
        }),
      }).catch(() => {});
    } catch (_) {}
  }


  function loadZxing() {
    if (_zxingLoadPromise) return _zxingLoadPromise;
    _zxingLoadPromise = new Promise((resolve, reject) => {
      if (window.ZXingBrowser) { resolve(window.ZXingBrowser); return; }
      const script = document.createElement('script');
      script.src = '/vendor/zxing/zxing-browser.umd.min.js';
      script.onload = () => {
        if (window.ZXingBrowser) {
          resolve(window.ZXingBrowser);
        } else {
          const ns = window.ZXing || window.ZXingBrowser;
          if (ns) { window.ZXingBrowser = ns; resolve(ns); }
          else reject(new Error('ZXing UMD loaded but window.ZXingBrowser not found'));
        }
      };
      script.onerror = () => {
        _zxingLoadPromise = null;
        reject(new Error('Local ZXing bundle unavailable'));
      };
      document.head.appendChild(script);
    });
    return _zxingLoadPromise;
  }

  // ──────────────────────────────────────────────────────────────────────
  // nimiq/qr-scanner loader — last-resort QR-only fallback
  // ──────────────────────────────────────────────────────────────────────
  function loadQrScannerLib() {
    if (_qrScannerImportPromise) return _qrScannerImportPromise;
    _qrScannerImportPromise = import('/vendor/qr-scanner/qr-scanner.min.js')
      .then(mod => {
        const QrScanner = mod.default;
        window.QrScanner = QrScanner;
        return QrScanner;
      })
      .catch(err => {
        _qrScannerImportPromise = null;
        throw err;
      });
    return _qrScannerImportPromise;
  }

  // ──────────────────────────────────────────────────────────────────────
  // isZxingBlankFrame — returns true for errors that are normal "nothing
  // found this frame" noise from ZXing.
  // ──────────────────────────────────────────────────────────────────────
  function isZxingBlankFrame(err) {
    if (!err) return false;
    if (err.name === 'NotFoundException') return true;
    const msg = err.message || '';
    return msg.includes('No MultiFormat Readers') ||
           msg.includes('No barcode or QR code detected');
  }

  // ──────────────────────────────────────────────────────────────────────
  // Quagga2 loader
  // ──────────────────────────────────────────────────────────────────────
  function loadQuagga() {
    if (_quaggaLoadPromise) return _quaggaLoadPromise;
    _quaggaLoadPromise = new Promise((resolve, reject) => {
      if (window.Quagga) { resolve(window.Quagga); return; }
      const s = document.createElement('script');
      s.src = '/vendor/quagga/quagga.min.js';
      s.onload  = () => { if (window.Quagga) resolve(window.Quagga); else reject(new Error('Quagga2 loaded but window.Quagga not found')); };
      s.onerror = () => {
        _quaggaLoadPromise = null;
        reject(new Error('Local Quagga2 bundle unavailable'));
      };
      document.head.appendChild(s);
    });
    return _quaggaLoadPromise;
  }

  // ──────────────────────────────────────────────────────────────────────
  // Quagga2 localizer
  //
  // Runs Quagga2 in "locate-only" mode — we only care about WHERE the
  // barcode is (its bounding box / corner points), not its decoded value.
  // The decoded value comes from ZXing which is more accurate for ITF tags.
  //
  // Returns: { getLastBox(), stop() }
  //   getLastBox() → null | { x, y, w, h } in VIDEO pixel coordinates,
  //                  padded by PAD pixels on each side.
  // ──────────────────────────────────────────────────────────────────────
  async function startQuaggaLocalizer(videoEl) {
    const Quagga = await loadQuagga();
    let _stopped  = false;
    let _lastBox  = null;   // { x, y, w, h } in video px — null until first detect
    let _lastBoxTs = 0;
    const BOX_TTL_MS = 1200; // discard a stale box after this many ms

    // ── Bbox stability filter ─────────────────────────────────────────────
    // Quagga fires false-positive detections on shelf textures and packaging
    // patterns.  We only promote a box to _lastBox once it has been
    // Sliding-window consensus: we keep the last WINDOW_SIZE Quagga boxes and
    // consider the localizer "stable" once all boxes in the window share the
    // same rough region (centre-drift < STABLE_JITTER AND area-ratio < STABLE_AREA_RATIO).
    // The published _lastBox is the component-wise median of the window, so
    // natural frame-to-frame oscillation (the bug we saw in the logs where
    // Quagga alternated between two valid reads ~58 px apart) gets averaged
    // out instead of repeatedly resetting the counter.
    const WINDOW_SIZE        = 3;   // frames to keep in the sliding window
    const STABLE_JITTER      = 120; // px — max centre-point drift vs window median (relaxed)
    const STABLE_AREA_RATIO  = 3.0; // max area ratio vs window median (relaxed)
    // Minimum plausible barcode region in video pixels (filters out 1-line noise)
    const MIN_BOX_W = 80;
    const MIN_BOX_H = 20;
    let _window = [];  // sliding window of recent raw boxes (up to WINDOW_SIZE)
    let _stableFrom = 0; // timestamp when the bbox first became stable (resets on flush)

    await new Promise((resolve, reject) => {
      Quagga.init({
        inputStream: {
          type: 'LiveStream',
          target: videoEl,
          constraints: { facingMode: 'environment', advanced: [{ exposureMode: 'continuous', whiteBalanceMode: 'continuous' }] },
          // Full frame for location; ZXing will decode the tight crop.
          area: { top: '0%', right: '0%', bottom: '0%', left: '0%' },
        },
        locator: {
          patchSize: 'large',
          halfSample: true,   // faster location pass — we only need bbox, not decode quality
        },
        numOfWorkers: 0,
        frequency: 8,         // ~8 fps location checks — light enough for iOS
        decoder: {
          // Enhanced reader set for shelf tag detection (ITF-14, Code128, EAN, etc.)
          // We're only locating (finding bbox), not decoding. Quagga needs readers to find boxes.
          // Added UPC and EAN readers to improve detection on retail shelf labels.
          readers: [
            'i2of5_reader',      // ITF / ITF-14 primary reader
            'code_128_reader',   // Code128 backup
            'ean_reader',        // EAN-13 / EAN-8 for product barcodes
            'upc_reader',        // UPC-A / UPC-E for shelf tags
            'code_39_reader',    // Code39 as additional fallback
          ],
          multiple: false,
        },
        locate: true,
      }, (err) => {
        if (err) { reject(err); return; }
        resolve();
      });
    });

    Quagga.start();

    // onProcessed fires after every frame regardless of whether a code was
    // found — it includes the raw location result (boxes) even on partial detects.
    Quagga.onProcessed((data) => {
      if (_stopped) return;
      // data.boxes is an array of located candidate regions (corner quads).
      // data.box  is the single best candidate Quagga selected.
      const box = data && (data.box || (data.boxes && data.boxes[0]));
      if (!box) return;

      // box is an array of 4 [x,y] corner points in the INPUT image space.
      // Convert to an axis-aligned bounding rect in VIDEO pixel space.
      // Quagga's inputStream scales the video down internally (halfSample=true
      // gives ~0.5× scale). We need to recover the scale factor.
      // Quagga exposes the canvas it draws into via Quagga.canvas.dom.image.
      const quaggaCanvas = Quagga.canvas && Quagga.canvas.dom && Quagga.canvas.dom.image;
      const scaleX = quaggaCanvas ? (videoEl.videoWidth  / quaggaCanvas.width)  : 1;
      const scaleY = quaggaCanvas ? (videoEl.videoHeight / quaggaCanvas.height) : 1;

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const pt of box) {
        minX = Math.min(minX, pt[0] * scaleX);
        minY = Math.min(minY, pt[1] * scaleY);
        maxX = Math.max(maxX, pt[0] * scaleX);
        maxY = Math.max(maxY, pt[1] * scaleY);
      }

      const PAD = 28;   // px padding around the detected region before ZXing decodes
      const rawBox = {
        x: Math.max(0, Math.round(minX - PAD)),
        y: Math.max(0, Math.round(minY - PAD)),
        w: Math.round(maxX - minX + PAD * 2),
        h: Math.round(maxY - minY + PAD * 2),
      };
      // ── Stability gate (sliding-window median) ───────────────────────
      // 0. Phantom guard — Quagga emits a degenerate all-zero box every frame
      //    (all corners at origin → padded to ~56×56 at 0,0). Silently skip it
      //    without resetting the window so real detections aren't disrupted.
      if (rawBox.x === 0 && rawBox.y === 0 && rawBox.w <= PAD * 2 + 4 && rawBox.h <= PAD * 2 + 4) {
        return;
      }

      debug('[Quagga-loc] raw detection:', { w: rawBox.w, h: rawBox.h, aspect: (rawBox.w / rawBox.h).toFixed(2) });

      // 1. Minimum size — ignore tiny noise detections
      if (rawBox.w < MIN_BOX_W || rawBox.h < MIN_BOX_H) {
        debug('[Quagga-loc] rejected (too small):', rawBox);
        _window = []; _stableFrom = 0;
        return;
      }

      // 1b. Aspect ratio — barcodes are wide, not square.
      //     Lowered to 1.2 to catch ITF shelf tags which Quagga tends to
      //     detect with a slightly squarer box due to bearer bars.
      const rawAspect = rawBox.w / rawBox.h;
      if (rawAspect < 1.2) {
        debug('[Quagga-loc] rejected (too square, aspect=' + rawAspect.toFixed(2) + '):', rawBox);
        _window = []; _stableFrom = 0;
        return;
      }

      // 2. Push into sliding window, capped at WINDOW_SIZE
      _window.push(rawBox);
      if (_window.length > WINDOW_SIZE) _window.shift();

      // 3. Need at least half the window filled before we evaluate
      if (_window.length < Math.ceil(WINDOW_SIZE / 2)) return;

      // 4. Compute component-wise median of the window
      const sorted = (arr) => [...arr].sort((a, b) => a - b);
      const median = (arr) => {
        const s = sorted(arr); const m = Math.floor(s.length / 2);
        return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
      };
      const medBox = {
        x: Math.round(median(_window.map(b => b.x))),
        y: Math.round(median(_window.map(b => b.y))),
        w: Math.round(median(_window.map(b => b.w))),
        h: Math.round(median(_window.map(b => b.h))),
      };

      // 5. Check that the newest raw box isn't too far from the median
      //    (guards against a sudden completely different detection polluting the window)
      const medCx = medBox.x + medBox.w / 2;
      const medCy = medBox.y + medBox.h / 2;
      const curCx = rawBox.x + rawBox.w / 2;
      const curCy = rawBox.y + rawBox.h / 2;
      const drift = Math.sqrt((curCx - medCx) ** 2 + (curCy - medCy) ** 2);
      const medArea = medBox.w * medBox.h;
      const curArea = rawBox.w * rawBox.h;
      const areaRatio = medArea > 0 ? Math.max(medArea, curArea) / Math.min(medArea, curArea) : Infinity;

      if (drift > STABLE_JITTER || areaRatio > STABLE_AREA_RATIO) {
        // New detection is very different — flush and start fresh
        _window = [rawBox]; _stableFrom = 0;
        return;
      }

      // 6. Publish the median box — smooth, stable, not jittery
      _lastBox   = medBox;
      _lastBoxTs = Date.now();
      if (!_stableFrom) _stableFrom = _lastBoxTs; // first stable frame in this run
      debug('[Quagga-loc] box (video px) ✓ stable:', _lastBox);
    });

    return {
      getLastBox() {
        if (!_lastBox) return null;
        if (Date.now() - _lastBoxTs > BOX_TTL_MS) return null; // stale
        return _lastBox;
      },
      getStableAge() {
        // How long (ms) the bbox has been continuously stable. 0 if not yet stable.
        return _stableFrom ? Date.now() - _stableFrom : 0;
      },
      invalidateBox() {
        // Called after a stream restart so ZXing falls back to fixed-centre
        // while the new stream warms up and Quagga re-locks.
        _lastBox = null;
        _lastBoxTs = 0;
        _stableFrom = 0;
      },
      stop() {
        _stopped = true;
        try { Quagga.stop(); } catch {}
      },
    };
  }

  return {
    createApi() {
      return {
        loadZxing,
        loadQrScannerLib,
        isZxingBlankFrame,
        captureScanner,
        loadQuagga,
        startQuaggaLocalizer,
      };
    }
  };
})();
