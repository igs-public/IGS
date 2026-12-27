/**
 * reports.js — Reports page controller
 * Tabs: Discards | Received stock entries from receiving and invoice imports
 * IGS Inventory App
 */

var { getAllDiscards, getAllStockLog, deleteDiscard } = window.LogsDB || {};
let confirmModalBound = false;

function reportDepartmentLabel(item) {
  const root = [item?.departmentCode || item?.department_code, item?.departmentName || item?.department_name].filter(Boolean).join(' ');
  const child = [item?.subdepartmentCode || item?.subdepartment_code, item?.subdepartmentName || item?.subdepartment_name].filter(Boolean).join(' ');
  return [root, child].filter(Boolean).join(' / ') || item?.category || '';
}

function isReceivedStockLog(entry = {}) {
  const type = entry.type || entry.logType;
  return type === 'batch_in' || type === 'invoice_in';
}

function receivedSupplier(entry = {}) {
  return entry.reason
    ? entry.reason.replace('Received from ', '').replace('Stock received', 'Unknown')
    : entry.supplier || 'Unknown';
}

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['reports'] = {
  async init(container) {
    const lifecycle = new AbortController();
    container._pageCleanup = () => lifecycle.abort();

container.innerHTML = `
  <main class="section">
    <h2 class="page-title">Reports</h2>

    <div class="tabs" role="tablist">
      <button class="tab-btn active" role="tab" aria-selected="true"  data-tab="discards">🗑️ Discards</button>
      <button class="tab-btn"        role="tab" aria-selected="false" data-tab="received">📥 Received</button>
    </div>

    <div id="tab-discards" class="tab-panel active">
      <div class="cards-grid" style="grid-template-columns:repeat(4,1fr)">
        <div class="card"><div class="card-icon">🗑️</div><div class="card-label">Total Units</div><div class="card-value card-value--danger" id="d-stat-units">—</div></div>
        <div class="card"><div class="card-icon">💸</div><div class="card-label">Est. Value Lost</div><div class="card-value card-value--danger" id="d-stat-value">—</div></div>
        <div class="card"><div class="card-icon">🔖</div><div class="card-label">Top Reason</div><div class="card-value" id="d-stat-reason" style="font-size:14px">—</div></div>
        <div class="card"><div class="card-icon">📝</div><div class="card-label">Records</div><div class="card-value" id="d-stat-records">—</div></div>
      </div>
      <div class="dashboard-section" style="margin-bottom:16px">
        <div class="dashboard-section-header"><h3>📊 Discard Reasons Breakdown</h3></div>
        <div id="d-reason-breakdown" style="display:flex;flex-wrap:wrap;gap:8px;padding:8px 0"></div>
      </div>
      <div class="toolbar">
        <input type="date" id="d-filter-from" class="input-select" />
        <input type="date" id="d-filter-to"   class="input-select" />
        <select id="d-filter-department" class="input-select"><option value="">All Departments</option></select>
        <select id="d-filter-reason"   class="input-select"><option value="">All Reasons</option></select>
        <button id="d-btn-clear" class="btn btn-secondary">Clear</button>
        <button id="btn-export-csv" class="btn btn-secondary">⬇️ Export CSV</button>
      </div>
      <div class="table-wrapper">
        <table><thead><tr>
          <th>Date</th><th>Item</th><th>SKU</th><th class="col-supplier">Supplier</th>
          <th>Qty</th><th>Reason</th><th class="col-expiry">Expiry</th><th>Est. Value</th><th></th>
        </tr></thead><tbody id="discards-tbody"></tbody></table>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:6px">
        <span id="d-pagination-info" style="font-size:12px;color:var(--color-text-muted)"></span>
        <div id="d-pagination" class="inv-pagination" style="display:none"></div>
      </div>
    </div>

    <div id="tab-received" class="tab-panel">
      <div class="cards-grid" style="grid-template-columns:repeat(4,1fr)">
        <div class="card"><div class="card-icon">📥</div><div class="card-label">Total Received (30d)</div><div class="card-value card-value--success" id="r-stat-units">—</div></div>
        <div class="card"><div class="card-icon">📦</div><div class="card-label">Receipt Lines (30d)</div><div class="card-value" id="r-stat-batches">—</div></div>
        <div class="card"><div class="card-icon">🏆</div><div class="card-label">Top Item (30d)</div><div class="card-value" id="r-stat-top" style="font-size:14px">—</div></div>
        <div class="card"><div class="card-icon">🚚</div><div class="card-label">Top Supplier</div><div class="card-value" id="r-stat-supplier" style="font-size:14px">—</div></div>
      </div>
      <div class="dashboard-section" style="margin-bottom:16px">
        <div class="dashboard-section-header"><h3>📊 Units Received by Supplier (30d)</h3></div>
        <div id="r-supplier-breakdown" style="display:flex;flex-wrap:wrap;gap:8px;padding:8px 0"></div>
      </div>
      <div class="toolbar">
        <input type="date" id="r-filter-from" class="input-select" />
        <input type="date" id="r-filter-to"   class="input-select" />
        <select id="r-filter-supplier" class="input-select"><option value="">All Suppliers</option></select>
        <select id="r-filter-department" class="input-select"><option value="">All Departments</option></select>
        <button id="r-btn-clear" class="btn btn-secondary">Clear</button>
      </div>
      <div class="table-wrapper">
        <table><thead><tr>
          <th>Received</th><th>Item</th><th>SKU</th><th>Department</th>
          <th class="col-supplier">Supplier</th><th>Qty</th><th>Expiry</th><th>Note</th>
        </tr></thead><tbody id="received-tbody"></tbody></table>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:6px">
        <span id="r-pagination-info" style="font-size:12px;color:var(--color-text-muted)"></span>
        <div id="r-pagination" class="inv-pagination" style="display:none"></div>
      </div>
    </div>
  </main>
`;

let allDiscards    = [];
let allReceived    = [];
let filteredDiscards    = [];
let filteredReceived    = [];
const RPT_PER_PAGE = 25;
let rptPages = { discards: 1, received: 1 };
let remoteReports = false;
let reportTotals = { discards: 0, received: 0 };
let reportSummaries = { discards: null, received: null };

// buildPaginationBar is defined in ui.js — shared across all modules
function _rptPaginate(containerId, list, page, perPage, onPageChange) {
  const barEl  = container.querySelector('#' + containerId);
  const infoEl = container.querySelector('#' + containerId.replace('-pagination', '-pagination-info'));
  buildPaginationBar(barEl, infoEl, list, page, perPage, onPageChange);
}

try {
  // Wire UI first (bindTabEvents / bindFilterEvents need the DOM)
  bindTabEvents();
  bindFilterEvents();
  bindExportEvent();
  bindConfirmModal();
  // Then load data — filter fns will now find their elements
  await loadAll();
  await populateFilterDropdowns();
} catch (err) {
  if (!lifecycle.signal.aborted) {
    window.IGSDiagnostics.capture("reports:action", err, { toast: false });
    showToast('Failed to load reports.', 'error');
  }
}

async function loadAll() {
  if (typeof fetch === 'function') {
    remoteReports = true;
    await Promise.all([loadRemoteReport('discards'), loadRemoteReport('received')]);
    return;
  }
  allDiscards = await getAllDiscards();

  // Build lookup map to enrich legacy records missing itemName/category/supplier
  const enrich = (r) => {
    if (!r.itemName || r.itemName === '—') r.itemName = '—';
    r.department = reportDepartmentLabel(r) || r.category || '';
    if (!r.supplier) r.supplier = 'Unknown';
    return r;
  };
  allDiscards    = allDiscards.filter(r => !r.deleted_at).map(enrich);

  const receivedQty = r => Number(r.delta ?? r.qty ?? r.quantity ?? 0) || 0;
  const log = await getAllStockLog();
  allReceived = log
    .filter(e => !e.deleted_at)
    .filter(isReceivedStockLog)
    .map(e => ({ ...e, delta: receivedQty(e), qty: e.qty ?? e.quantity ?? e.delta }))
    .map(enrich)
    .sort((a, b) => new Date(b.loggedAt) - new Date(a.loggedAt));

  allDiscards.sort((a, b) => new Date(b.discardedAt) - new Date(a.discardedAt));

  applyDiscardFilters();
  applyReceivedFilters();
}

async function loadRemoteReport(kind) {
  const prefix = kind === 'discards' ? 'd' : 'r';
  const params = new URLSearchParams({ kind: kind === 'discards' ? 'discard' : 'received', limit: String(RPT_PER_PAGE), offset: String((rptPages[kind] - 1) * RPT_PER_PAGE) });
  const fields = kind === 'discards'
    ? { from: 'd-filter-from', to: 'd-filter-to', departmentId: 'd-filter-department', reason: 'd-filter-reason' }
    : { from: 'r-filter-from', to: 'r-filter-to', departmentId: 'r-filter-department', supplier: 'r-filter-supplier' };
  Object.entries(fields).forEach(([key, id]) => { const value = getFormString(id, container); if (value) params.set(key, value); });
  const response = await fetch(`/api/reports/list?${params}`, { credentials: 'include', cache: 'no-store', signal: lifecycle.signal });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) throw new Error(payload.error || 'Unable to load report');
  const rows = (payload.data || []).map(row => ({
    ...row, id: row.id, itemId: row.item_id, itemName: row.item_name || '—', sku: row.item_sku || '', supplier: row.item_supplier || '',
    department: reportDepartmentLabel(row) || row.category || '', departmentId: row.department_id || '',
    loggedAt: row.created_at, discardedAt: row.created_at, expiryDate: row.expiry_date || '', qty: Math.abs(Number(row.quantity || 0)),
    delta: Math.abs(Number(row.quantity || 0)), estimatedValue: Math.abs(Number(row.quantity || 0)) * Number(row.cost_price ?? row.retail_price ?? 0),
  }));
  reportTotals[kind] = Number(payload.summary?.total || 0);
  reportSummaries[kind] = payload.summary || null;
  if (kind === 'discards') { allDiscards = filteredDiscards = rows; renderDiscardTable(rows); renderDiscardSummary(rows); }
  else { allReceived = filteredReceived = rows; renderReceivedTable(rows); renderReceivedSummary(rows); }
  // A full breakdown belongs to a later aggregate endpoint; do not imply that
  // one page of rows is a complete breakdown.
  renderBreakdown(`${prefix}-${kind === 'discards' ? 'reason' : 'supplier'}-breakdown`, rows.map(row => ({ ...row, supplierLabel: receivedSupplier(row) })), kind === 'discards' ? 'reason' : 'supplierLabel', kind === 'discards' ? 'qty' : 'delta');
}

// ── Tabs ──────────────────────────────────────────────
function bindTabEvents() {
  $qa('.tab-btn', container).forEach(btn => {
    on(btn, 'click', () => {
      $qa('.tab-btn', container).forEach(b => { removeClass(b, 'active', container); setAttr(b, 'aria-selected', 'false', container); });
      $qa('.tab-panel', container).forEach(p => removeClass(p, 'active', container));
      addClass(btn, 'active', container);
      setAttr(btn, 'aria-selected', 'true', container);
      addClass($q('#tab-' + btn.dataset.tab, container), 'active', container);
      setData($q('#btn-export-csv', container), 'tab', btn.dataset.tab, container);
    }, container);
  });
  const exportBtn = $q('#btn-export-csv', container);
  if (exportBtn) setData(exportBtn, 'tab', 'discards', container);
}

// ── DISCARDS ──────────────────────────────────────────
function applyDiscardFilters() {
  rptPages.discards = 1;
  if (remoteReports) { loadRemoteReport('discards').catch(err => { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('reports:load', err, { toast: false }); showToast('Failed to load discards.', 'error'); } }); return; }
  if (!$q('#d-filter-from', container)) return;
  const from     = getFormString('d-filter-from', container);
  const to       = getFormString('d-filter-to', container);
  const departmentId = getFormString('d-filter-department', container);
  const reason   = getFormString('d-filter-reason', container);

  filteredDiscards = allDiscards.filter(d => {
    const day = (d.discardedAt || '').slice(0,10);
    if (from && day < from) return false;
    if (to   && day > to)   return false;
    if (departmentId && d.departmentId !== departmentId) return false;
    if (reason   && d.reason   !== reason)   return false;
    return true;
  });
  renderDiscardTable(filteredDiscards);
  renderDiscardSummary(filteredDiscards);
  renderBreakdown('d-reason-breakdown', filteredDiscards, 'reason', 'qty');
}

function renderDiscardSummary(list) {
  const remote = reportSummaries.discards;
  if (remote) {
    const u = container.querySelector('#d-stat-units'); if (u) u.textContent = Number(remote.units || 0);
    const v = container.querySelector('#d-stat-value'); if (v) v.textContent = fmtCurrency(Number(remote.value || 0));
    const c = container.querySelector('#d-stat-records'); if (c) c.textContent = Number(remote.total || 0);
    return;
  }
  const units = list.reduce((s,d) => s + (d.qty||0), 0);
  const value = list.reduce((s,d) => s + (d.estimatedValue||0), 0);
  const rc    = {}; list.forEach(d => { if(d.reason) rc[d.reason]=(rc[d.reason]||0)+1; });
  const top   = Object.entries(rc).sort((a,b)=>b[1]-a[1])[0]?.[0] || '—';
  const u = container.querySelector('#d-stat-units');   if (u) u.textContent   = units;
  const v = container.querySelector('#d-stat-value');   if (v) v.textContent   = fmtCurrency(value);
  const r = container.querySelector('#d-stat-reason');  if (r) r.textContent  = top;
  const c = container.querySelector('#d-stat-records'); if (c) c.textContent = list.length;
}


function renderDiscardTable(list) {
  const tbody = container.querySelector('#discards-tbody');
  if (!tbody) return;
  if (!list.length) { setHTML(tbody.id, '<tr><td colspan="9" class="empty-row">No discard records found.</td></tr>', container); _rptPaginate('d-pagination', [], 1, RPT_PER_PAGE, ()=>{}); return; }
  const p = rptPages.discards;
  const slice = remoteReports ? list : list.slice((p-1)*RPT_PER_PAGE, p*RPT_PER_PAGE);
  setHTML(tbody.id, slice.map(d => `
    <tr>
      <td>${fmtDate(d.discardedAt, true)}</td>
      <td><strong>${esc(d.itemName||'—')}</strong></td>
      <td><code>${esc(d.sku||'—')}</code></td>
      <td class="col-supplier">${esc(d.supplier||'—')}</td>
      <td>${d.qty??0}</td>
      <td><span class="settings-tag" style="font-size:11px;padding:2px 7px">${esc(d.reason||'—')}</span></td>
      <td class="col-expiry">${d.expiryDate?fmtDate(d.expiryDate):'—'}</td>
      <td>${fmtCurrency(d.estimatedValue||0)}</td>
      <td><button class="btn-delete" data-type="discard" data-id="${esc(d.id)}" style="font-size:11px">Delete</button></td>
    </tr>
  `).join(''), container);
  if (remoteReports) renderRemotePager('d-pagination', 'd-pagination-info', 'discards');
  else _rptPaginate('d-pagination', list, p, RPT_PER_PAGE, np => { rptPages.discards = np; renderDiscardTable(list); });
}

// ── RECEIVED ─────────────────────────────────────────────
function applyReceivedFilters() {
  rptPages.received = 1;
  if (remoteReports) { loadRemoteReport('received').catch(err => { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('reports:load', err, { toast: false }); showToast('Failed to load received stock.', 'error'); } }); return; }
  if (!$q('#r-filter-from', container)) return;
  const from     = getFormString('r-filter-from', container);
  const to       = getFormString('r-filter-to', container);
  const supplier = getFormString('r-filter-supplier', container);
  const departmentId = getFormString('r-filter-department', container);

  filteredReceived = allReceived.filter(r => {
    const day = (r.loggedAt||'').slice(0,10);
    if (from && day < from) return false;
    if (to   && day > to)   return false;
    if (supplier && r.reason && !r.reason.includes(supplier)) return false;
    if (departmentId && r.departmentId !== departmentId) return false;
    return true;
  });
  renderReceivedTable(filteredReceived);
  renderReceivedSummary(filteredReceived);
  renderBreakdown('r-supplier-breakdown', filteredReceived.map(r => ({
    ...r,
    supplierLabel: receivedSupplier(r),
  })), 'supplierLabel', 'delta');
}

function renderReceivedSummary(list) {
  const remote = reportSummaries.received;
  if (remote) {
    setText('r-stat-units', Number(remote.units || 0), container);
    setText('r-stat-batches', Number(remote.total || 0), container);
    return;
  }
  const cutoff   = new Date(Date.now() - 30*24*60*60*1000).toISOString();
  const month    = list.filter(r => (r.loggedAt||'') >= cutoff);
  const units    = month.reduce((s,r) => s+(r.delta||0), 0);
  const batches  = month.length;
  const ic       = {}; month.forEach(r => { if(r.itemName) ic[r.itemName]=(ic[r.itemName]||0)+(r.delta||0); });
  const topItem  = Object.entries(ic).sort((a,b)=>b[1]-a[1])[0]?.[0] || '—';
  const sc       = {};
  month.forEach(r => {
    const sup = receivedSupplier(r);
    sc[sup] = (sc[sup]||0) + (r.delta||0);
  });
  const topSup = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || '—';
  setText('r-stat-units', units, container);
  setText('r-stat-batches', batches, container);
  setText('r-stat-top', topItem, container);
  setText('r-stat-supplier', topSup, container);
}

function renderReceivedTable(list) {
  if (!list.length) { setHTML('received-tbody', '<tr><td colspan="8" class="empty-row">No received stock records found. Use Receive or import an invoice to log deliveries.</td></tr>', container); _rptPaginate('r-pagination', [], 1, RPT_PER_PAGE, ()=>{}); return; }
  const p = rptPages.received;
  const slice = remoteReports ? list : list.slice((p-1)*RPT_PER_PAGE, p*RPT_PER_PAGE);
  setHTML('received-tbody', slice.map(r => {
    const supplier = receivedSupplier(r);
    return `<tr>
      <td>${fmtDate(r.loggedAt, true)}</td>
      <td><strong>${esc(r.itemName||'—')}</strong></td>
      <td><code>${esc(r.sku||'—')}</code></td>
      <td>${esc(r.department||'—')}</td>
      <td class="col-supplier">${esc(supplier)}</td>
      <td><strong style="color:var(--color-success)">+${r.delta||0}</strong></td>
      <td>—</td>
      <td>${esc(r.notes||'—')}</td>
    </tr>`;
  }).join(''), container);
  if (remoteReports) renderRemotePager('r-pagination', 'r-pagination-info', 'received');
  else _rptPaginate('r-pagination', list, p, RPT_PER_PAGE, np => { rptPages.received = np; renderReceivedTable(list); });
}

function renderRemotePager(barId, infoId, kind) {
  const total = reportTotals[kind]; const pages = Math.max(1, Math.ceil(total / RPT_PER_PAGE)); const page = rptPages[kind];
  setText(infoId, total ? `Showing ${(page - 1) * RPT_PER_PAGE + 1}–${Math.min(page * RPT_PER_PAGE, total)} of ${total} records` : '', container);
  const bar = container.querySelector('#' + barId); if (!bar) return;
  bar.style.display = pages > 1 ? '' : 'none';
  bar.innerHTML = `<button class="btn btn-secondary" data-rpt-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>‹ Prev</button><span style="padding:0 8px">Page ${page} of ${pages}</span><button class="btn btn-secondary" data-rpt-page="${page + 1}" ${page === pages ? 'disabled' : ''}>Next ›</button>`;
  bar.querySelectorAll('[data-rpt-page]').forEach(button => button.addEventListener('click', async () => { try { rptPages[kind] = Number(button.dataset.rptPage); await loadRemoteReport(kind); } catch (err) { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('reports:load', err, { toast: false }); showToast('Failed to load reports.', 'error'); } } }));
}

// ── Breakdown pills ───────────────────────────────────────────────
function renderBreakdown(containerId, list, groupKey, sumKey) {
  const el = container.querySelector('#' + containerId);
  if (!el) return;
  const map = {};
  list.forEach(r => {
    const k = r[groupKey] || 'Unknown';
    map[k] = (map[k]||0) + (r[sumKey]||0);
  });
  const entries = Object.entries(map).sort((a,b) => b[1]-a[1]);
  if (!entries.length) { el.innerHTML = '<span style="color:var(--color-text-muted);font-size:13px">No data yet.</span>'; return; }
  // Muted accent colors — readable in both light and dark mode.
  // Using semi-transparent tints with a matching border so they adapt
  // to the theme background instead of clashing with bright pastels.
  const accents = [
    { bg: 'rgba(59,130,246,0.12)',  border: 'rgba(59,130,246,0.35)',  text: 'var(--color-primary)' },
    { bg: 'rgba(34,197,94,0.12)',   border: 'rgba(34,197,94,0.35)',   text: 'var(--color-success)' },
    { bg: 'rgba(234,179,8,0.13)',   border: 'rgba(234,179,8,0.4)',    text: 'var(--color-warning,#b45309)' },
    { bg: 'rgba(168,85,247,0.12)',  border: 'rgba(168,85,247,0.35)',  text: 'var(--color-text)' },
    { bg: 'rgba(239,68,68,0.11)',   border: 'rgba(239,68,68,0.32)',   text: 'var(--color-danger)' },
    { bg: 'rgba(20,184,166,0.12)',  border: 'rgba(20,184,166,0.35)',  text: 'var(--color-text)' },
    { bg: 'rgba(249,115,22,0.12)',  border: 'rgba(249,115,22,0.35)',  text: 'var(--color-text)' },
    { bg: 'rgba(99,102,241,0.12)',  border: 'rgba(99,102,241,0.35)',  text: 'var(--color-text)' },
  ];
  el.innerHTML = entries.map(([k,v],i) => {
    const { bg, border, text } = accents[i % accents.length];
    return `<span style="background:${bg};border:1px solid ${border};color:${text};border-radius:20px;padding:5px 14px;font-size:12px;font-weight:600;white-space:nowrap">${esc(k)}: <strong>${v}</strong></span>`;
  }).join('');
}

// ── Populate Dropdowns ────────────────────────────────────────────
async function populateFilterDropdowns() {
  const [departments, dReasons, suppliers] = await Promise.all([
    window.DB.getAllDepartments(),
    getSetting('discardReasons'),
    getSetting('suppliers'),
  ]);

  const populate = (selId, items) => {
    const sel = container.querySelector('#' + selId);
    if (!sel) return;
    (items||[]).forEach(v => {
      const o = document.createElement('option');
      o.value = o.textContent = v;
      sel.appendChild(o);
    });
  };

  const departmentOptions = (departments || []).filter(department => !department.parentId).map(department => ({
    value: department.id,
    label: [department.code, department.name].filter(Boolean).join(' '),
  }));
  const populateDepartments = (selId) => {
    const sel = container.querySelector('#' + selId);
    if (!sel) return;
    departmentOptions.forEach(department => {
      const option = document.createElement('option');
      option.value = department.value;
      option.textContent = department.label;
      sel.appendChild(option);
    });
  };
  populateDepartments('d-filter-department');
  populate('d-filter-reason', dReasons || ['Expired','Damaged','Recalled','Spoiled','In-house consumption','Other']);
  populate('r-filter-supplier', suppliers);
  populateDepartments('r-filter-department');
}

// ── Filter Events ───────────────────────────────────────────────
function bindFilterEvents() {
  const on = (id, fn) => { const el = container.querySelector('#' + id); if (el) el.addEventListener('change', fn); };

  on('d-filter-from',     applyDiscardFilters);
  on('d-filter-to',       applyDiscardFilters);
  on('d-filter-department', applyDiscardFilters);
  on('d-filter-reason',   applyDiscardFilters);
  const dClear = container.querySelector('#d-btn-clear');
  if (dClear) dClear.addEventListener('click', () => {
    ['d-filter-from','d-filter-to','d-filter-department','d-filter-reason'].forEach(id => { const el = container.querySelector('#'+id); if(el) el.value=''; });
    applyDiscardFilters();
  });

  on('r-filter-from',     applyReceivedFilters);
  on('r-filter-to',       applyReceivedFilters);
  on('r-filter-supplier', applyReceivedFilters);
  on('r-filter-department', applyReceivedFilters);
  const rClear = container.querySelector('#r-btn-clear');
  if (rClear) rClear.addEventListener('click', () => {
    ['r-filter-from','r-filter-to','r-filter-supplier','r-filter-department'].forEach(id => { const el = container.querySelector('#'+id); if(el) el.value=''; });
    applyReceivedFilters();
  });

  // Delete handlers
  container.addEventListener('click', async e => {
    const btn = e.target.closest('.btn-delete');
    if (!btn) return;
    const id   = btn.dataset.id;
    const type = btn.dataset.type;
    if (!id) return;
    showConfirm({
      title:   'Delete Record?',
      message: 'This will hide the record from normal reports while keeping it in SQLite history.',
      onConfirm: async () => {
        try {
          if (type === 'discard')     await deleteDiscard(id);
          showToast('Record hidden.', 'warning');
          closeConfirm();
          await loadAll();
        } catch (err) { window.IGSDiagnostics.capture('reports:delete', err, { message: 'Error hiding record.' }); }
      }
    });
  });
}

// ── Export CSV ────────────────────────────────────────────────
function bindExportEvent() {
  const btn = container.querySelector('#btn-export-csv');
  if (!btn) return;
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    if (tab === 'discards')
      exportCSV(filteredDiscards,    ['discardedAt','itemName','sku','department','supplier','qty','reason','expiryDate','estimatedValue'], 'discards');
    if (tab === 'received')
      exportCSV(filteredReceived,    ['loggedAt','itemName','sku','department','reason','delta','notes'], 'received');
  });
}

function exportCSV(rows, headers, name) {
  if (!rows.length) { showToast('No records to export.','warning'); return; }
  const csvCell = value => {
    const raw = String(value ?? '');
    const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim());
    const safe = !numeric && /^[\s\u0000-\u001f]*[=+@-]/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const csv  = [headers.join(','), ...rows.map(r => headers.map(h => csvCell(r[h])).join(','))].join('\r\n');
  downloadCSV(`IGS-${name}-${new Date().toISOString().slice(0,10)}.csv`, csv);
  showToast('Exported!','success');
}

// ── Confirm Modal ───────────────────────────────────────────────
function bindConfirmModal() {
  // These controls live in the persistent application shell, while Reports is
  // recreated on each route visit. Bind them once so revisiting Reports does
  // not accumulate duplicate document and modal listeners.
  if (confirmModalBound) return;
  confirmModalBound = true;
  // Modal lives in app.html shell — use document.querySelector (intentional)
  const ok      = document.querySelector('#confirm-ok');
  const cancel  = document.querySelector('#confirm-cancel');
  const close   = document.querySelector('#confirm-close');
  const overlay = document.querySelector('#confirm-overlay');
  if (ok)      ok.addEventListener('click', () => { const h = ok._handler; if (h) h(); else closeConfirm(); });
  if (cancel)  cancel.addEventListener('click', closeConfirm);
  if (close)   close.addEventListener('click',  closeConfirm);
  if (overlay) overlay.addEventListener('click', e => { if(e.target===e.currentTarget) closeConfirm(); });
  document.addEventListener('keydown', e => { if(e.key==='Escape') closeConfirm(); });
}

function showConfirm({title='Are you sure?',message='',onConfirm}) {
  const overlay = document.querySelector('#confirm-overlay');
  const titleEl = document.querySelector('#confirm-title');
  const msgEl   = document.querySelector('#confirm-message');
  const ok      = document.querySelector('#confirm-ok');
  if (!overlay) return;
  if (titleEl) titleEl.textContent   = title;
  if (msgEl)   msgEl.textContent     = message;
  overlay.style.display = 'flex';
  if (ok) ok._handler = onConfirm;
}
function closeConfirm() {
  const overlay = document.querySelector('#confirm-overlay');
  const ok      = document.querySelector('#confirm-ok');
  if (overlay) overlay.style.display = 'none';
  if (ok) ok._handler = null;
}

  } // end init
};
