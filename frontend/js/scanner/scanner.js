/**
 * scanner.js — Shared camera scanner module
 * IGS Inventory App
 *
 * BarcodeDetector polyfill (MIT) with ZBar WASM (LGPL-2.1-or-later)
 * https://github.com/undecaf/barcode-detector-polyfill
 * Loaded here so that iOS Safari falls into the fast BarcodeDetector path
 * instead of the slower ZXing/Quagga fallback.
 */
window.IGSScannerDebug = window.IGSScannerDebug || function (...args) {
  if (window.IGS_SCANNER_DEBUG) console.log(...args);
};

// Resolves when BarcodeDetector is definitely available (native or polyfill)
// or rejects after a timeout.  openInlineScanner awaits this before deciding
// which decode path to use.
window._barcodeDetectorReady = (function _injectBarcodeDetectorPolyfill() {
  const assetVersion = '20260925-wasm';
  const zbarSrc     = `/vendor/barcode-detector-polyfill/zbar-wasm.js?v=${assetVersion}`;
  const polyfillSrc = `/vendor/barcode-detector-polyfill/barcode-detector-polyfill.js?v=${assetVersion}`;
  const wasmSrc     = '/vendor/barcode-detector-polyfill/zbar.wasm';
  const debug = window.IGSScannerDebug;

  async function nativeSupportsProductBarcodes() {
    if (!('BarcodeDetector' in window)) return false;
    if (typeof window.BarcodeDetector.getSupportedFormats !== 'function') return true;
    const supported = await window.BarcodeDetector.getSupportedFormats().catch(() => []);
    return ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf']
      .some((format) => supported.includes(format));
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload  = resolve;
      s.onerror = () => reject(new Error('Failed to load: ' + src));
      document.head.appendChild(s);
    });
  }

  const nativeReady = nativeSupportsProductBarcodes().then((ok) => {
    if (ok) {
      debug('[scanner] BarcodeDetector native product barcode support ✓');
      return true;
    }
    return false;
  });

  const polyfillPromise = nativeReady
    .then((ok) => {
      if (ok) return true;
      return fetch(wasmSrc, { credentials: 'same-origin' })
        .then(res => {
          if (!res.ok) throw new Error(`Failed to load decoder WASM: ${res.status}`);
          return true;
        })
        .then(() => loadScript(zbarSrc))
        .then(() => loadScript(polyfillSrc))
        .then(() => false);
    })
    .then((nativeOk) => {
      if (nativeOk) return true;
      const Cls = window._BarcodeDetectorPolyfillClass;
      if (Cls) {
        window.BarcodeDetector = Cls;
        debug('[scanner] BarcodeDetector polyfill forced for product barcodes ✓');
        return true;
      }
      // zbar-wasm.js is a self-executing IIFE — window.zbarWasm is already
      // the live module object (not a factory). The polyfill's first sync
      // shim sees typeof window.zbarWasm === "object", passes it directly
      // to barcodeDetectorPolyfill(), and sets window.BarcodeDetector
      // synchronously. We just need to confirm it landed.
      if ('BarcodeDetector' in window) {
        debug('[scanner] BarcodeDetector polyfill (ZBar WASM) installed ✓');
        return true;
      }
      // zbar.wasm loads asynchronously on first fetch — the module object
      // exists but scanRGBABuffer may not be ready yet. The .ready Promise
      // resolves once WASM compilation is done; re-check after that.
      // NOTE: barcode-detector-polyfill.js calls zbarFactory() and stores the
      // result in window._zbarWasmInstance, then calls install() inside
      // instance.ready.then(). We must wait for BOTH window.zbarWasm.ready AND
      // window._zbarWasmInstance.ready (whichever is present) to fire, then
      // yield one microtask tick so the polyfill shim's install() callback can
      // run before we check window.BarcodeDetector.
      const mod = window._zbarWasmInstance || window.zbarWasm;
      const readyP = mod && mod.ready ? mod.ready : Promise.resolve();
      return readyP.then(() => new Promise(r => setTimeout(r, 0))).then(() => {
        if ('BarcodeDetector' in window) {
          debug('[scanner] BarcodeDetector polyfill (ZBar WASM, post-ready) installed ✓');
          return true;
        }
        // Last resort: polyfill class was exported but not assigned to window
        const Cls = window._BarcodeDetectorPolyfillClass;
        if (Cls) {
          window.BarcodeDetector = Cls;
          debug('[scanner] BarcodeDetector polyfill (manual assign) installed ✓');
          return true;
        }
        throw new Error('Polyfill loaded but BarcodeDetector still missing');
      });
    });

  // 6-second timeout — if WASM can't load (SW blocked, cold cache, etc.) we
  // fall through to ZXing rather than hanging forever.
  let timeoutId;
  const timeout = new Promise((_r, reject) => {
    timeoutId = setTimeout(() => reject(new Error('BarcodeDetector polyfill timeout')), 6000);
  });

  return Promise.race([polyfillPromise, timeout])
    .catch(err => {
      window.IGSScannerLoaders?.createApi?.().captureScanner?.('barcode-detector-polyfill', err, {
        level: 'warn',
        extra: { fallback: 'ZXing' },
      });
      return false;
    }).finally(() => clearTimeout(timeoutId));
}());

/**
 * scanner.js — Shared camera scanner module
 * IGS Inventory App
 *
 * Supports:
 *   • IGS shelf QR stickers  →  IGS:ITEM-{id}
 *   • Product barcodes       →  any EAN/UPC/Code128 etc. matched against item.barcode
 *
 * Detection strategy:
 *   1. Native BarcodeDetector API  —  Chrome Android, Chrome desktop (all formats)
 *   2. Hybrid: Quagga2 locate → ZXing decode  —  iOS Safari + Firefox
 *      Quagga2's localizer finds WHERE the barcode is in the frame (bounding box),
 *      then ZXing decodes that tight crop for maximum accuracy on ITF shelf tags.
 *      Falls back to fixed-centre crop if Quagga2 localizer yields no box yet.
 *   3. nimiq/qr-scanner  —  last-resort QR-only fallback
 *
 * Public API (set on window by this IIFE):
 *
 *   window.openInlineScanner(panelEl, onResult, opts?)
 *     Mounts a live camera feed inside `panelEl` (any DOM element you provide).
 *     Calls onResult(item) when a code is successfully resolved.
 *     Returns a { stop() } handle — call stop() to tear down the camera.
 *
 *     opts = {
 *       continuous: false   // if true, keep scanning after each hit (don't auto-stop)
 *       cooldownMs: 2000    // ms to wait before accepting the next scan in continuous mode
 *       rawMode: false      // if true, skip item DB lookup and call onResult(rawString)
 *     }
 */

'use strict';

// scanner.js — Thin bridge
// The inline implementation lives in scanner-runtime.js.

(function () {
  const _runtime = window.IGSScannerRuntime && window.IGSScannerRuntime.createApi();

  // ── Public: inline split-panel API ───────────────────────────────────
  window.openInlineScanner = function (panelEl, onResult, opts) {
    if (!_runtime) throw new Error('[scanner] IGSScannerRuntime not loaded');
    return _runtime.openInlineScanner(panelEl, onResult, opts);
  };

  // ── Debug namespace ───────────────────────────────────────────────────
  window.IGSScanner = { loaders: window.IGSScannerLoaders, runtime: _runtime };

  window.IGSScannerDebug('[scanner] bridge ready — openInlineScanner wired');
})();
