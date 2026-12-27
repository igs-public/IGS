/**
 * label-print.js — Label queue UI
 * Part 1 / Part 3 — IGS Inventory App
 *
 * Replaces the old Niimbot/BLE label-print.js entirely.
 * No Bluetooth, no canvas, no NiimbotPrinter references.
 *
 * Exposes:
 *   window.queueLabel(item, copies=1)
 *     Opens a modal with an HTML/CSS label preview and queues
 *     the job to the SQLite-backed print queue via addPrintQueueItem().
 *
 * Label size: read from server settings (labelWidth / labelHeight, in mm).
 *             Falls back to 57 × 32 mm if not set.
 *             Set via Settings → App Preferences → Label Size.
 *
 * Barcode format: read from server settings (barcodeFormat).
 *                 Falls back to CODE128 if not set.
 *                 Set via Settings → App Preferences → Barcode Format.
 *
 * External deps (loaded by index.html from vendor folder — no CDN):
 *   - JsBarcode  /vendor/jsbarcode/JsBarcode.all.min.js
 *   - QRCode     /vendor/qrcode/qrcode.min.js
 */

'use strict';

(function () {

  // ── Defaults ─────────────────────────────────────────────────────────────────
  const DEFAULT_W_MM        = 57;
  const DEFAULT_H_MM        = 32;
  const DEFAULT_BC_FORMAT   = 'CODE128';

  // ── State ────────────────────────────────────────────────────────────────────
  let _modalEl     = null;
  let _currentItem = null;
  let _generation=0, _saving=false, _previewGeneration=0;

  window.queueLabel = async function (item, copies = 1) {
    if (_saving) { _showToast('A label is still being queued. Wait for the result.',true); return; }
    const generation=++_generation;
    _currentItem={...item,siteId:window.IGSSite?.getActiveId?.()||'local-main-site'};
    if (!_modalEl) _modalEl=_buildModal();
    if (!document.body.contains(_modalEl)) document.body.appendChild(_modalEl);
    _modalEl.style.display='flex';
    _modalEl.querySelector('#ql-copies').value=copies;
    _modalEl.querySelector('#ql-queue-btn').disabled=true;
    try {
      const config=await getPrintConfig();
      if (generation!==_generation) return;
      _applyLabelSize(config.width,config.height);
      _previewGeneration=generation;
      await _renderPreview(item,config,generation);
      if (generation!==_generation) return;
      _modalEl.querySelector('#ql-queue-btn').disabled=false;
      _modalEl.querySelector('#ql-copies').focus();
    } catch(err) {
      if(generation===_generation)_showToast('Could not prepare label: '+err.message,true);
    }
  };

  // ── Apply label dimensions to the preview div ────────────────────────────────

  function _applyLabelSize(wMm, hMm) {
    const lbl = _modalEl && _modalEl.querySelector('#ql-label');
    if (!lbl) return;
    lbl.style.width  = wMm + 'mm';
    lbl.style.height = hMm + 'mm';
  }

  // ── Modal ────────────────────────────────────────────────────────────────────

  function _buildModal() {
    const el = document.createElement('div');
    el.id = 'queue-label-modal';
    el.style.cssText = [
      'position:fixed;inset:0;z-index:10000',
      'background:rgba(0,0,0,0.55)',
      'display:none;align-items:center;justify-content:center',
      'padding:16px',
    ].join(';');

    // Use DEFAULT dimensions as initial inline dimensions;
    // _applyLabelSize() will overwrite them with saved settings on every open.
    el.innerHTML = `
      <div style="
        background:#fff;border-radius:14px;padding:24px;
        width:100%;max-width:460px;
        box-shadow:0 8px 40px rgba(0,0,0,.25);
        font-family:system-ui,sans-serif;
      ">
        <!-- Header -->
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px">
          <h3 style="margin:0;font-size:17px;font-weight:700">🏷️ Queue Label</h3>
          <button id="ql-close" style="background:none;border:none;font-size:22px;cursor:pointer;color:#6b7280;line-height:1" aria-label="Close">✕</button>
        </div>

        <!-- Label preview -->
        <div style="display:flex;justify-content:center;margin-bottom:18px">
          <div id="ql-preview-wrap" style="
            border:1px solid #d1d5db;border-radius:6px;
            background:#fafafa;padding:8px;
            display:inline-block;
          ">
            <!-- The label div is sized in mm via CSS; browser renders mm faithfully at 96dpi -->
            <div id="ql-label" style="
              width:${DEFAULT_W_MM}mm;height:${DEFAULT_H_MM}mm;
              background:#fff;border:1px solid #9ca3af;
              box-sizing:border-box;overflow:hidden;
              padding:2mm 2.5mm;
              display:grid;
              grid-template-columns:1fr 14mm;
              grid-template-rows:auto auto auto auto;
              gap:0 2mm;
              font-family:'Arial',sans-serif;
            ">
              <!-- Name full width -->
              <div id="ql-lbl-name" style="
                grid-column:1/3;grid-row:1;
                font-size:6.5pt;font-weight:700;
                line-height:1.25;word-break:break-word;
                overflow:hidden;
              "></div>
              <!-- SKU left, Price right (big) -->
              <div id="ql-lbl-sku" style="
                grid-column:1;grid-row:2;
                font-size:5.5pt;color:#374151;
                align-self:center;
              "></div>
              <div id="ql-lbl-price" style="
                grid-column:2;grid-row:2;
                font-size:11pt;font-weight:900;color:#000;
                text-align:right;line-height:1;
                align-self:center;
              "></div>
              <!-- Barcode left, QR right -->
              <div id="ql-lbl-barcode" style="
                grid-column:1;grid-row:3;
                overflow:hidden;
              display:flex;flex-direction:column;gap:0;
              "><svg id="ql-barcode-svg" style="width:100%;height:7mm"></svg>
              <div id="ql-barcode-text" style="font-size:5pt;text-align:center;color:#111;font-family:monospace;line-height:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"></div></div>
              <div id="ql-lbl-qr" style="
                grid-column:2;grid-row:3;
                display:flex;align-items:center;justify-content:center;
              "></div>
              <!-- Case qty + Location full width -->
              <div id="ql-lbl-loc" style="
                grid-column:1/3;grid-row:4;
                font-size:5pt;color:#6b7280;
                padding-top:1mm;
                border-top:0.3mm solid #e5e7eb;
                display:flex;justify-content:space-between;
              ">
                <span id="ql-lbl-loc-text"></span>
                <span id="ql-lbl-caseqty" style="color:#6b7280;"></span>
              </div>
            </div>
          </div>
        </div>

        <!-- Copies control -->
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px">
          <label for="ql-copies" style="font-size:14px;white-space:nowrap;font-weight:500">Copies</label>
          <input id="ql-copies" type="number" min="1" max="100" step="1" value="1"
            style="width:72px;padding:7px 10px;border:1px solid #d1d5db;border-radius:7px;font-size:15px" />
        </div>

        <!-- Actions -->
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button id="ql-cancel" class="btn btn-secondary" style="font-size:14px">Cancel</button>
          <button id="ql-queue-btn" class="btn btn-primary" style="font-size:14px">Queue for Printing</button>
        </div>
      </div>`;

    // Close handlers
    el.querySelector('#ql-close').addEventListener('click', _closeModal);
    el.querySelector('#ql-cancel').addEventListener('click', _closeModal);
    el.addEventListener('click', e => { if (e.target === el) _closeModal(); });

    // Escape key
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && _modalEl && _modalEl.style.display !== 'none') _closeModal();
    });

    // Queue button
    el.querySelector('#ql-queue-btn').addEventListener('click', _handleQueue);

    return el;
  }

  // ── Preview renderer ──────────────────────────────────────────────────────────

  async function _renderPreview(item, config, generation) {
    if (!_modalEl) return;

    const name    = item.name  || '';
    const sku     = item.sku   || '';
    const barcode = item.barcode || item.sku || '';
    const zone    = item.location?.zone  || '';
    const shelf   = item.location?.shelf || '';
    const price   = item.price   != null ? Number(item.price)   : null;
    const caseQty = item.caseQty != null ? Number(item.caseQty) : null;
    const qrData  = 'IGS:ITEM-' + String(item.id || '').padStart(3, '0');

    // Name
    _modalEl.querySelector('#ql-lbl-name').textContent = name;
    // SKU
    _modalEl.querySelector('#ql-lbl-sku').textContent = sku ? 'SKU: ' + sku : '';
    // Price (big, right column row 2)
    const priceEl = _modalEl.querySelector('#ql-lbl-price');
    if (priceEl) priceEl.textContent = price != null && !isNaN(price) ? fmtCurrency(price) : '';
    // Location
    const locStr = [zone, shelf].filter(Boolean).join(' › ');
    const locText = _modalEl.querySelector('#ql-lbl-loc-text');
    if (locText) locText.textContent = locStr;
    // Case qty
    const caseEl = _modalEl.querySelector('#ql-lbl-caseqty');
    if (caseEl) caseEl.textContent = caseQty && !isNaN(caseQty) ? caseQty + '/case' : '';

    // Read barcode format from settings
    const fmt = config.barcodeFormat;

    // Apply label field visibility from settings
    const _lf = { name:true, sku:true, price:true, barcode:true, qr:true, location:true, caseQty:true,
      ...(config.fields || {}) };
    const _lv = (id, show) => { const el = _modalEl.querySelector(id); if (el) el.style.display = show ? '' : 'none'; };
    _lv('#ql-lbl-name',    _lf.name);
    _lv('#ql-lbl-sku',     _lf.sku);
    _lv('#ql-lbl-price',   _lf.price);
    _lv('#ql-lbl-barcode', _lf.barcode);
    _lv('#ql-lbl-qr',      _lf.qr);
    _lv('#ql-lbl-loc',     _lf.location || _lf.caseQty);
    _lv('#ql-lbl-loc-text',_lf.location);
    _lv('#ql-lbl-caseqty', _lf.caseQty);

    // Barcode — auto-detect EAN-13/EAN-8/UPC-A then try settings format, fallback CODE128
    const svgEl = _modalEl.querySelector('#ql-barcode-svg');
    svgEl.innerHTML = '';
    svgEl.style.display = '';

    // Remove any plain-text fallback node left by a previous failed render
    const prevText = svgEl.parentNode.querySelector('.ql-barcode-text-fallback');
    if (prevText) prevText.remove();

    if (barcode && typeof JsBarcode !== 'undefined') {
      // Auto-detect common numeric formats so EAN-13 always renders correctly
      const digits = barcode.replace(/\D/g, '');
      let autoFmt = fmt;
      if (/^\d{13}$/.test(digits)) autoFmt = 'EAN13';
      else if (/^\d{8}$/.test(digits)) autoFmt = 'EAN8';
      else if (/^\d{12}$/.test(digits)) autoFmt = 'UPC';

      const opts = { displayValue: false, margin: 1, height: 22, textMargin: 0 };
      // Set the formatted number in our own text div instead
      const bcTextEl = _modalEl.querySelector('#ql-barcode-text');
      if (bcTextEl) bcTextEl.textContent = formatBarcode(barcode);
      const tryFmts = autoFmt !== fmt ? [autoFmt, fmt, 'CODE128'] : [fmt, 'CODE128'];
      let rendered = false;
      for (const f of tryFmts) {
        try {
          JsBarcode(svgEl, barcode, { ...opts, format: f });
          rendered = true;
          break;
        } catch (_) { /* try next */ }
      }
      if (!rendered) {
        svgEl.style.display = 'none';
        const t = document.createElement('div');
        t.className = 'ql-barcode-text-fallback';
        t.style.cssText = 'font-size:5.5pt;color:#6b7280;padding-top:2px';
        t.textContent = barcode;
        svgEl.parentNode.insertBefore(t, svgEl);
      }
    }

    // QR code — render to canvas then swap to <img> so it's always visible
    const qrWrap = _modalEl.querySelector('#ql-lbl-qr');
    if (qrWrap && typeof QRCode !== 'undefined' && typeof QRCode.toCanvas === 'function') {
      try {
        const qrCanvas = document.createElement('canvas');
        qrCanvas.width = 64; qrCanvas.height = 64;
        QRCode.toCanvas(qrCanvas, qrData, { width: 64, margin: 1, errorCorrectionLevel: 'M' }, (err) => {
          if(err || generation!==_generation || generation!==_previewGeneration)return;
          const img = document.createElement('img');
          img.src = qrCanvas.toDataURL('image/png');
          img.style.cssText = 'width:12mm;height:12mm;image-rendering:pixelated;display:block';
          qrWrap.innerHTML = '';
          qrWrap.appendChild(img);
        });
      } catch (_err) { /* silent */ }
    }
  }

  // ── Queue handler ──────────────────────────────────────────────────────────────

  async function _handleQueue() {
    if(_saving || !_currentItem || _modalEl.querySelector('#ql-queue-btn').disabled)return;
    const item=_currentItem,generation=_generation;
    if(item.siteId!==(window.IGSSite?.getActiveId?.()||'local-main-site')){_closeModal();_showToast('Site changed. Open the label again.',true);return;}
    const copies=Number(_modalEl.querySelector('#ql-copies').value);
    if(!Number.isSafeInteger(copies)||copies<1||copies>100){_showToast('Copies must be a whole number from 1 to 100.',true);return;}
    _saving=true;_modalEl.querySelector('#ql-queue-btn').disabled=true;
    const queuedBy='';

    const labelData = {
      itemName:    item.name    || '',
      sku:         item.sku     || '',
      barcode:     item.barcode || item.sku || '',
      caseBarcode: item.caseBarcode || '',
      price:       item.price   != null ? Number(item.price)   : null,
      caseQty:     item.caseQty != null ? Number(item.caseQty) : null,
      zone:        item.location?.zone  || '',
      shelf:       item.location?.shelf || '',
      qrData:      'IGS:ITEM-' + String(item.id || '').padStart(3, '0'),
      queuedBy,
    };

    const job = {
      itemId:      item.id,
      siteId:      item.siteId,
      ...labelData,
      labelData,
      copies,
      queuedAt:    new Date().toISOString(),
      queuedBy,
      status:      'pending',
    };

    try {
      await addPrintQueueItem(job);
      if(generation===_generation)_closeModal();
      _showToast('Label queued ✅');
    } catch (err) {
      _showToast('Error queuing label: ' + (err?.message || err), true);
    } finally {
      _saving=false;
      if(generation===_generation)_modalEl.querySelector('#ql-queue-btn').disabled=false;
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────────

  function _closeModal() {
    _generation++;
    if (_modalEl) _modalEl.style.display = 'none';
    _currentItem = null;
  }

  function _showToast(msg, isError = false) {
    const t = document.getElementById('toast');
    if (t) {
      t.textContent = msg;
      t.className   = 'toast ' + (isError ? 'error' : 'success');
      t.style.display = 'block';
      clearTimeout(t._qlTimer);
      t._qlTimer = setTimeout(() => { t.style.display = 'none'; }, 3500);
      return;
    }
    if (!isError) console.info('[IGS]', msg);
    else if (window.IGSDiagnostics?.capture) {
      window.IGSDiagnostics.capture('label-print:toast', new Error(msg), { toast: false });
    } else if (typeof window.logError === 'function') {
      window.logError(msg, 'label-print:toast', '', {});
    }
  }

})();
