/**
 * pos-import.js — POS PLU Movement Report importer
 * Registered as window.IGS_PAGES['pos-import']
 *
 * Flow:
 *  1. User uploads a PLU Movement Report (tab-separated .txt or .csv)
 *  2. File is parsed; rows classified as:
 *       ✅ Matched    — UPC found in IGS items
 *       🔄 New UPC    — not in IGS, will create stub record
 *       ⚖️  Scale item  — IType=Scale, excluded from reconciliation
 *       ⛔ Skipped    — no UPC or zero qty sold
 *  3. Diff computed against last snapshot (cumulative → period sales)
 *  4. User confirms import
 *  5. Server transaction saves snapshot, sales, stubs and stock deductions together.
 */

'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['pos-import'] = {
  init: async function (container) {
    const lifecycle = { disposed: false, request: 0, pending: false };
    container._posLifecycle = lifecycle;
    container._pageCleanup = () => { lifecycle.disposed = true; lifecycle.request++; };
    await _posImportRender(container);
  }
};

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const PLU_COLS = {
  ad:          0,
  upc:         1,
  description: 2,
  itype:       3,
  dp:          4,
  sd:          5,
  commodity:   6,
  sellPrice:   7,
  avgPrice:    8,
  quantity:    9,
  weight:      10,
  revenue:     11,
  cost:        12,
  margin:      13,
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────
var _esc = escHtml;

/** Strip leading zeros from a UPC string for matching */
function normalizeUPC(raw) {
  return window.IGSBarcode?.canonical?.(raw) || '';
}

function barcodeVariants(raw) {
  return window.IGSBarcode?.variants?.(raw) || [normalizeUPC(raw)].filter(Boolean);
}

function findBarcodeMatch(map, row) {
  for (const value of barcodeVariants(row.upcRaw || row.upc)) {
    const match = map.get(value);
    if (match) return match;
  }
  for (const value of barcodeVariants(row.upc)) {
    const match = map.get(value);
    if (match) return match;
  }
  return null;
}

/** Parse a dollar string like "$4.75" → 4.75 */
function parseDollar(s) {
  const raw=cleanPluCell(s).replace(/\$/g,'').replace(/,/g,'').trim();
  if(!raw)return 0;
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)||!Number.isFinite(Number(raw)))throw new Error('Invalid PLU amount: '+raw);
  return Number(raw);
}

/** Remove the NUL framing and CSV-style quotes used by legacy POS exports. */
function cleanPluCell(value) {
  return String(value ?? '')
    .replace(/\0/g, '')
    .trim()
    .replace(/^"|"$/g, '')
    .trim();
}

// ─── PARSER ──────────────────────────────────────────────────────────────────

/**
 * Parse PLU Movement Report tab-separated file.
 * Returns array of row objects.
 */
function parsePLU(text) {
  const lines = String(text || '').split(/\r\n|\n|\r/);
  const rows  = [];

  for (const line of lines) {
    const cols = line.split('\t');
    if (cols.length < 10) {
      if (/^\d+$/.test(cleanPluCell(cols[PLU_COLS.upc])) && cleanPluCell(cols[PLU_COLS.description])) throw new Error('Invalid PLU columns: a product row is incomplete.');
      continue;
    }

    const upcRaw = cleanPluCell(cols[PLU_COLS.upc]);
    const desc   = cleanPluCell(cols[PLU_COLS.description]);
    const itype  = cleanPluCell(cols[PLU_COLS.itype]).toLowerCase();
    const upc    = normalizeUPC(upcRaw);

    // Skip header rows, empty UPCs, or rows with no description
    if (!upc || upc === '0' || desc === 'Description' || desc === '') continue;
    // Skip rows where UPC is all zeros (no description / uncoded items)
    if (/^0+$/.test(upcRaw)) continue;

    const quantityText = cleanPluCell(cols[PLU_COLS.quantity]);
    if (!/^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/.test(quantityText)) throw new Error('Invalid PLU quantity: ' + quantityText);
    const qty = Number(quantityText.replace(/,/g,''));
    if (!Number.isFinite(qty) || (itype !== 'scale' && !Number.isSafeInteger(qty))) throw new Error('PLU unit quantity must be a nonnegative integer');

    rows.push({
      upc,
      upcRaw,
      description: desc,
      itype,
      isScale: itype === 'scale',
      quantity: qty,
      sellPrice: parseDollar(cols[PLU_COLS.sellPrice]),
      avgPrice:  parseDollar(cols[PLU_COLS.avgPrice]),
      revenue:   parseDollar(cols[PLU_COLS.revenue]),
      cost:      parseDollar(cols[PLU_COLS.cost]),
      dp:        cleanPluCell(cols[PLU_COLS.dp]),
    });
  }
  return rows;
}

function requirePLURows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('No PLU movement rows found. Check that the file is not empty and uses the expected POS export format.');
  }
  return rows;
}

/**
 * Compute diff between new snapshot rows and previous snapshot rows.
 * Returns rows with qtySold = newQty - prevQty (clamped to 0).
 * Detects POS counter reset (new total < old total) and warns.
 */
function diffSnapshots(newRows, prevRows) {
  const prevMap = new Map();
  if (prevRows) {
    for (const r of prevRows) {
      prevMap.set(r.upc, r.quantity || 0);
    }
  }

  const diffed = [];
  let resetWarning = false;

  for (const row of newRows) {
    const prevQty = prevMap.get(row.upc) || 0;
    let qtySold = row.quantity - prevQty;

    // Detect reset: new qty is significantly lower than previous
    if (prevQty > 0 && row.quantity < prevQty * 0.5) {
      resetWarning = true;
      // On reset, treat the new value as the full period qty
      qtySold = row.quantity;
    }

    if (qtySold < 0) qtySold = 0;

    diffed.push({ ...row, qtySold, prevQty, resetDetected: prevQty > 0 && row.quantity < prevQty * 0.5 });
  }

  return { diffed, resetWarning };
}

// ─── RENDER ──────────────────────────────────────────────────────────────────

async function _posImportRender(container) {
  const lifecycle = container._posLifecycle || (container._posLifecycle = { disposed: false, request: 0, pending: false });
  const request = ++lifecycle.request;
  const lastSnap = await window.PosDB.getPosImportContext();
  if (lifecycle.disposed || lifecycle.request !== request) return;

  container.innerHTML = `
    <div style="max-width:900px;margin:0 auto;padding:20px 16px" id="pos-import-root">

      <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
        <h2 style="margin:0;font-size:20px">📊 POS Sales Import</h2>
        <span style="font-size:12px;color:var(--color-text-muted)">PLU Movement Report (.ttx / .txt tab-separated)</span>
      </div>

      ${lastSnap ? `
        <div style="margin-bottom:16px;padding:10px 14px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;font-size:12px;color:var(--color-text-muted)">
          📎 Last snapshot: <strong style="color:var(--color-text)">${_esc(lastSnap.filename)}</strong>
          ${lastSnap.reportDate
            ? `— report date <strong style="color:var(--color-text)">${_esc(fmtDate(lastSnap.reportDate))}</strong>`
            : `uploaded ${_esc(fmtDate(lastSnap.importedAt))}`
          } &mdash;
          sales will be diffed against this snapshot to calculate the period.
          <button id="pos-delete-snap-btn" style="margin-left:12px;font-size:11px;color:var(--color-error);background:none;border:none;cursor:pointer;text-decoration:underline">Delete snapshot</button>
        </div>
      ` : `
        <div style="margin-bottom:16px;padding:10px 14px;background:var(--color-warning-highlight);border:1px solid var(--color-warning);border-radius:8px;font-size:12px;color:var(--color-warning)">
          ⚠️ No previous snapshot — this will be your <strong>baseline</strong>. Quantities from this file will be saved but sales period calculation starts with the <em>next</em> import.
        </div>
      `}

      <!-- Report date picker -->
      <div style="margin-bottom:14px;padding:12px 14px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <label style="font-size:13px;font-weight:600;white-space:nowrap">📅 Report Period End Date</label>
        <input type="date" id="pos-report-date"
          value="${_posLocalDate()}"
          style="padding:6px 10px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);color:var(--color-text);flex:1;min-width:160px" />
        <span style="font-size:12px;color:var(--color-text-muted)">Set the date this PLU report was run on your POS system</span>
      </div>

      <!-- File drop zone -->
      <div id="pos-drop-zone"
        style="border:2px dashed var(--color-border);border-radius:12px;padding:40px 24px;
               text-align:center;cursor:pointer;background:var(--color-surface);
               transition:border-color 0.2s,background 0.2s" >
        <div style="font-size:32px;margin-bottom:8px">📄</div>
        <div style="font-size:15px;font-weight:600;margin-bottom:4px">Drop PLU Movement Report here</div>
        <div style="font-size:12px;color:var(--color-text-muted)">Tab-separated .ttx / .txt / .csv export from your POS</div>
        <input type="file" id="pos-file-input" style="display:none">
        <button id="pos-browse-btn" style="margin-top:14px;padding:8px 20px;background:var(--color-primary);
          color:#fff;border:none;border-radius:6px;font-size:13px;cursor:pointer;font-weight:600">
          Browse File
        </button>
      </div>

      <div id="pos-preview-area" style="margin-top:20px"></div>
    </div>
  `;

  _posImportBindEvents(container, lastSnap);
}

function _posImportBindEvents(container, lastSnap) {
  let currentFile=null;
  const dropZone      = container.querySelector('#pos-drop-zone');
  const fileInput     = container.querySelector('#pos-file-input');
  const browseBtn     = container.querySelector('#pos-browse-btn');
  const deleteBtn     = container.querySelector('#pos-delete-snap-btn');
  const reportDateEl  = container.querySelector('#pos-report-date');

  const getReportDate = () => reportDateEl?.value || _posLocalDate();

  browseBtn.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('click', (e) => { if (e.target === dropZone) fileInput.click(); });

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--color-primary)';
    dropZone.style.background  = 'var(--color-primary-highlight)';
  });
  dropZone.addEventListener('dragleave', () => {
    dropZone.style.borderColor = 'var(--color-border)';
    dropZone.style.background  = 'var(--color-surface)';
  });
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--color-border)';
    dropZone.style.background  = 'var(--color-surface)';
    const file = e.dataTransfer.files[0];
    if (file) {currentFile=file;_handlePosFile(file, container, lastSnap, getReportDate());}
  });

  fileInput.addEventListener('change', () => {
    const file=fileInput.files[0];
    fileInput.value='';
    if (file) {currentFile=file;_handlePosFile(file, container, lastSnap, getReportDate());}
  });
  reportDateEl?.addEventListener('change',()=>{
    if(currentFile&&!container._posLifecycle?.pending)_handlePosFile(currentFile,container,lastSnap,getReportDate());
  });

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      const lifecycle = container._posLifecycle;
      const ok = await confirmModalAsync('Delete Snapshot', 'Delete this baseline? Snapshots with recorded sales or later imports must be retained.');
      if (!ok || lifecycle?.disposed || lifecycle?.pending) return;
      try {
        await window.PosDB.deletePosBaseline(lastSnap.id);
        if (!lifecycle?.disposed) await _posImportRender(container);
      } catch (err) { if (!lifecycle?.disposed) window.IGSDiagnostics.capture('pos-import:delete', err, { message: err.message }); }
    });
  }
}

function _posLocalDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

async function _handlePosFile(file, container, lastSnap, reportDate) {
  const lifecycle = container._posLifecycle || (container._posLifecycle = {disposed:false,request:0,pending:false});
  if (lifecycle.disposed || lifecycle.pending) return;
  const request = ++lifecycle.request;
  const current = () => !lifecycle.disposed && lifecycle.request === request;
  const preview = container.querySelector('#pos-preview-area');
  preview.innerHTML = `<div style="text-align:center;padding:30px;color:var(--color-text-muted)">Parsing file…</div>`;
  try {
    const text = await file.text();
    if (!current()) return;
    const rows = requirePLURows(parsePLU(text));
    const result = await window.PosDB.previewPosImport(rows, reportDate);
    if (!current()) return;
    _renderPreview(preview, result.classified, file.name, text, rows, result.previous,
      result.resetWarning, container, reportDate, {siteId:result.siteId,previewKey:result.previewKey,request});
  } catch (err) {
    if (!current()) return;
    preview.innerHTML = `<div style="padding:16px;color:var(--color-error);background:var(--color-error-highlight);border-radius:8px">⛔ Error parsing file: ${_esc(err.message)}</div>`;
  }
}

window.IGSPosImportInternals = {
  parsePLU,
  requirePLURows,
  diffSnapshots,
  normalizeUPC,
  barcodeVariants,
  findBarcodeMatch,
  parseDollar,
};

function _renderPreview(preview, classified, filename, rawText, rawRows, lastSnap, resetWarning, container, reportDate, context = {}) {
  const matched   = classified.filter(r => r.status === 'matched');
  const newUPC    = classified.filter(r => r.status === 'new_upc');
  const scaleRows = classified.filter(r => r.status === 'scale');
  const isBaseline = !lastSnap;

  // Summary stats
  const totalSold = matched.reduce((s, r) => s + r.qtySold, 0);

  preview.innerHTML = `
    ${resetWarning ? `
      <div style="margin-bottom:12px;padding:10px 14px;background:var(--color-warning-highlight);
        border:1px solid var(--color-warning);border-radius:8px;font-size:12px;color:var(--color-warning)">
        ⚠️ POS counter reset detected on some items. Those items' quantities were treated as fresh period totals.
      </div>` : ''}

    ${isBaseline ? `
      <div style="margin-bottom:12px;padding:10px 14px;background:var(--color-primary-highlight);
        border:1px solid var(--color-primary);border-radius:8px;font-size:13px;color:var(--color-primary)">
        <strong>Baseline import</strong> — This snapshot will be saved as your starting point.
        Sales data will be calculated from the <em>next</em> import you make.
      </div>` : ''}

    <!-- Summary cards -->
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px">
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:12px;text-align:center">
        <div style="font-size:22px;font-weight:700;color:var(--color-primary)">${matched.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Matched to IGS</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:12px;text-align:center">
        <div style="font-size:22px;font-weight:700;color:var(--color-gold)">${newUPC.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">New UPCs (stubs)</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:12px;text-align:center">
        <div style="font-size:22px;font-weight:700;color:var(--color-text-muted)">${scaleRows.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Scale/Weight items</div>
      </div>
      ${!isBaseline ? `
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:12px;text-align:center">
        <div style="font-size:22px;font-weight:700;color:var(--color-text)">${totalSold.toLocaleString()}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Units sold this period</div>
      </div>` : ''}
    </div>

    <!-- Preview table -->
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:16px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border);display:flex;align-items:center;gap:10px">
        <span style="font-size:13px;font-weight:600">📶 Preview — ${classified.length} items parsed</span>
        <span style="font-size:11px;color:var(--color-text-muted)">${_esc(filename)}</span>
      </div>
      <div style="overflow-x:auto;max-height:400px;overflow-y:auto">
        <table style="width:100%;font-size:12px;border-collapse:collapse">
          <thead>
            <tr style="background:var(--color-surface-offset);position:sticky;top:0">
              <th style="padding:8px 10px;text-align:left;font-weight:600">Status</th>
              <th style="padding:8px 10px;text-align:left;font-weight:600">UPC</th>
              <th style="padding:8px 10px;text-align:left;font-weight:600">Description</th>
              <th style="padding:8px 10px;text-align:right;font-weight:600">Cumulative Qty</th>
              ${!isBaseline ? `<th style="padding:8px 10px;text-align:right;font-weight:600;color:var(--color-primary)">Sold This Period</th>` : ''}
              <th style="padding:8px 10px;text-align:left;font-weight:600">Matched Item</th>
            </tr>
          </thead>
          <tbody>
            ${classified.slice(0, 200).map(r => `
              <tr style="border-top:1px solid var(--color-border)">
                <td style="padding:7px 10px">${_statusBadge(r.status)}</td>
                <td style="padding:7px 10px;font-family:monospace;font-size:11px">${_esc(r.upc)}</td>
                <td style="padding:7px 10px">${_esc(r.description)}</td>
                <td style="padding:7px 10px;text-align:right">${r.quantity.toLocaleString()}</td>
                ${!isBaseline ? `<td style="padding:7px 10px;text-align:right;font-weight:${r.qtySold > 0 ? '600' : '400'};color:${r.qtySold > 0 ? 'var(--color-text)' : 'var(--color-text-muted)'}">${r.qtySold.toLocaleString()}</td>` : ''}
                <td style="padding:7px 10px;color:var(--color-text-muted);font-size:11px">${r.itemName ? _esc(r.itemName) : ''}</td>
              </tr>
            `).join('')}
            ${classified.length > 200 ? `<tr><td colspan="6" style="padding:10px;text-align:center;color:var(--color-text-muted);font-size:11px">… ${classified.length - 200} more rows not shown in preview</td></tr>` : ''}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Confirm button -->
    <div style="display:flex;gap:10px;justify-content:flex-end">
      <button id="pos-cancel-btn" style="padding:9px 20px;border:1px solid var(--color-border);border-radius:7px;
        background:var(--color-surface);color:var(--color-text);font-size:13px;cursor:pointer">
        Cancel
      </button>
      <button id="pos-confirm-btn" style="padding:9px 24px;background:var(--color-primary);color:#fff;
        border:none;border-radius:7px;font-size:13px;font-weight:600;cursor:pointer">
        ${isBaseline ? '💾 Save Baseline Snapshot' : '✅ Confirm Import'}
      </button>
    </div>

    <div id="pos-progress-area" style="margin-top:16px"></div>
  `;

  preview.querySelector('#pos-cancel-btn').addEventListener('click', () => {
    if (container._posLifecycle?.pending) return;
    if (container._posLifecycle) container._posLifecycle.request++;
    preview.innerHTML = '';
  });

  preview.querySelector('#pos-confirm-btn').addEventListener('click', () => {
    _confirmPosImport(classified, filename, rawRows, lastSnap, isBaseline, preview, container, reportDate, context);
  });
}

function _statusBadge(status) {
  const map = {
    matched:  '<span style="font-size:11px;background:var(--color-success-highlight);color:var(--color-success);padding:2px 7px;border-radius:4px">✅ Matched</span>',
    new_upc:  '<span style="font-size:11px;background:var(--color-gold-highlight);color:var(--color-gold);padding:2px 7px;border-radius:4px">🔄 New UPC</span>',
    scale:    '<span style="font-size:11px;background:var(--color-surface-offset);color:var(--color-text-muted);padding:2px 7px;border-radius:4px">⚖️ Scale</span>',
  };
  return map[status] || status;
}

function _renderPosImportProgress(target, step, detail, done, total) {
  if (!target) return;
  const safeDone = Math.max(0, Number(done || 0));
  const safeTotal = Math.max(0, Number(total || 0));
  const pct = safeTotal ? Math.min(100, Math.round((safeDone / safeTotal) * 100)) : 100;
  const count = safeTotal
    ? `${safeDone.toLocaleString()} / ${safeTotal.toLocaleString()}`
    : '';
  target.innerHTML = `
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;padding:14px">
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:8px">
        <div>
          <div style="font-size:13px;font-weight:700;color:var(--color-text)">${_esc(step)}</div>
          <div style="font-size:12px;color:var(--color-text-muted);margin-top:2px">${_esc(detail || '')}</div>
        </div>
        <div style="font-size:12px;color:var(--color-text-muted);white-space:nowrap">${count || `${pct}%`}</div>
      </div>
      <div style="background:var(--color-border);border-radius:999px;height:10px;overflow:hidden">
        <div style="background:var(--color-primary);height:100%;width:${pct}%;transition:width .18s ease"></div>
      </div>
    </div>`;
}

async function _confirmPosImport(classified, filename, rawRows, lastSnap, isBaseline, preview, container, reportDate, context = {}) {
  const lifecycle = container._posLifecycle || (container._posLifecycle = {disposed:false,request:0,pending:false});
  if (lifecycle.disposed || lifecycle.pending || (context.request != null && lifecycle.request !== context.request)) return;
  lifecycle.pending = true;
  const setBusy=busy=>{
    for(const selector of ['#pos-file-input','#pos-browse-btn','#pos-report-date','#pos-cancel-btn','#pos-delete-snap-btn']){
      const element=container.querySelector(selector);if(element)element.disabled=busy;
    }
    const drop=container.querySelector('#pos-drop-zone');if(drop)drop.style.pointerEvents=busy?'none':'';
  };
  setBusy(true);
  let saved=false;
  const request = lifecycle.request;
  const current = () => !lifecycle.disposed && lifecycle.request === request;
  const btn = preview.querySelector('#pos-confirm-btn');
  btn.disabled = true;
  btn.textContent = 'Saving…';
  const progressArea = preview.querySelector('#pos-progress-area');
  _renderPosImportProgress(progressArea, 'Saving PLU movement', 'Saving snapshot, sales and stock together', 0, 1);
  try {
    const result = await window.PosDB.importPosMovement({filename, rows:rawRows, reportDate,
      expectedPreviousId:lastSnap?.id || null, siteId:context.siteId || window.IGSSite?.getActiveId?.() || 'local-main-site',
      ...(context.previewKey?{previewKey:context.previewKey}:{})});
    if (!current()) return;
    saved=true;
    container.querySelector('#pos-preview-area').innerHTML = `
      <div style="background:var(--color-success-highlight);border:1px solid var(--color-success);border-radius:10px;padding:24px;text-align:center">
        <div style="font-size:28px;margin-bottom:8px">✅</div>
        <div style="font-size:16px;font-weight:700;margin-bottom:4px">${result.isBaseline ? 'Baseline snapshot saved!' : 'POS import complete!'}</div>
        <div style="font-size:13px;color:var(--color-text-muted);margin-bottom:16px">
          ${result.isBaseline ? `${result.rowCount} items saved as baseline. Import again next period to start tracking sales.`
            : `${result.matched} matched · ${result.totalSold.toLocaleString()} units sold · ${result.stubsCreated} new items added to inventory · ${result.scale} scale items`}
        </div>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          ${!result.isBaseline ? '<button id="pos-view-reconciliation" style="padding:8px 18px;background:var(--color-primary);color:#fff;border:none;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer">⚖️ View Reconciliation</button>' : ''}
          <button id="pos-import-another" style="padding:8px 18px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:6px;font-size:13px;cursor:pointer">Import Another</button>
        </div>
      </div>`;
    container.querySelector('#pos-import-another').addEventListener('click', () => _posImportRender(container).catch(err => {
      if (!lifecycle.disposed) window.IGSDiagnostics.capture('pos-import:reload', err);
    }));
    container.querySelector('#pos-view-reconciliation')?.addEventListener('click', () => {
      document.querySelector('#rec-tab-report')?.click();
    });
  } catch (err) {
    if (!current()) return;
    const message = !err.status || err.status >= 500 ? `Could not confirm the import. Reload the latest snapshot before starting a different import, or retry this exact request. ${err.message}` : err.message;
    progressArea.innerHTML = `<div style="padding:12px;color:var(--color-error);background:var(--color-error-highlight);border-radius:8px;font-size:13px">⛔ Import failed: ${_esc(message)}</div>`;
    btn.disabled = false;
    btn.textContent = 'Retry';
  } finally {
    lifecycle.pending = false;
    if(current()&&!saved)setBusy(false);
  }
}
