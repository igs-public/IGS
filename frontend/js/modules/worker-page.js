/**
 * worker-page.js — Shared base helpers for worker pages
 * IGS Inventory App — igs2.0
 *
 * Provides reusable logic shared across receive, consumption, discard-entry,
 * and count pages:
 *   - Item search + dropdown
 *   - Inline scanner toggle (openInlineScanner / stop)
 *   - Last-scanned session list
 *   - Toast helper
 *   - HTML escape
 *   - show/hide helpers
 *   - Global click-outside dropdown cleanup (scoped, no leaks)
 *
 * Usage:
 *   const wp = WorkerPage.create(container, { prefix: 'rcv', scannerPanelId: 'rcv-inline-panel', ... });
 *   const items = await wp.init();          // loads ItemCache
 *   wp.bindSearch(onItemSelected);
 *   wp.bindScanButton('#rcv-scan-btn', onItemScanned);
 *   wp.destroy();                           // call when SPA navigates away
 */

'use strict';

window.WorkerPage = {
  /**
   * Factory — creates a scoped worker-page helper bound to `container`.
   *
   * @param {HTMLElement} container  - The SPA page root element
   * @param {object}      opts
   * @param {string}      opts.prefix          - Short ID prefix, e.g. 'rcv', 'con', 'dsc', 'cnt'
   * @param {string}      opts.searchInputId   - ID of the search <input>
   * @param {string}      opts.dropdownId      - ID of the dropdown <div>
   * @param {string}      opts.inlinePanelId   - ID of the div where camera mounts
   * @param {string}      opts.scannerIdleId   - ID of the idle placeholder div
   * @param {string}      opts.scannerCloseId  - ID of the stop-scanner button
   * @param {string}      opts.scanBtnId       - ID of the toggle-scan button
   * @param {string}      [opts.lastScannedCardId]  - ID of last-scanned card wrapper
   * @param {string}      [opts.lastScannedListId]  - ID of last-scanned <ul>
   * @returns {object} wp — the worker-page instance
   */
  create(container, opts) {
    const {
      prefix,
      remoteLookup = false,
      searchInputId,
      dropdownId,
      inlinePanelId,
      scannerIdleId,
      scannerCloseId,
      scanBtnId,
      lastScannedCardId = null,
      lastScannedListId = null,
    } = opts;

    let _allItems      = [];
    let _searchTimer   = null;
    let _scannerHandle = null;
    let _lastScanned   = [];
    let _listeners     = [];   // [{el, type, fn}] for cleanup
    let _destroyed=false,_searchSerial=0,_scannerSerial=0;

    // ── Private helpers ──────────────────────────────────────────────
    function q(id)  { return container.querySelector('#' + id); }

    function _on(el, type, fn) {
      if (!el) return;
      el.addEventListener(type, fn);
      _listeners.push({ el, type, fn });
    }

    // ── Public API ───────────────────────────────────────────────────
    const wp = {

      // ── Init: load items ─────────────────────────────────────────
      async init() {
        if(remoteLookup)return [];
        _allItems = await window.ItemCache.get();
        return _allItems;
      },

      // ── Search ────────────────────────────────────────────────────
      bindSearch(onSelect) {
        const input    = q(searchInputId);
        const dropdown = q(dropdownId);
        if (!input || !dropdown) return;

        _on(input, 'input', () => {
          _searchSerial++;
          clearTimeout(_searchTimer);
          _searchTimer = setTimeout(() => wp.runSearch(input.value.trim(), onSelect), 180);
        });
        _on(input, 'focus', () => {
          if (input.value.trim().length >= 1) wp.runSearch(input.value.trim(), onSelect);
        });

        // Scoped click-outside — won't leak between page visits
        const _closeDropdown = e => {
          if (!e.target.closest('#' + searchInputId) &&
              !e.target.closest('#' + dropdownId)) {
            dropdown.style.display = 'none';
          }
        };
        document.addEventListener('click', _closeDropdown);
        _listeners.push({ el: document, type: 'click', fn: _closeDropdown });
      },

      async runSearch(q_str, onSelect) {
        if(_destroyed)return;
        const serial=++_searchSerial;
        const dropdown = container.querySelector('#' + dropdownId);
        if (!dropdown) return;
        if (!q_str) { dropdown.style.display = 'none'; return; }

        const lower   = q_str.toLowerCase();
        const barcodeQuery = window.IGSBarcode?.variants?.(q_str) || [];
        let matches;
        if(remoteLookup){
          try {matches=await window.DB.lookupItems(q_str);}
          catch(err){if(!_destroyed && serial===_searchSerial){window.IGSDiagnostics.capture('worker:lookup',err);dropdown.style.display='none';}return;}
          if(_destroyed || serial!==_searchSerial)return;
        }else matches = _allItems.filter(i =>
          (i.name    || '').toLowerCase().includes(lower) ||
          (i.sku     || '').toLowerCase().includes(lower) ||
          (i.barcode || '').toLowerCase().includes(lower) ||
          (barcodeQuery.length && (
            window.IGSBarcode?.matches?.(i.barcode, q_str) ||
            window.IGSBarcode?.matches?.(i.sku, q_str)
          ))
        ).slice(0, 20);

        if (!matches.length) {
          dropdown.innerHTML = '<div class="worker-dropdown__empty">No items found.</div>';
          dropdown.style.display = 'block';
          return;
        }

        dropdown.innerHTML = matches.map(i => `
          <div class="worker-dropdown__item" data-id="${wp.esc(i.id)}">
            <div class="worker-dropdown__name">${wp.esc(i.name)}</div>
            <div class="worker-dropdown__meta">${wp.esc(i.sku || '\u2014')} \u00b7 ${wp.esc([[i.departmentCode || i.department_code, i.departmentName || i.department_name].filter(Boolean).join(' '), [i.subdepartmentCode || i.subdepartment_code, i.subdepartmentName || i.subdepartment_name].filter(Boolean).join(' ')].filter(Boolean).join(' / ') || i.category || '\u2014')}</div>
          </div>`).join('');
        dropdown.style.display = 'block';

        dropdown.querySelectorAll('.worker-dropdown__item').forEach(el => {
          el.addEventListener('click', async () => {
            if(_destroyed || serial!==_searchSerial)return;
            const item = matches.find(i => String(i.id) === String(el.dataset.id));
            if (item && typeof onSelect === 'function') await onSelect(item);
            if(_destroyed)return;
            dropdown.style.display = 'none';
            const input = container.querySelector('#' + searchInputId);
            if (input) input.value = '';
          });
        });
      },

      // ── Inline scanner ────────────────────────────────────────────
      bindScanButton(onItemScanned) {
        const btn = q(scanBtnId);
        _on(btn, 'click', () => {
          if (_scannerHandle) wp.stopScanner();
          else                wp.startScanner(onItemScanned);
        });
        const closeBtn = q(scannerCloseId);
        _on(closeBtn, 'click', () => wp.stopScanner());
      },

      startScanner(onItemScanned) {
        if(_destroyed)return;
        const serial=++_scannerSerial;
        const panelEl  = q(inlinePanelId);
        const idleEl   = q(scannerIdleId);
        const closeBtn = q(scannerCloseId);
        const scanBtn  = q(scanBtnId);
        if (!panelEl) return;

        if (idleEl)   idleEl.style.display   = 'none';
        if (closeBtn) closeBtn.style.display = '';
        if (scanBtn)  scanBtn.textContent    = '\u23f9 Stop Scanner';

        let resolving=false;
        _scannerHandle = window.openInlineScanner(panelEl, async (decoded) => {
          if(_destroyed || serial!==_scannerSerial || resolving)return;
          resolving=true;let delivered=false;
          try {
            let item=decoded;
            if(remoteLookup){
              const matches=await window.DB.lookupItems(decoded,{exact:true});
              if(_destroyed || serial!==_scannerSerial)return;
              if(matches.length!==1){wp.toast(matches.length?'Multiple matches. Search to choose the item.':'Item not found. Try another code.','warning');return;}
              item=matches[0];
            }
            wp.stopScanner();
            delivered=true;
            wp.pushLastScanned(item);
            if (typeof onItemScanned === 'function') await onItemScanned(item);
          }catch(err){if(!_destroyed && (serial===_scannerSerial || delivered))window.IGSDiagnostics.capture('worker:scan',err);}
          finally{resolving=false;}
        },remoteLookup?{rawMode:true,continuous:true}:undefined);
      },

      stopScanner() {
        _scannerSerial++;
        if (_scannerHandle) { _scannerHandle.stop(); _scannerHandle = null; }
        const panelEl  = q(inlinePanelId);
        const idleEl   = q(scannerIdleId);
        const closeBtn = q(scannerCloseId);
        const scanBtn  = q(scanBtnId);
        if (panelEl)  panelEl.innerHTML        = '';
        if (idleEl)   idleEl.style.display     = '';
        if (closeBtn) closeBtn.style.display   = 'none';
        if (scanBtn)  scanBtn.textContent      = '\uD83D\uDCF7 Scan Shelf QR / Barcode';
      },

      // ── Last-scanned list ─────────────────────────────────────────
      pushLastScanned(item) {
        _lastScanned.unshift({ name: item.name, sku: item.sku || '\u2014', ts: new Date() });
        if (_lastScanned.length > 10) _lastScanned.pop();
        wp.renderLastScanned();
      },

      renderLastScanned() {
        if (!lastScannedCardId || !lastScannedListId) return;
        const card = q(lastScannedCardId);
        const list = q(lastScannedListId);
        if (!_lastScanned.length) { if (card) card.style.display = 'none'; return; }
        if (card) card.style.display = '';
        if (list) list.innerHTML = _lastScanned.map(s => `
          <li class="igs-last-scanned-item">
            <span class="igs-last-scanned-item__name">${wp.esc(s.name)}</span>
            <span class="igs-last-scanned-item__meta">${wp.esc(s.sku)} \u00b7 ${s.ts.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</span>
          </li>`).join('');
      },

      // ── show / hide ───────────────────────────────────────────────
      show(id) { const el = container.querySelector('#' + id); if (el) el.style.display = ''; },
      hide(id) { const el = container.querySelector('#' + id); if (el) el.style.display = 'none'; },

      // ── Toast ─────────────────────────────────────────────────────
      toast(message, type = 'success') {
        const t = document.getElementById('toast');
        if (!t) return;
        t.textContent = message;
        t.className   = `toast ${type}`;
        t.style.display = 'block';
        clearTimeout(t._timer);
        t._timer = setTimeout(() => { t.style.display = 'none'; }, 3500);
      },

      // ── HTML escape ───────────────────────────────────────────────
      esc: escHtml,

      // ── Date format ───────────────────────────────────────────────
      fmtDate: fmtDateShort,

      // ── Refresh item list (after external write) ──────────────────
      async refresh() {
        if(remoteLookup)return;
        window.ItemCache.invalidate();
        _allItems = await window.ItemCache.get();
      },

      // ── Destroy: remove all listeners ─────────────────────────────
      destroy() {
        _destroyed=true;_searchSerial++;
        clearTimeout(_searchTimer);
        wp.stopScanner();
        _listeners.forEach(({ el, type, fn }) => el.removeEventListener(type, fn));
        _listeners = [];
      },

      // ── Expose internals for pages that need them ─────────────────
      get allItems() { return _allItems; },
      get scannerActive() { return !!_scannerHandle; },
    };

    return wp;
  },
};
