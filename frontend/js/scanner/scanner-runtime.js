/**
 * scanner-runtime.js — Inline scanner implementation (openInlineScanner)
 * IGS Inventory App
 *
 * Exports: window.IGSScannerRuntime.createApi()
 * Provides: openInlineScanner, startZxingOnVideo
 * Depends on: window.IGSScannerLoaders, window.IGSBarcode
 */
window.IGSScannerRuntime = (function () {
  const { loadZxing, loadQrScannerLib, isZxingBlankFrame, loadQuagga, startQuaggaLocalizer } =
    (window.IGSScannerLoaders && window.IGSScannerLoaders.createApi()) || {};
  const captureScanner = (window.IGSScannerLoaders && window.IGSScannerLoaders.createApi().captureScanner)
    || function () {};
  const debug = window.IGSScannerDebug || function (...args) {
    if (window.IGS_SCANNER_DEBUG) console.log(...args);
  };

  const QR_PREFIX = 'IGS:ITEM-';
  const ALL_FORMATS = [
    'qr_code',
    'ean_13', 'ean_8',
    'upc_a', 'upc_e',
    'code_128', 'code_39', 'code_93',
    'itf', 'codabar',
    'pdf417',
  ];

  async function getItemById(id) {
    if (window.DB && typeof window.DB.getItemById === 'function') return window.DB.getItemById(id);
    if (typeof window.getItemById === 'function') return window.getItemById(id);
    throw new Error('Item lookup API unavailable');
  }

  function reportScanner(message, detail, level) {
    captureScanner(message, new Error(message), {
      level: level || 'info',
      extra: detail || {},
      throttleMs: level === 'error' ? 30000 : 120000,
    });
  }

  // ── startZxingOnVideo — attaches ZXing reader to a live <video> element ──
  async function startZxingOnVideo(videoEl, onDecode, onError, localizer) {
    const ZXING_INTERVAL_MS = 100;
    const ZXing = await loadZxing();
    const Reader = ZXing.BrowserMultiFormatReader || ZXing.browser?.BrowserMultiFormatReader;
    if (!Reader) throw new Error('BrowserMultiFormatReader not found in ZXing bundle');
    const reader = new Reader();
    let _stopped  = false;
    let _zxTimer  = null;
    const listeners = new AbortController();

    // crop-canvas for canvas-mode decode
    const _cropCanvas = document.createElement('canvas');

    async function _decodeCrop() {
      if (_stopped || videoEl.readyState < videoEl.HAVE_ENOUGH_DATA) return;
      try {
        const box = localizer?.getLastBox?.();
        const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
        // Quagga returns video-pixel bounds, not normalized coordinates.
        const sx = Math.max(0, Math.round(box ? box.x - box.w * 0.15 : vw * 0.1));
        const sy = Math.max(0, Math.round(box ? box.y - box.h * 0.1 : vh * 0.1));
        const sw = Math.min(vw - sx, Math.round(box ? box.w * 1.3 : vw * 0.8));
        const sh = Math.min(vh - sy, Math.round(box ? box.h * 1.2 : vh * 0.8));
        if (sw <= 0 || sh <= 0) return;
        if (_cropCanvas.width !== sw) _cropCanvas.width = sw;
        if (_cropCanvas.height !== sh) _cropCanvas.height = sh;
        const ctx = _cropCanvas.getContext('2d');
        ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, sw, sh);
        const result = await reader.decodeFromCanvas(_cropCanvas);
        if (result && !_stopped) await onDecode(result.getText());
      } catch (err) {
        if (!isZxingBlankFrame(err)) captureScanner('zxing-rotation-decode', err, { level: 'warn' });
      }
    }

    function attachZxing() {
      if (typeof reader.decodeFromCanvas === 'function') {
        function _scheduleNext() {
          if (!_stopped) _zxTimer = setTimeout(_runCrop, ZXING_INTERVAL_MS);
        }
        async function _runCrop() {
          await _decodeCrop();
          _scheduleNext();
        }
        if (videoEl.currentTime > 0) {
          _scheduleNext();
        } else {
          videoEl.addEventListener('timeupdate', function _onFirstFrame() {
            videoEl.removeEventListener('timeupdate', _onFirstFrame);
            if (!_stopped) {
              debug('[ZXing] timeupdate fired — starting decode loop');
              _scheduleNext();
            }
          }, { signal: listeners.signal });
        }
      } else {
        reader.decodeFromVideoElement(videoEl, (result, err) => {
          if (_stopped) return;
          if (result) {
            onDecode(result.getText());
          } else if (err && !isZxingBlankFrame(err)) {
            if (onError) onError(err);
          }
        });
      }
    }

    if (videoEl.readyState >= videoEl.HAVE_ENOUGH_DATA) {
      attachZxing();
    } else {
      let _attached = false;
      function _attachOnce() {
        if (_attached || _stopped) return;
        _attached = true;
        videoEl.removeEventListener('loadeddata', _attachOnce);
        videoEl.removeEventListener('playing',    _attachOnce);
        attachZxing();
      }
      videoEl.addEventListener('loadeddata', _attachOnce, { once: true, signal: listeners.signal });
      videoEl.addEventListener('playing',    _attachOnce, { once: true, signal: listeners.signal });
    }

    return function stopZxing() {
      _stopped = true;
      listeners.abort();
      if (_zxTimer) { clearTimeout(_zxTimer); _zxTimer = null; }
      try { reader.reset(); } catch {}
      if (_cropCanvas.parentNode) _cropCanvas.parentNode.removeChild(_cropCanvas);
    };
  }

  // openInlineScanner — implementation below
  window.openInlineScanner = function (panelEl, onResult, opts) {
    opts = Object.assign({ continuous: false, cooldownMs: 2000, rawMode: false }, opts);

    let stream        = null;
    let qrInst        = null;
    let zxingStop     = null;
    let quaggaLocStop = null;   // Quagga2 localizer teardown
    let scanTimer     = null;
    let stopped       = false;
    let lastHitTs     = 0;

    // ── Inject self-contained styles once (idempotent) ────────────────
    if (!document.getElementById('igs-scanner-styles')) {
      const s = document.createElement('style');
      s.id = 'igs-scanner-styles';
      s.textContent = `
        .igs-scanner-wrap { font-family: system-ui, sans-serif; width: 100%; max-width: 480px; margin: 0 auto; }
        .igs-scanner-viewport { position: relative; border-radius: 12px; overflow: hidden; background: #000;
          aspect-ratio: 4/3; max-height: 360px; }
        .igs-scanner-video { width: 100%; height: 100%; display: block; object-fit: cover; }
        .igs-scanner-canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
        .igs-scanner-overlay { position: absolute; inset: 0; display: flex;
          align-items: center; justify-content: center; pointer-events: none; }
        /* Corner-bracket guide frame */
        .igs-scanner-frame { position: relative; width: 62%; aspect-ratio: 1;
          box-shadow: 0 0 0 2000px rgba(0,0,0,.45); border-radius: 8px; }
        .igs-scanner-frame::before, .igs-scanner-frame::after,
        .igs-scanner-frame > span::before, .igs-scanner-frame > span::after {
          content: ''; position: absolute; width: 22px; height: 22px;
          border-color: #22c55e; border-style: solid; border-width: 0; }
        .igs-scanner-frame::before    { top: -2px; left: -2px;
          border-top-width: 3px; border-left-width: 3px; border-radius: 4px 0 0 0; }
        .igs-scanner-frame::after     { top: -2px; right: -2px;
          border-top-width: 3px; border-right-width: 3px; border-radius: 0 4px 0 0; }
        .igs-scanner-frame > span::before { bottom: -2px; left: -2px;
          border-bottom-width: 3px; border-left-width: 3px; border-radius: 0 0 0 4px; }
        .igs-scanner-frame > span::after  { bottom: -2px; right: -2px;
          border-bottom-width: 3px; border-right-width: 3px; border-radius: 0 0 4px 0; }
        /* Scan-line animation */
        .igs-scanner-line { position: absolute; left: 8%; right: 8%; height: 2px;
          background: linear-gradient(90deg, transparent, #22c55e, transparent);
          animation: igs-scan-sweep 1.8s ease-in-out infinite; top: 10%; }
        @keyframes igs-scan-sweep {
          0%   { top: 10%; opacity: 0; }
          10%  { opacity: 1; }
          90%  { opacity: 1; }
          100% { top: 88%; opacity: 0; }
        }
        @media (prefers-reduced-motion: reduce) { .igs-scanner-line { animation: none; top: 50%; } }
        .igs-scanner-status { font-size: 13px; text-align: center; margin: 8px 0 0;
          color: var(--color-text-muted, #6b7280); min-height: 18px; }
        .igs-scanner-tip { font-size: 12px; text-align: center; margin: 3px 0 0;
          color: var(--color-text-faint, #9ca3af); }
        /* Tap-to-focus ripple */
        .igs-focus-ring { position: absolute; width: 54px; height: 54px;
          border: 2px solid #facc15; border-radius: 50%;
          transform: translate(-50%, -50%) scale(0.5);
          animation: igs-focus-pop 0.45s ease-out forwards; pointer-events: none; }
        @keyframes igs-focus-pop {
          0%   { transform: translate(-50%,-50%) scale(0.5); opacity: 1; }
          70%  { transform: translate(-50%,-50%) scale(1.1); opacity: 1; }
          100% { transform: translate(-50%,-50%) scale(1); opacity: 0; } }
        .igs-scanner-manual { display: flex; gap: 8px; margin-top: 10px; }
        .igs-scanner-manual input {
          flex: 1; padding: 8px 10px;
          border: 1px solid var(--color-border, #d1d5db); border-radius: 8px;
          font-size: 15px; background: var(--color-surface, #fff);
          color: var(--color-text, #111); outline: none; }
        .igs-scanner-manual input:focus { border-color: var(--color-primary, #2563eb);
          box-shadow: 0 0 0 2px rgba(37,99,235,.2); }
        .igs-scanner-manual button {
          padding: 8px 16px; border: none; border-radius: 8px; cursor: pointer;
          background: var(--color-primary, #2563eb); color: #fff;
          font-size: 15px; font-weight: 600; white-space: nowrap; }
      `;
      document.head.appendChild(s);
    }

    // ── Render panel UI ────────────────────────────────────────────────
    panelEl.innerHTML = `
      <div class="igs-scanner-wrap">
        <div class="igs-scanner-viewport">
          <video id="igs-inline-video" autoplay playsinline muted class="igs-scanner-video"></video>
          <canvas id="igs-inline-canvas" class="igs-scanner-canvas"></canvas>
          <div class="igs-scanner-overlay" id="igs-inline-overlay">
            <div class="igs-scanner-frame" id="igs-inline-frame"><span></span>
              <div class="igs-scanner-line"></div>
            </div>
          </div>
        </div>
        <p class="igs-scanner-status" id="igs-inline-status">Initialising camera…</p>
        <p class="igs-scanner-tip" id="igs-inline-tip">👆 Tap the barcode on screen to focus</p>
        <div class="igs-scanner-manual">
          <input id="igs-inline-manual-input" type="text" inputmode="text"
            placeholder="Or type / paste barcode…" autocomplete="off" />
          <button id="igs-inline-manual-btn">Go</button>
        </div>
      </div>`;

    const video       = panelEl.querySelector('#igs-inline-video');
    const canvas      = panelEl.querySelector('#igs-inline-canvas');
    const frameEl     = panelEl.querySelector('#igs-inline-frame');
    const status      = panelEl.querySelector('#igs-inline-status');
    const tipEl       = panelEl.querySelector('#igs-inline-tip');
    const manualInput = panelEl.querySelector('#igs-inline-manual-input');
    const manualBtn   = panelEl.querySelector('#igs-inline-manual-btn');
    const ctx         = canvas ? canvas.getContext('2d') : null;

    // ── Tap-to-focus ───────────────────────────────────────────────────
    const viewport = panelEl.querySelector('.igs-scanner-viewport');
    if (viewport) {
      viewport.addEventListener('click', async (e) => {
        const ring = document.createElement('div');
        ring.className = 'igs-focus-ring';
        const rect = viewport.getBoundingClientRect();
        ring.style.left = (e.clientX - rect.left) + 'px';
        ring.style.top  = (e.clientY - rect.top)  + 'px';
        viewport.appendChild(ring);
        setTimeout(() => ring.remove(), 500);
        if (tipEl) tipEl.style.display = 'none';
        try {
          if (video && video.srcObject) {
            const track = video.srcObject.getVideoTracks()[0];
            if (track && track.getCapabilities) {
              const caps = track.getCapabilities();
              const adv = [{ focusMode: 'single-shot' }];
              if (caps.pointOfInterest) {
                adv.push({ pointOfInterest: {
                  x: (e.clientX - rect.left) / rect.width,
                  y: (e.clientY - rect.top)  / rect.height,
                }});
              }
              await track.applyConstraints({ advanced: adv });
              setTimeout(() => {
                track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
              }, 2000);
            }
          }
        } catch {}
      });
    }

    async function submitManual() {
      const val = (manualInput.value || '').trim();
      if (!val) return;
      manualInput.value = '';
      await handleRawScan(val);
    }
    manualBtn.addEventListener('click', submitManual);
    manualInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitManual(); });

    // ── Scan-assist overlay ───────────────────────────────────────────
    // On BarcodeDetector platforms: uses BD bounding boxes.
    // On iOS (hybrid path): driven by Quagga2 localizer boxes instead.
    let _assistRafId = null;
    let _lastBoundingBox = null;
    let _boundingBoxTs   = 0;
    const BBOX_LINGER_MS = 600;

    // External callers (hybrid path) can push a bbox here to show the
    // green highlight even when BarcodeDetector isn't available.
    function _pushBoundingBox(box) {
      // box: { x, y, width, height } in VIDEO pixel space
      _lastBoundingBox = box;
      _boundingBoxTs   = Date.now();
    }

    async function _startScanAssist(useQuaggaBoxes) {
      if (!ctx) return;
      if (frameEl) frameEl.style.display = 'none';

      function _drawAssist() {
        if (stopped) return;
        _assistRafId = requestAnimationFrame(_drawAssist);
        if (!video || video.readyState < video.HAVE_ENOUGH_DATA) return;
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (!vw || !vh) return;
        if (canvas.width !== vw || canvas.height !== vh) {
          canvas.width  = vw;
          canvas.height = vh;
        }
        ctx.clearRect(0, 0, vw, vh);
        const now = Date.now();
        const hasFreshBox = _lastBoundingBox && (now - _boundingBoxTs) < BBOX_LINGER_MS;
        if (hasFreshBox) {
          const { x, y, width, height } = _lastBoundingBox;
          const pad = 18;
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth   = Math.max(3, vw * 0.004);
          ctx.shadowColor = 'rgba(34,197,94,0.6)';
          ctx.shadowBlur  = 12;
          ctx.strokeRect(x - pad, y - pad, width + pad * 2, height + pad * 2);
          ctx.shadowBlur  = 0;
          const fontSize = Math.max(18, vw * 0.03);
          ctx.font        = `600 ${fontSize}px system-ui, sans-serif`;
          ctx.fillStyle   = '#22c55e';
          ctx.textAlign   = 'center';
          ctx.fillText('▣  Barcode found', x + width / 2, Math.max(y - pad - 8, fontSize + 4));
        } else {
          // Idle corner-bracket guide
          const cw = vw * 0.55;
          const ch = Math.min(vw * 0.28, vh * 0.45);
          const cx = (vw - cw) / 2;
          const cy = (vh - ch) / 2;
          const arm = Math.min(cw, ch) * 0.18;
          const r   = 8;
          ctx.strokeStyle = 'rgba(255,255,255,0.55)';
          ctx.lineWidth   = Math.max(2.5, vw * 0.003);
          ctx.lineCap     = 'round';
          ctx.beginPath(); ctx.moveTo(cx + r + arm, cy); ctx.lineTo(cx + r, cy); ctx.arcTo(cx, cy, cx, cy + r, r); ctx.lineTo(cx, cy + r + arm); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(cx + cw - r - arm, cy); ctx.lineTo(cx + cw - r, cy); ctx.arcTo(cx + cw, cy, cx + cw, cy + r, r); ctx.lineTo(cx + cw, cy + r + arm); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(cx + r + arm, cy + ch); ctx.lineTo(cx + r, cy + ch); ctx.arcTo(cx, cy + ch, cx, cy + ch - r, r); ctx.lineTo(cx, cy + ch - r - arm); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(cx + cw - r - arm, cy + ch); ctx.lineTo(cx + cw - r, cy + ch); ctx.arcTo(cx + cw, cy + ch, cx + cw, cy + ch - r, r); ctx.lineTo(cx + cw, cy + ch - r - arm); ctx.stroke();
        }
      }

      video.addEventListener('playing', () => { _drawAssist(); }, { once: true });
      if (video.readyState >= video.HAVE_ENOUGH_DATA) _drawAssist();
    }

    function setStatus(msg, isError) {
      if (!status) return;
      status.textContent = msg;
      status.style.color = isError ? 'var(--color-danger, #ef4444)' : 'var(--color-text-muted, #6b7280)';
    }

    function doStop() {
      stopped = true;
      if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
      if (_assistRafId) { cancelAnimationFrame(_assistRafId); _assistRafId = null; }
      if (quaggaLocStop) { try { quaggaLocStop(); } catch {} quaggaLocStop = null; }
      if (zxingStop) { try { zxingStop(); } catch {} zxingStop = null; }
      if (qrInst) {
        try { qrInst.stop(); qrInst.destroy(); } catch {}
        qrInst = null;
      }
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
        stream = null;
      }
      const v = panelEl.querySelector('#igs-inline-video');
      if (v) v.srcObject = null;
    }

    function barcodeVariants(value) {
      return window.IGSBarcode?.variants?.(value) || [];
    }

    function codeMatches(candidate, scannedVariants) {
      const candidateVariants = new Set(barcodeVariants(candidate));
      return scannedVariants.some((variant) => candidateVariants.has(variant));
    }

    async function handleRawScan(raw) {
      if (!raw || stopped) return;
      const now = Date.now();
      if (opts.continuous && (now - lastHitTs) < opts.cooldownMs) return;
      lastHitTs = now;
      raw = raw.trim();
      window.dispatchEvent(new CustomEvent('igs-user-activity'));
      // Expand UPC-E (8-digit compressed form) to UPC-A (12-digit) before lookup.
      // Decoders return UPC-E as 8 digits; the DB likely stores the full UPC-A.
      raw = window.IGSBarcode.expandUpcE(raw) || raw;
      if (opts.rawMode) {
        if (!opts.continuous) doStop();
        onResult(raw);
        return;
      }
      if (raw.startsWith(QR_PREFIX)) {
        const id = parseInt(raw.slice(QR_PREFIX.length), 10);
        if (isNaN(id)) { setStatus('Invalid QR item ID.', true); return; }
        setStatus('Looking up item…');
        let item = null;
        try { item = await getItemById(id); } catch (e) { setStatus('DB error: ' + e.message, true); return; }
        if (!item) { setStatus(`Item #${id} not found.`, true); return; }
        if (!opts.continuous) doStop();
        else setStatus('✅ Scanned! Align next code…');
        onResult(item);
        return;
      }
      setStatus(`🔍 Read: ${raw}`);
      debug('[scanner] raw decode:', JSON.stringify(raw));
      let item = null;
      try {
        const all = await window.ItemCache.get();
        const norm = s => window.IGSBarcode?.compact?.(s).toLowerCase() || String(s).toLowerCase().replace(/[-\s]/g, '');
        const rawNorm = norm(raw);
        const rawVariants = barcodeVariants(raw);
        item = all.find(i => {
          if (i.barcode) {
            const bc = String(i.barcode).trim();
            if (bc === raw || norm(bc) === rawNorm || codeMatches(bc, rawVariants)) return true;
          }
          if (i.sku) {
            const sk = String(i.sku).trim();
            if (sk === raw || norm(sk) === rawNorm || codeMatches(sk, rawVariants)) return true;
          }
          return false;
        }) || null;
        if (!item) {
          reportScanner('decoded value not found', { raw, variants: rawVariants, itemCount: all.length }, 'warn');
        }
      } catch (e) { setStatus('DB error: ' + e.message, true); return; }
      if (!item) { setStatus(`❌ Not found: "${raw}"`, true); return; }
      if (!opts.continuous) doStop();
      else setStatus('✅ Scanned! Align next code…');
      onResult(item);
    }

    // ── Start camera ───────────────────────────────────────────────────
    (async function startCamera() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
      } catch (camErr) {
        reportScanner('getUserMedia failed', { message: camErr.message, name: camErr.name }, 'error');
        // Retry with minimal constraints in case the ideal resolution was rejected
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
        } catch (fallbackErr) {
          reportScanner('getUserMedia fallback failed', { message: fallbackErr.message, name: fallbackErr.name }, 'error');
          setStatus('❌ Camera unavailable: ' + (fallbackErr.message || fallbackErr.name), true);
          return;
        }
      }
      video.srcObject = stream;
      try { await video.play(); } catch {}
      setStatus('Camera opened - waiting for decoder...');

      // Wait for polyfill to finish initialising before choosing decode path.
      // On devices where BarcodeDetector is native this resolves instantly.
      // On iOS Safari with local vendor files this takes < 500 ms.
      // If WASM fails to load it resolves false after
      // 6 s and we fall through to the ZXing path automatically.
      if (window._barcodeDetectorReady) {
        const detectorReady = await Promise.race([
          window._barcodeDetectorReady,
          new Promise((resolve) => setTimeout(() => resolve(false), 2500)),
        ]);
        setStatus(detectorReady
          ? 'Decoder ready - starting barcode scan...'
          : 'Decoder still loading - trying fallback scanner...');
      }

      debug('[scanner] video srcObject set, readyState:', video.readyState,
                  'BarcodeDetector:', 'BarcodeDetector' in window);
      reportScanner('camera started', {
        readyState: video.readyState,
        hasBarcodeDetector: 'BarcodeDetector' in window,
        width: video.videoWidth,
        height: video.videoHeight,
      });

      try {
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.applyConstraints === 'function') {
          const caps = track.getCapabilities ? track.getCapabilities() : {};
          const advanced = [{ focusMode: 'continuous' }];
          if (caps.zoom && caps.zoom.max >= 2) advanced.push({ zoom: 2 });
          if (caps.focusDistance) advanced.push({ focusDistance: caps.focusDistance.min ?? 0 });
          await track.applyConstraints({ advanced });
        }
      } catch {}

      // Path 1: Native BarcodeDetector (Chrome / Android / iOS 17+)
      if (!opts.forceHybrid && 'BarcodeDetector' in window) {
        setStatus('Camera ready — align QR or barcode in frame…');
        _startScanAssist(false);  // use BD boxes
        let formats = ALL_FORMATS;
        try {
          const supported = await BarcodeDetector.getSupportedFormats();
          formats = ALL_FORMATS.filter(f => supported.includes(f));
          if (!formats.length) formats = ['qr_code'];
        } catch {}
        debug('[scanner] BarcodeDetector path, formats:', formats);
        reportScanner('BarcodeDetector path', { formats });
        const detector = new BarcodeDetector({ formats });
        let _bdTickCount = 0;
        let _lastHintTs = 0;
        let _scanBusy = false;
        const tick = async () => {
          if (stopped) return;
          if (_scanBusy) return;
          const vw = video.videoWidth, vh = video.videoHeight;
          if (video.readyState >= 2 && vw && vh) {
            _scanBusy = true;
            _bdTickCount += 1;
            if (_bdTickCount % 30 === 1) {
              debug('[scanner] BarcodeDetector tick, readyState:', video.readyState,
                          'size:', video.videoWidth, 'x', video.videoHeight);
              reportScanner('scan tick', {
                frame: _bdTickCount,
                readyState: video.readyState,
                width: video.videoWidth,
                height: video.videoHeight,
              });
            }
            try {
              // Decode the current video frame directly.
              let results = await detector.detect(video);
              if (results.length > 0 && results[0].boundingBox) {
                const box = results[0].boundingBox;
                _lastBoundingBox = box;
                _boundingBoxTs = Date.now();
              }
              if (results.length > 0) {
                debug('[scanner] decoded:', results[0].rawValue, '| format:', results[0].format);
                reportScanner('decoded', { raw: results[0].rawValue, format: results[0].format });
                await handleRawScan(results[0].rawValue);
              } else if (Date.now() - _lastHintTs > 1200) {
                _lastHintTs = Date.now();
                setStatus(`Scanning barcode... ${_bdTickCount} frames checked. Fill the frame and tap to focus.`);
              }
            } catch(e) {
              if (_bdTickCount % 30 === 1) {
                const msg = e && (e.message || e.name) || 'unknown error';
                reportScanner('detect error', { message: msg }, 'warn');
                setStatus('Scanner decode error: ' + msg, true);
              }
            } finally {
              _scanBusy = false;
            }
          } else if (Date.now() - _lastHintTs > 1200) {
            _lastHintTs = Date.now();
            setStatus(`Camera open - waiting for video frames (${video.readyState || 0}).`);
          }
        };
        tick();
        scanTimer = setInterval(tick, 250);
        return;
      }

      // Path 2: Hybrid — Quagga2 localize + ZXing decode (iOS Safari / Firefox)
      setStatus('Loading scanner…');
      try {
        // Start Quagga2 localizer — it finds WHERE the barcode is.
        // We give it a moment after the video is playing before init so iOS
        // has real frames to process. A short wait avoids Quagga init errors
        // on devices where readyState is technically ready but the GPU hasn't
        // pushed real pixels yet.
        let localizer = null;
        try {
          // Wait for at least one real video frame before handing to Quagga
          await new Promise((res) => {
            if (video.currentTime > 0) { res(); return; }
            video.addEventListener('timeupdate', res, { once: true });
            setTimeout(res, 1500); // safety timeout
          });
          localizer = await startQuaggaLocalizer(video);
          quaggaLocStop = localizer.stop.bind(localizer);
          debug('[scanner] Quagga2 localizer started');
          reportScanner('Quagga localizer started');

          // Wire Quagga's detected boxes into the scan-assist overlay so the
          // green highlight box appears on iOS too (not just Chrome).
          // We hook into Quagga's onProcessed and convert its box → overlay bbox.
          const Quagga = window.Quagga;
          if (Quagga) {
            Quagga.onProcessed((data) => {
              if (stopped) return;
              const box = data && (data.box || (data.boxes && data.boxes[0]));
              if (!box) return;
              const qc = Quagga.canvas && Quagga.canvas.dom && Quagga.canvas.dom.image;
              const sx = qc ? (video.videoWidth  / qc.width)  : 1;
              const sy = qc ? (video.videoHeight / qc.height) : 1;
              let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
              for (const pt of box) {
                minX = Math.min(minX, pt[0] * sx);
                minY = Math.min(minY, pt[1] * sy);
                maxX = Math.max(maxX, pt[0] * sx);
                maxY = Math.max(maxY, pt[1] * sy);
              }
              _pushBoundingBox({ x: minX, y: minY, width: maxX - minX, height: maxY - minY });
            });
          }
        } catch (locErr) {
          reportScanner('Quagga localizer failed', { message: locErr.message }, 'warn');
          localizer = null;
        }

        // Start scan-assist overlay in "Quagga box" mode so the green highlight
        // uses _pushBoundingBox instead of BarcodeDetector polling.
        _startScanAssist(true);

        // Start ZXing decode loop, passing the localizer so it can use live bbox crops.
        zxingStop = await startZxingOnVideo(
          video,
          async (raw) => { await handleRawScan(raw); },
          (err) => {
            if (!isZxingBlankFrame(err)) captureScanner('zxing-decode', err, { level: 'warn' });
          },
          localizer   // <-- the new parameter; null = fixed-centre crop (graceful fallback)
        );
        setStatus('Camera ready — align barcode in frame…');
        return;
      } catch (zxErr) {
        reportScanner('ZXing hybrid failed', { message: zxErr.message }, 'warn');
      }

      // Path 3: nimiq/qr-scanner last-resort (QR only)
      try {
        const QrScanner = await loadQrScannerLib();
        qrInst = new QrScanner(
          video,
          async (result) => {
            const raw = typeof result === 'string' ? result : result.data;
            await handleRawScan(raw);
          },
          { returnDetailedScanResult: true, highlightScanRegion: false, highlightCodeOutline: false }
        );
        qrInst.start();
        setStatus('Camera ready — QR codes only (barcode support unavailable on this browser)');
        reportScanner('QR-only fallback started');
      } catch (e) {
        setStatus('Scanner failed to load: ' + e.message, true);
        reportScanner('scanner failed to load', { message: e.message }, 'error');
      }
    })();

    return { stop: doStop };
  };

  return {
    createApi() {
      return { openInlineScanner: window.openInlineScanner, startZxingOnVideo };
    }
  };
})();
