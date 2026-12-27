/**
 * import.js — CSV Invoice Import page
 * Registered as window.IGS_PAGES.import
 *
 * Files run sequentially through one atomic server transaction per invoice.
 * The server saves item pricing, site balances, signed ledger movements and
 * invoice header/line snapshots together. Imports do not allocate stock lots.
 * The optional manual preview shares the parser with the normal file queue.
 */

'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.import = {
  init: async function (container) {
    _importResetState();
    const session = _importSession;
    _importOwner = container;
    container._pageCleanup = () => {
      if (_importOwner !== container) return;
      _importResetState();
      _importOwner = null;
    };
    // Load suppliers from SQLite, with legacy backup compatibility.
    let supplierLoadError = '';
    const suppliers = await (async () => {
      try {
        if (typeof window.DB.getAllSuppliers === 'function') {
          const rows = await window.DB.getAllSuppliers();
          if (rows && rows.length) return rows; // [{id, name, ...}]
        }
        // Legacy fallback: plain string array in settings
        const s = await window.DB.getSetting('suppliers');
        return Array.isArray(s) ? s.map((n, i) => ({ id: n, name: n })) : [];
      } catch (err) {
        supplierLoadError = err.message || String(err);
        window.IGSDiagnostics.capture('import:suppliers-load', err, { toast: false });
        return [];
      }
    })();
    if (session !== _importSession) return;
    _importRenderShell(container, suppliers, { supplierLoadError });
  }
};

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
function _importRenderShell(container, suppliers = [], options = {}) {
  container.innerHTML = `
    <div class="import-page" id="import-root" style="max-width:900px;margin:0 auto;padding:20px 16px">

      <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px">
        <h2 style="margin:0;font-size:20px">📥 Import Invoice</h2>
        <span style="font-size:12px;color:var(--color-text-muted)">CSV or Excel distributor invoice</span>
      </div>

      <!-- Supplier selector -->
      <div style="margin-bottom:16px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;padding:14px 16px">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          <label for="import-supplier-select" style="font-size:13px;font-weight:600;white-space:nowrap">🚚 Supplier</label>
          <select id="import-supplier-select"
            style="flex:1;min-width:180px;max-width:320px;padding:7px 10px;border:1px solid var(--color-border);
                   border-radius:6px;background:var(--color-surface-2);color:var(--color-text);font-size:13px">
            <option value="">— Select supplier —</option>
            ${suppliers.map(s => `<option value="${_esc(String(s.id))}" data-name="${_esc(s.name)}">${_esc(s.name)}</option>`).join('')}
          </select>
          <button id="import-add-supplier-btn" class="btn btn-sm btn-outline"
            style="white-space:nowrap;font-size:12px">＋ Add Supplier</button>
          <span style="font-size:12px;color:var(--color-text-muted)">Tagged on every item &amp; batch imported</span>
        </div>
        ${options.supplierLoadError ? `<div style="margin-top:8px;color:var(--color-warning,#d97706);font-size:12px">Supplier list is unavailable. You can add a supplier or try again after refresh.</div>` : ''}
        <!-- Quick-add supplier inline form -->
        <div id="import-supplier-quick-form" style="display:none;margin-top:12px;padding:12px;background:var(--color-surface-2);border:1px solid var(--color-border);border-radius:8px">
          <p style="margin:0 0 10px;font-size:12px;font-weight:600;color:var(--color-text-muted)">NEW SUPPLIER</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px">
            <div>
              <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px">Name *</label>
              <input id="import-sup-name" placeholder="e.g. DC Sysco" style="width:100%;padding:6px 8px;border:1px solid var(--color-border);border-radius:6px;background:var(--color-surface);color:var(--color-text);font-size:13px" />
            </div>
            <div>
              <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px">Contact</label>
              <input id="import-sup-contact" placeholder="Sales rep name" style="width:100%;padding:6px 8px;border:1px solid var(--color-border);border-radius:6px;background:var(--color-surface);color:var(--color-text);font-size:13px" />
            </div>
            <div>
              <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px">Phone</label>
              <input id="import-sup-phone" placeholder="(555) 000-0000" type="tel" style="width:100%;padding:6px 8px;border:1px solid var(--color-border);border-radius:6px;background:var(--color-surface);color:var(--color-text);font-size:13px" />
            </div>
            <div>
              <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px">Email</label>
              <input id="import-sup-email" placeholder="orders@supplier.com" type="email" style="width:100%;padding:6px 8px;border:1px solid var(--color-border);border-radius:6px;background:var(--color-surface);color:var(--color-text);font-size:13px" />
            </div>
          </div>
          <div style="display:flex;gap:8px">
            <button id="import-sup-save" class="btn btn-sm btn-primary">💾 Save &amp; Select</button>
            <button id="import-sup-cancel" class="btn btn-sm btn-secondary">Cancel</button>
          </div>
        </div>
      </div>

      <!-- Step 1: Upload -->
      <div id="import-step-upload">
        <div id="import-dropzone"
          style="border:2px dashed var(--color-border);border-radius:12px;padding:40px 24px;
                 text-align:center;cursor:pointer;transition:border-color 0.2s,background 0.2s;
                 background:var(--color-surface)">
          <div style="font-size:36px;margin-bottom:10px">📄</div>
          <p style="margin:0 0 6px;font-weight:600;font-size:15px">Drop your invoices here</p>
          <p style="margin:0 0 14px;font-size:13px;color:var(--color-text-muted)">
            or click to browse — CSV or Excel (.xlsx) &middot; files import in selection order
          </p>
          <input type="file" id="import-file-input" accept=".csv,text/csv,.xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            style="display:none" multiple />
          <button class="btn btn-sm btn-outline" id="import-browse-btn">📂 Browse files</button>
        </div>
        <!-- Queue list -->
        <div id="import-queue-list" style="margin-top:14px;display:none"></div>
      </div>

      <!-- Step 3: Progress -->
      <div id="import-step-progress" style="display:none;text-align:center;padding:40px 20px">
        <div style="font-size:32px;margin-bottom:12px">⏳</div>
        <p id="import-progress-label" style="font-size:14px;font-weight:600;margin:0 0 16px">Importing…</p>
        <div style="background:var(--color-surface-2);border-radius:99px;height:10px;
                    overflow:hidden;max-width:400px;margin:0 auto 10px">
          <div id="import-progress-bar"
            style="height:100%;width:0%;background:var(--color-primary);border-radius:99px;
                   transition:width 0.15s"></div>
        </div>
        <p id="import-progress-count" style="font-size:12px;color:var(--color-text-muted)"></p>
      </div>

      <!-- Step 4: Done -->
      <div id="import-step-done" style="display:none;text-align:center;padding:40px 20px">
        <div id="import-done-icon" style="font-size:48px;margin-bottom:12px">🎉</div>
        <h3 id="import-done-title" style="margin:0 0 10px">Import Complete</h3>
        <div id="import-done-stats"
          style="display:flex;gap:20px;justify-content:center;flex-wrap:wrap;margin:16px 0 24px">
        </div>
        <div id="import-done-errors" style="margin:0 auto 20px;max-width:560px;text-align:left"></div>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button class="btn btn-sm btn-outline" id="import-again-btn">📥 Import another</button>
          <button class="btn btn-sm btn-outline" id="import-go-invoices-btn">🧳 View Invoices</button>
          <button class="btn btn-sm btn-primary" id="import-go-inventory-btn">📦 Go to Inventory</button>
        </div>
      </div>

    </div>
  `;

  _importBindEvents();
}

// ---------------------------------------------------------------------------
// Parsed rows state
// ---------------------------------------------------------------------------
let _importRows = [];         // array of parsed + enriched row objects
let _importSupplier = '';     // supplier name at upload time (display)
let _importSupplierId = null; // supplier DB id (numeric or string)
let _importSource = 'csv_import'; // 'csv_import' | 'xlsx_import'
let _importSession = 0;
let _importOwner = null;

// Multi-file queue
let _fileQueue        = [];   // [{file, supplierId, supplierName, status, result}]
let _queueProcessing  = false;
let _queueTotals      = { created: 0, updated: 0, errors: 0, total: 0, priceChanges: 0, zeroQty: 0, labelQueueItems: [] };

// ---------------------------------------------------------------------------
// Event bindings
// ---------------------------------------------------------------------------
function _importBindEvents() {
  const owner = _importOwner;
  const fileInput   = document.getElementById('import-file-input');
  const browseBtn   = document.getElementById('import-browse-btn');
  const dropzone    = document.getElementById('import-dropzone');

  // ── Quick-add supplier ──────────────────────────────────────────────────
  const addSupBtn   = document.getElementById('import-add-supplier-btn');
  const quickForm   = document.getElementById('import-supplier-quick-form');
  const supSaveBtn  = document.getElementById('import-sup-save');
  const supCancelBtn= document.getElementById('import-sup-cancel');
  const supSelect   = document.getElementById('import-supplier-select');

  addSupBtn?.addEventListener('click', () => {
    const visible = quickForm.style.display !== 'none';
    quickForm.style.display = visible ? 'none' : 'block';
    if (!visible) document.getElementById('import-sup-name')?.focus();
  });

  supCancelBtn?.addEventListener('click', () => {
    quickForm.style.display = 'none';
    ['import-sup-name','import-sup-contact','import-sup-phone','import-sup-email'].forEach(id => {
      const el = document.getElementById(id); if (el) el.value = '';
    });
  });

  supSaveBtn?.addEventListener('click', async (event) => {
    const nameVal = (document.getElementById('import-sup-name')?.value || '').trim();
    if (!nameVal) { alert('Supplier name is required.'); return; }
    await window.IGSDiagnostics.action('import:supplier-save', event.currentTarget, async () => {
      const newSupplier = {
        name:    nameVal,
        contact: (document.getElementById('import-sup-contact')?.value || '').trim(),
        phone:   (document.getElementById('import-sup-phone')?.value  || '').trim(),
        email:   (document.getElementById('import-sup-email')?.value  || '').trim(),
        notes:   '',
      };
      // Save to SQLite (same data used by Settings -> Suppliers)
      let newId;
      if (typeof window.DB.addSupplier === 'function') {
        newId = await window.DB.addSupplier(newSupplier);
      } else {
        // Legacy fallback: append to settings array
        const existing = (await window.DB.getSetting('suppliers')) || [];
        existing.push(nameVal);
        await window.DB.saveSetting('suppliers', existing);
        newId = nameVal;
      }
      if (_importOwner !== owner) return;
      // Add to dropdown and auto-select it
      const opt = document.createElement('option');
      opt.value         = String(newId);
      opt.dataset.name  = nameVal;
      opt.textContent   = nameVal;
      opt.selected      = true;
      supSelect?.appendChild(opt);
      // Hide form and clear fields
      quickForm.style.display = 'none';
      ['import-sup-name','import-sup-contact','import-sup-phone','import-sup-email'].forEach(id => {
        const el = document.getElementById(id); if (el) el.value = '';
      });
      showToast(`Supplier "${nameVal}" added & selected`, 'success');
    }, { message: `Could not save supplier: ${nameVal}`, extra: { supplierName: nameVal } });
  });
  // ────────────────────────────────────────────────────────────────────────

  browseBtn?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length) {
      _importEnqueueFiles(Array.from(fileInput.files));
      fileInput.value = ''; // reset so same files can be re-added
    }
  });

  // Drag and drop
  dropzone?.addEventListener('dragover', e => {
    e.preventDefault();
    dropzone.style.borderColor = 'var(--color-primary)';
    dropzone.style.background  = 'var(--color-primary-highlight, rgba(0,0,0,.04))';
  });
  dropzone?.addEventListener('dragleave', () => {
    dropzone.style.borderColor = '';
    dropzone.style.background  = '';
  });
  dropzone?.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.style.borderColor = '';
    dropzone.style.background  = '';
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) _importEnqueueFiles(files);
  });
  dropzone?.addEventListener('click', e => {
    if (e.target !== browseBtn) fileInput?.click();
  });
}

// ---------------------------------------------------------------------------
// Multi-file queue
// ---------------------------------------------------------------------------
function _importEnqueueFiles(files) {
  // Snapshot the supplier for each queued file so a later UI change cannot
  // accidentally assign an in-progress import to the wrong supplier.
  const supSel = document.getElementById('import-supplier-select');
  const supplierId = supSel?.value ? (isNaN(supSel.value) ? supSel.value : Number(supSel.value)) : null;
  const supplierName = (supSel?.selectedOptions?.[0]?.dataset?.name || supSel?.value || '').trim();
  _importSupplierId = supplierId;
  _importSupplier   = supplierName;

  // Guard: supplier must be selected
  if (!supplierId && !supplierName) {
    const supSel = document.getElementById('import-supplier-select');
    if (supSel) {
      supSel.style.borderColor = 'var(--color-error)';
      supSel.style.boxShadow   = '0 0 0 3px var(--color-error-highlight)';
      supSel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      supSel.focus();
      setTimeout(() => {
        supSel.style.borderColor = '';
        supSel.style.boxShadow   = '';
      }, 3000);
    }
    showToast('Please select a supplier before importing', 'error');
    return;
  }

  // If queue is idle (all done / empty), reset totals for a fresh batch
  const hasActive = _fileQueue.some(f => f.status === 'pending' || f.status === 'processing');
  if (!hasActive) {
    _fileQueue = [];
    _queueTotals = { created: 0, updated: 0, errors: 0, total: 0, priceChanges: 0, zeroQty: 0, labelQueueItems: [] };
    _importShowStep('upload');
  }

  let skipped = 0;
  files.forEach(file => {
    const isDupe = _fileQueue.some(
      e => e.file.name === file.name && e.file.size === file.size
    );
    if (isDupe) { skipped++; return; }
    _fileQueue.push({ file, supplierId, supplierName, status: 'pending', result: null });
  });

  if (skipped > 0) showToast(`${skipped} duplicate file${skipped > 1 ? 's' : ''} skipped — already in queue`, 'warning');

  _importRenderQueueList();
  if (!_queueProcessing) _importProcessQueue();
}

function _importRenderQueueList() {
  const el = document.getElementById('import-queue-list');
  if (!el) return;
  if (!_fileQueue.length) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = 'block';
  el.innerHTML = `
    <div style="border:1px solid var(--color-border);border-radius:10px;overflow:hidden;font-size:13px">
      <div style="padding:8px 14px;background:var(--color-surface-2);font-weight:600;font-size:12px;color:var(--color-text-muted);letter-spacing:.04em">FILE QUEUE</div>
      ${_fileQueue.map((entry, i) => {
        const icon  = entry.status === 'done'       ? '✅'
                    : entry.status === 'error'      ? '❌'
                    : entry.status === 'processing' ? '<span style="display:inline-block;animation:spin 1s linear infinite">⏳</span>'
                    : '🕒';
        const color = entry.status === 'done'  ? 'var(--color-success,#16a34a)'
                    : entry.status === 'error' ? 'var(--color-error)'
                    : entry.status === 'processing' ? 'var(--color-primary)'
                    : 'var(--color-text-muted)';
        const size  = (entry.file.size / 1024).toFixed(1);
        const extra = entry.result?.error ? ` — ${_esc(entry.result.error)}` : entry.result
          ? ` — ${entry.result.created} new, ${entry.result.updated} updated${entry.result.errors ? ', ' + entry.result.errors + ' err' : ''}` : '';
        return `<div style="display:flex;align-items:center;gap:10px;padding:9px 14px;
            border-top:${i > 0 ? '1px solid var(--color-border)' : 'none'};
            background:${entry.status === 'processing' ? 'var(--color-primary-highlight,rgba(0,0,0,.03))' : 'var(--color-surface)'}">
          <span>${icon}</span>
          <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:${color}">${_esc(entry.file.name)}</span>
          <span style="font-size:11px;color:var(--color-text-muted);white-space:nowrap">${size} KB${extra}</span>
        </div>`;
      }).join('')}
    </div>
  `;
  // inject spin keyframes once
  if (!document.getElementById('igs-spin-style')) {
    const s = document.createElement('style');
    s.id = 'igs-spin-style';
    s.textContent = '@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}';
    document.head.appendChild(s);
  }
}

async function _importProcessQueue() {
  if (_queueProcessing) return;
  const session = _importSession;
  _queueProcessing = true;
  _importShowStep('upload'); // stay on upload so queue list is visible

  for (let i = 0; i < _fileQueue.length; i++) {
    const entry = _fileQueue[i];
    if (entry.status !== 'pending') continue;

    entry.status = 'processing';
    _importRenderQueueList();

    try {
      _importSupplierId = entry.supplierId;
      _importSupplier = entry.supplierName;

      // Parse the file into _importRows
      await _importHandleFile(entry.file);
      if (session !== _importSession) return;

      // Auto-run the import (skip preview step)
      entry.commitRequested = true;
      const result = await _importRunImportSilent({
        supplierId: entry.supplierId,
        supplierName: entry.supplierName,
        progressLabel: `Importing file ${i + 1} of ${_fileQueue.length}: ${entry.file.name}`,
        queueProgress: {
          completedFiles: _fileQueue.filter(file => file.status === 'done' || file.status === 'error').length,
          totalFiles: _fileQueue.length,
        },
      });
      if (session !== _importSession) return;
      entry.status = 'done';
      entry.result = result;

      // Accumulate totals
      _queueTotals.created      += result.created;
      _queueTotals.updated      += result.updated;
      _queueTotals.errors       += result.errors;
      _queueTotals.total        += result.total;
      _queueTotals.priceChanges += result.priceChanges;
      _queueTotals.zeroQty      += result.zeroQty;
      _queueTotals.labelQueueItems.push(...(result.labelQueueItems || []));
    } catch (err) {
      if (session !== _importSession) return;
      window.IGSDiagnostics.capture("import:action", err, { toast: false });
      entry.status = 'error';
      entry.result = { error: entry.commitRequested && (!err.status || err.status >= 500)
        ? `Could not confirm the import. Check invoice history before retrying. ${err.message}` : err.message };
      _queueTotals.errors++;
    }

    _importSetQueueProgress({
      completedFiles: _fileQueue.filter(file => file.status === 'done' || file.status === 'error').length,
      totalFiles: _fileQueue.length,
    });
    _importRenderQueueList();
  }

  _queueProcessing = false;

  // All files done — show combined done screen
  _importShowDone({ ..._queueTotals, failedFiles: _fileQueue.filter(entry => entry.status === 'error') });
}

// ---------------------------------------------------------------------------
// File handling + CSV parse
// ---------------------------------------------------------------------------
async function _importHandleFile(file) {
  const session = _importSession;
  // Supplier already captured by _importEnqueueFiles; only re-read if called standalone
  if (!_importSupplierId && !_importSupplier) {
    const supSel = document.getElementById('import-supplier-select');
    _importSupplierId = supSel?.value ? (isNaN(supSel.value) ? supSel.value : Number(supSel.value)) : null;
    _importSupplier   = (supSel?.selectedOptions?.[0]?.dataset?.name || supSel?.value || '').trim();
  }

  const isExcel = /\.(xlsx|xls)$/i.test(file.name) ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    file.type === 'application/vnd.ms-excel';
  _importSource = isExcel ? 'xlsx_import' : 'csv_import';

  try {
    let raw;

    if (isExcel) {
      // ── Excel path: parse with SheetJS ────────────────────────────────────
      const XLSX = await window.IGSExcel.load();
      if (session !== _importSession) return;
      const buf  = await file.arrayBuffer();
      if (session !== _importSession) return;
      const wb   = XLSX.read(buf, { type: 'array', cellDates: true });
      // Use the first sheet
      const ws   = wb.Sheets[wb.SheetNames[0]];
      // sheet_to_csv produces the same comma-separated output our parser expects
      const csv  = XLSX.utils.sheet_to_csv(ws);
      raw = _importParseCSV(csv);
    } else {
      // ── CSV path (original) ───────────────────────────────────────────────
      const text = await file.text();
      if (session !== _importSession) return;
      raw = _importParseCSV(text);
    }

    _importRequireRows(raw, 'invoice');

    // Department stamping: Category=0 rows are section headers (Description = dept name)
    // All non-zero rows inherit the current department until the next header.
    let _currentDept = '';
    const deptRows = [];
    for (const r of raw) {
      const cat = (r['Category'] || '').trim();
      if (cat === '0') {
        _currentDept = (r['Description'] || '').trim();
        continue; // drop the header row itself
      }
      r._department = _currentDept;
      deptRows.push(r);
    }

    _importRows = deptRows.map(r => _importEnrichRow(r, {}, {}));
    const importable = _importRows.filter(row => row._status !== 'skip');
    if (!importable.length) throw new Error('No importable rows: each item needs a UPC and description.');
    if (importable.length > 10000) throw new Error('Invoice exceeds the maximum of 10000 rows.');
    for (const field of ['invoiceNo', 'invoiceDate', 'deliveryDate']) {
      if (new Set(importable.map(row => row[field] || '')).size > 1) {
        throw new Error('This file contains multiple invoice numbers or dates. Import one invoice per file.');
      }
    }
  } catch(err) {
    if (session !== _importSession) return;
    showToast('Failed to read file: ' + err.message, 'error');
    throw err; // re-throw so queue can mark entry as error
  }
}

// ---------------------------------------------------------------------------
// Run import
// ---------------------------------------------------------------------------
async function _importRunImportSilent(options = {}) {
  const session = _importSession;
  const supSel = document.getElementById('import-supplier-select');
  if (Object.hasOwn(options, 'supplierId')) {
    _importSupplierId = options.supplierId;
    _importSupplier = options.supplierName || '';
  } else if (supSel?.value) {
    _importSupplierId = supSel.value;
    _importSupplier = (supSel.selectedOptions?.[0]?.dataset?.name || supSel.value).trim();
  }
  const rows = _importRows.filter(row => row._status !== 'skip');
  if (!rows.length) throw new Error('Nothing to import');
  const first = rows[0];
  _importShowStep('progress');
  const label = document.getElementById('import-progress-label');
  if (label) label.textContent = options.progressLabel || 'Saving invoice and received stock...';
  if (options.queueProgress) {
    _importSetQueueProgress(options.queueProgress);
  } else {
    const bar = document.getElementById('import-progress-bar');
    const count = document.getElementById('import-progress-count');
    if (bar) bar.style.width = '0%';
    if (count) count.textContent = '';
  }
  const result = await window.DB.importInvoice(rows, {
    invoiceNo: first.invoiceNo || '',
    invoiceDate: first.invoiceDate || first.deliveryDate || '',
    deliveryDate: first.deliveryDate || first.invoiceDate || '',
    supplierId: _importSupplierId || null,
    supplierName: _importSupplier || '',
    source: _importSource,
  });
  if (session === _importSession && !options.queueProgress) {
    const bar = document.getElementById('import-progress-bar');
    if (bar) bar.style.width = '100%';
  }
  return result;
}

function _importSetQueueProgress({ completedFiles = 0, totalFiles = 0 } = {}) {
  const total = Math.max(0, Number(totalFiles) || 0);
  const completed = Math.min(total, Math.max(0, Number(completedFiles) || 0));
  const percent = total ? (completed / total) * 100 : 0;
  const bar = document.getElementById('import-progress-bar');
  const count = document.getElementById('import-progress-count');
  if (bar) bar.style.width = `${percent}%`;
  if (count) {
    const noun = total === 1 ? 'invoice file' : 'invoice files';
    count.textContent = `${completed} of ${total} ${noun} complete`;
  }
}

// ---------------------------------------------------------------------------
// Done screen
// ---------------------------------------------------------------------------
function _importShowDone({ created, updated, errors, total, priceChanges = 0, labelQueueItems = [], zeroQty = 0, failedFiles = [] }) {
  _importShowStep('done');
  const failed = failedFiles.length > 0 && total === 0;
  const title = document.getElementById('import-done-title');
  if (title) title.textContent = failed ? 'Import Failed' : errors ? 'Import Partially Complete' : 'Import Complete';
  const icon = document.getElementById('import-done-icon');
  if (icon) icon.textContent = errors ? '⚠️' : '🎉';
  const failures = document.getElementById('import-done-errors');
  if (failures) failures.innerHTML = failedFiles.map(entry =>
    `<p><strong>${_esc(entry.file.name)}</strong>: ${_esc(entry.result.error)}</p>`).join('');

  const stats = document.getElementById('import-done-stats');
  if (stats) {
    const cards = [
      { emoji: '✅', label: 'New items created', val: created,      color: '#16a34a' },
      { emoji: '🔄', label: 'Existing updated',  val: updated,      color: 'var(--color-primary)' },
      { emoji: '❌', label: 'Errors',             val: errors,       color: 'var(--color-error,#ef4444)' },
    ];
    if (zeroQty > 0) {
      cards.push({ emoji: '⛔', label: 'Not shipped (qty 0)', val: zeroQty, color: 'var(--color-warning,#d97706)' });
    }
    if (priceChanges > 0) {
      cards.push({ emoji: '🏷️', label: 'Price changes', val: priceChanges, color: 'var(--color-warning,#d97706)' });
    }
    stats.innerHTML = cards.map(s => `
      <div style="text-align:center;min-width:100px;padding:14px 20px;
                  background:var(--color-surface-2);border-radius:10px">
        <div style="font-size:26px">${s.emoji}</div>
        <div style="font-size:24px;font-weight:800;color:${s.color}">${s.val}</div>
        <div style="font-size:11px;color:var(--color-text-muted);margin-top:2px">${s.label}</div>
      </div>
    `).join('');

    // Show label-queue nudge if prices changed
    if (priceChanges > 0 && labelQueueItems.length > 0) {
      const nudge = document.createElement('div');
      nudge.style.cssText = 'margin-top:14px;padding:12px 16px;background:#fef3c7;' +
        'border:1px solid #d97706;border-radius:8px;font-size:13px;color:#78350f;max-width:560px;line-height:1.45';
      nudge.innerHTML = `<strong>🏷️ ${priceChanges} item${priceChanges !== 1 ? 's' : ''} had a price change.</strong> ` +
        `Print new shelf labels before shelving this delivery.`;
      stats.appendChild(nudge);
    }
  }

  const againButton = document.getElementById('import-again-btn');
  if (againButton) againButton.onclick = _importReset;
  const invoicesButton = document.getElementById('import-go-invoices-btn');
  if (invoicesButton) invoicesButton.onclick = () => _importNavigate('invoices');
  const inventoryButton = document.getElementById('import-go-inventory-btn');
  if (inventoryButton) inventoryButton.onclick = () => _importNavigate('inventory');

  {
    showToast(failed ? `Import failed — ${errors} error${errors === 1 ? '' : 's'}. No successful imports were confirmed.` :
      `Import done — ${created} new, ${updated} updated${errors ? `, ${errors} errors` : ''}`,
    failed ? 'error' : errors ? 'warning' : 'success');
  }
}

function _importNavigate(route) {
  const targetHash = `#${route}`;
  if (route === 'invoices') {
    const historyTab = document.getElementById('inv-tab-history');
    if (historyTab) {
      historyTab.click();
      if (window.location.hash !== targetHash) window.location.hash = targetHash;
      return;
    }
  }
  if (window.location.hash === targetHash) {
    window._rerenderCurrentPage?.();
  } else {
    window.location.hash = targetHash;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function _importShowStep(step) {
  ['upload', 'progress', 'done'].forEach(s => {
    const el = document.getElementById(`import-step-${s}`);
    if (el) el.style.display = s === step ? '' : 'none';
  });
}

function _importReset() {
  _importResetState();
  _importShowStep('upload');
  const fi = document.getElementById('import-file-input');
  if (fi) fi.value = '';
  _importRenderQueueList();
}

function _importResetState() {
  _importSession++;
  _importRows        = [];
  _importSupplier    = '';
  _importSupplierId  = null;
  _fileQueue         = [];
  _queueProcessing   = false;
  _queueTotals       = { created: 0, updated: 0, errors: 0, total: 0, priceChanges: 0, zeroQty: 0, labelQueueItems: [] };
}

var _esc = escHtml;

window.IGSImportInternals = {
  parseCSV: _importParseCSV,
  requireRows: _importRequireRows,
  normalizeCsvDate: _importNormalizeCsvDate,
  enrichRow: _importEnrichRow,
};
