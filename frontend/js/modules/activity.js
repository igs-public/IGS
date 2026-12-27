/**
 * activity.js — Stock Activity Log page
 * Shows all stockLog entries (invoice receipts, batch activity, POS sales,
 * use, counts, and discards)
 * plus legacy consumption records, merged and sorted newest-first.
 */

var { getAllStockLog, getAllConsumption, getAllDiscards } = window.LogsDB || {};

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['activity'] = {
  async init(container) {
    const lifecycle = new AbortController();
    container._pageCleanup = () => { lifecycle.abort(); clearTimeout(searchTimer); };

    // Inject page HTML into container
    container.innerHTML = `
      <style>
        .act-stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(120px,1fr)); gap:10px; margin-bottom:20px; }
        .act-stat  { background:var(--color-card); border:1px solid var(--color-border); border-radius:10px; padding:14px 16px; text-align:center; }
        .act-stat__val  { font-size:22px; font-weight:700; color:var(--color-text); }
        .act-stat__lbl  { font-size:11px; font-weight:600; color:var(--color-text-muted); text-transform:uppercase; letter-spacing:.05em; margin-top:2px; }
        .act-filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:16px; align-items:flex-end; }
        .act-filters select, .act-filters input { padding:7px 9px; border:1px solid var(--color-border); border-radius:6px; font-size:13px; background:var(--color-bg); color:var(--color-text); }
        .act-filters label { font-size:11px; font-weight:600; color:var(--color-text-muted); text-transform:uppercase; display:block; margin-bottom:3px; }
        .act-type-badge { display:inline-block; padding:2px 8px; border-radius:20px; font-size:11px; font-weight:600; white-space:nowrap; }
        .act-type--in      { background:#dcfce7; color:#166534; }
        .act-type--use     { background:#dbeafe; color:#1e40af; }
        .act-type--count   { background:#fef9c3; color:#854d0e; }
        .act-type--discard { background:#fee2e2; color:#991b1b; }
        .act-type--legacy  { background:#f3f4f6; color:#6b7280; }
        .act-delta         { font-weight:700; font-size:13px; }
        .act-delta--pos    { color:#16a34a; }
        .act-delta--neg    { color:#dc2626; }
        .act-delta--zero   { color:#6b7280; }
        .act-item-name     { font-weight:600; font-size:13px; }
        .act-item-sku      { font-size:11px; color:var(--color-text-muted); }
        #activity-empty    { text-align:center; color:var(--color-text-muted); padding:40px; display:none; }
      </style>

      <h2 style="margin:0 0 4px;font-size:22px;font-weight:700">📊 Stock Activity</h2>
      <p style="margin:0 0 20px;font-size:13px;color:var(--color-text-muted)">Full ledger of every stock change — invoice receipts, batch arrivals, sales, counts, use, and discards.</p>

      <div class="act-stats">
        <div class="act-stat"><div class="act-stat__val" id="stat-in">—</div><div class="act-stat__lbl">Units In</div></div>
        <div class="act-stat"><div class="act-stat__val" id="stat-used">—</div><div class="act-stat__lbl">Units Used / Sold</div></div>
        <div class="act-stat"><div class="act-stat__val" id="stat-discard">—</div><div class="act-stat__lbl">Discarded</div></div>
        <div class="act-stat"><div class="act-stat__val" id="stat-count">—</div><div class="act-stat__lbl">Count Events</div></div>
        <div class="act-stat"><div class="act-stat__val" id="stat-total">—</div><div class="act-stat__lbl">Total Events</div></div>
      </div>

      <div class="act-filters">
        <div>
          <label>Type</label>
          <select id="filter-type">
            <option value="">All types</option>
            <option value="invoice_in">📥 Invoice Received</option>
            <option value="invoice_return">↩️ Invoice Return</option>
            <option value="batch_in">📦 Stock In</option>
            <option value="plu_out">🧾 Sold (POS)</option>
            <option value="use">✅ Used</option>
            <option value="count_adjust">🔢 Count Adjust</option>
            <option value="discard">🗑️ Discarded</option>
            <option value="legacy">📋 Legacy</option>
          </select>
        </div>
        <div>
          <label>Search item / SKU</label>
          <input type="text" id="filter-search" placeholder="Search…" style="min-width:160px" />
        </div>
        <div>
          <label>User</label>
          <input type="text" id="filter-user" placeholder="Name or username" style="min-width:150px" />
        </div>
        <div>
          <label>From</label>
          <input type="date" id="filter-date-from" />
        </div>
        <div>
          <label>To</label>
          <input type="date" id="filter-date-to" />
        </div>
        <div style="align-self:flex-end">
          <button class="btn btn-secondary" id="btn-clear-filters">Clear</button>
        </div>
      </div>

      <div class="table-wrapper">
        <table>
          <thead>
            <tr>
              <th>Date &amp; Time</th>
              <th>Type</th>
              <th>Item</th>
              <th>Department</th>
              <th>User</th>
              <th>Δ Qty</th>
              <th>Before → After</th>
              <th>Reason</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody id="activity-tbody"></tbody>
        </table>
        <div id="activity-empty">No activity records yet. Stock changes will appear here as you use the app.</div>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;flex-wrap:wrap;gap:6px">
        <span id="act-pagination-info" style="font-size:12px;color:var(--color-text-muted)"></span>
        <div id="act-pagination" class="inv-pagination" style="display:none"></div>
      </div>`;

const TYPE_META = {
  invoice_in:   { label: '📥 Invoice Received', cls: 'act-type--in',      sign: '+' },
  invoice_return:{ label: '↩️ Invoice Return',  cls: 'act-type--discard', sign: '-' },
  batch_in:     { label: '📦 Stock In',      cls: 'act-type--in',      sign: '+' },
  plu_out:      { label: '🧾 Sold (POS)',    cls: 'act-type--use',     sign: '-' },
  use:          { label: '✅ Used',           cls: 'act-type--use',     sign: '-' },
  count_adjust: { label: '🔢 Count Adjust',  cls: 'act-type--count',   sign: '±' },
  discard:      { label: '🗑️ Discarded',     cls: 'act-type--discard', sign: '-' },
  legacy:       { label: '📋 Log (legacy)',  cls: 'act-type--legacy',  sign: '~' },
};

let allRows  = [];
let filtered = [];
let actPage  = 1;
const ACT_PER_PAGE = 25;
let remoteSummary = null;
let remoteTotal = 0;
let searchTimer = null;

function activityDepartmentLabel(item) {
  const root = [item?.departmentCode || item?.department_code, item?.departmentName || item?.department_name].filter(Boolean).join(' ');
  const child = [item?.subdepartmentCode || item?.subdepartment_code, item?.subdepartmentName || item?.subdepartment_name].filter(Boolean).join(' ');
  return [root, child].filter(Boolean).join(' / ') || item?.category || '';
}

await loadData();
bindFilters();
renderSummary();
renderTable();

async function loadData() {
  // New servers provide a bounded, filtered ledger page plus aggregates. Keep
  // the legacy branch below for a desktop talking to an older server.
  if (typeof fetch === 'function') return loadRemotePage();
  const [logs, legacy, discards] = await Promise.all([
    getAllStockLog(),
    getAllConsumption(),
    getAllDiscards(),
  ]);

  // Current servers attach display fields to log rows.  The fallback keeps old
  // servers readable without making normal page loads download every item.
  const sourceRows = [...logs, ...legacy, ...discards];
  const needsLegacyItemLookup = sourceRows.some(r => r.itemId && !r.itemName && !r.item_name);
  const itemMap = needsLegacyItemLookup ? Object.fromEntries((await window.ItemCache.get()).map(item => [item.id, item])) : {};
  const enrich = (r) => {
    const legacyItem = itemMap[r.itemId];
    if (legacyItem) {
      if (!r.itemName || r.itemName === '\u2014') r.itemName = legacyItem.name || '\u2014';
      if (!r.sku) r.sku = legacyItem.sku || '';
      if (!r.department) r.department = activityDepartmentLabel(legacyItem) || r.category || '';
    }
    r.department = activityDepartmentLabel(r) || r.category || '';
    r.department = String(r.department || r.category || '');
    r.itemName = String(r.itemName || 'Unknown item');
    r.sku = String(r.sku || '');
    r.qtyBefore = r.qtyBefore ?? r.meta?.qtyBefore ?? null;
    r.qtyAfter = r.qtyAfter ?? r.meta?.qtyAfter ?? null;
    // stockLog stores logType, but renderer uses r.type
    if (!r.type && r.logType) r.type = r.logType;
    // stockLog stores qty as the change amount; map to delta if missing
    if (r.type === 'count_adjust' && r.variance != null) {
      r.delta = Number(r.variance);
      if (r.qty != null) {
        r.qtyAfter = Number(r.qty);
        r.qtyBefore = r.qtyAfter - r.delta;
      }
    } else if (r.delta == null && r.qty != null && r.type !== 'count_adjust') {
      const sign = (r.type === 'use' || r.type === 'discard') ? -1 : 1;
      r.delta = sign * r.qty;
    }
    r.userLabel = r.userUsername || r.userDisplayName || (r.userId != null ? `User #${r.userId}` : '');
    return r;
  };

  // Modern stock logs include these event types; the dedicated feeds below
  // retain their legacy fields, so including them twice corrupts the ledger.
  const enrichedLogs = logs.filter(r => !r.deleted_at && r.type !== 'discard' && r.type !== 'consumption').map(enrich);
  const legacyMapped = legacy.filter(r => !r.deleted_at).map(r => {
    const legacyItem = itemMap[r.itemId];
    return {
      id:        'c_' + r.id,
      type:      'legacy',
      itemId:    r.itemId,
      itemName:  r.itemName  || (legacyItem && legacyItem.name) || '—',
      sku:       r.sku       || (legacyItem && legacyItem.sku) || '',
      department: activityDepartmentLabel(legacyItem || r) || r.category || '',
      batchId:   r.batchId   || null,
      qtyBefore: null,
      qtyAfter:  null,
      delta:     -(r.qty || 0),
      reason:    r.reason    || '',
      notes:     r.notes     || '',
      loggedAt:  r.loggedAt,
      userId:    r.userId,
      userUsername: r.userUsername || '',
      userDisplayName: r.userDisplayName || '',
      userRole:  r.userRole || '',
      userLabel: r.userUsername || r.userDisplayName || (r.userId != null ? `User #${r.userId}` : ''),
    };
  });
  const discardRows = discards.filter(r => !r.deleted_at && !r.deletedAt).map(r => enrich({
    ...r,
    id: 'd_' + r.id,
    type: 'discard',
    delta: -Math.abs(Number(r.qty || 0)),
    loggedAt: r.discardedAt || r.loggedAt,
  }));
  allRows  = [...enrichedLogs, ...legacyMapped, ...discardRows].sort((a, b) => new Date(b.loggedAt) - new Date(a.loggedAt));
  filtered = [...allRows];
}

async function loadRemotePage() {
  const params = new URLSearchParams({ limit: String(ACT_PER_PAGE), offset: String((actPage - 1) * ACT_PER_PAGE) });
  const values = {
    type: getFormString('filter-type', container), search: getFormString('filter-search', container).trim(),
    user: getFormString('filter-user', container).trim(), from: getFormString('filter-date-from', container), to: getFormString('filter-date-to', container),
  };
  Object.entries(values).forEach(([key, value]) => { if (value) params.set(key, value); });
  const response = await fetch(`/api/reports/activity?${params}`, { credentials: 'include', cache: 'no-store', signal: lifecycle.signal });
  const payload = await response.json();
  if (!response.ok || payload.ok === false) throw new Error(payload.error || 'Unable to load activity');
  const normalize = row => {
    const meta = typeof row.meta === 'string' ? (() => { try { return JSON.parse(row.meta); } catch { return {}; } })() : (row.meta || {});
    const type = row.type || 'legacy';
    const quantity = Number(row.quantity ?? 0);
    const delta = type === 'count_adjust' && row.variance != null ? Number(row.variance) : quantity;
    return {
      ...row, meta, type, itemId: row.item_id, itemName: row.item_name || 'Unknown item', sku: row.sku || '',
      department: activityDepartmentLabel(row) || row.category || '', loggedAt: row.created_at,
      userId: row.user_id, userUsername: row.user_username || '', userDisplayName: row.user_display_name || '',
      userLabel: row.user_username || row.user_display_name || (row.user_id != null ? `User #${row.user_id}` : ''),
      qtyBefore: row.qty_before ?? meta.qtyBefore ?? null, qtyAfter: row.qty_after ?? meta.qtyAfter ?? null, delta,
    };
  };
  allRows = (payload.data || []).map(normalize);
  filtered = allRows;
  remoteSummary = payload.summary || null;
  remoteTotal = Number(payload.summary?.total ?? allRows.length);
}

function bindFilters() {
  on('filter-type', 'change', applyFilters, container);
  on('filter-search', 'input', applyFilters, container);
  on('filter-user', 'input', applyFilters, container);
  on('filter-date-from', 'change', applyFilters, container);
  on('filter-date-to', 'change', applyFilters, container);
  on('btn-clear-filters', 'click', clearFilters, container);
}

function applyFilters() {
  if (typeof fetch === 'function') {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      actPage = 1;
      try { await loadRemotePage(); renderSummary(); renderTable(); }
      catch (err) { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('activity:load', err, { toast: false }); showToast('Failed to load activity.', 'error'); } }
    }, 200);
    return;
  }
  const type   = getFormString('filter-type', container);
  const search = getFormString('filter-search', container).trim().toLowerCase();
  const user   = getFormString('filter-user', container).trim().toLowerCase();
  const from   = getFormString('filter-date-from', container);
  const to     = getFormString('filter-date-to', container);
  filtered = allRows.filter(r => {
    if (type   && r.type !== type) return false;
    if (search && !(String(r.itemName || '').toLowerCase().includes(search) || String(r.sku || '').toLowerCase().includes(search))) return false;
    if (user && !String(`${r.userLabel || ''} ${r.userUsername || ''} ${r.userDisplayName || ''}`).toLowerCase().includes(user)) return false;
    if (from   && r.loggedAt < from) return false;
    if (to     && String(r.loggedAt || '').slice(0,10) > to) return false;
    return true;
  });
  actPage = 1;
  renderSummary();
  renderTable();
}

function clearFilters() {
  setFormValue('filter-type', '', container);
  setFormValue('filter-search', '', container);
  setFormValue('filter-user', '', container);
  setFormValue('filter-date-from', '', container);
  setFormValue('filter-date-to', '', container);
  actPage = 1;
  if (typeof fetch === 'function') { loadRemotePage().then(() => { renderSummary(); renderTable(); }).catch(err => { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('activity:load', err, { toast: false }); showToast('Failed to load activity.', 'error'); } }); return; }
  filtered = [...allRows];
  renderSummary();
  renderTable();
}

function renderSummary() {
  if (remoteSummary) {
    setText('stat-in', Number(remoteSummary.units_in || 0).toLocaleString(), container);
    setText('stat-used', Number(remoteSummary.units_used || 0).toLocaleString(), container);
    setText('stat-discard', Number(remoteSummary.units_discarded || 0).toLocaleString(), container);
    setText('stat-count', Number(remoteSummary.count_events || 0).toLocaleString(), container);
    setText('stat-total', Number(remoteSummary.total || 0).toLocaleString(), container);
    return;
  }
  const totalIn      = filtered.filter(r => r.type === 'batch_in' || r.type === 'invoice_in').reduce((s,r)=>s+(r.delta||0),0);
  const totalUsed    = filtered.filter(r => r.type === 'use' || r.type === 'plu_out' || r.type === 'consumption').reduce((s,r)=>s+Math.abs(r.delta||0),0);
  const totalDiscard = filtered.filter(r => r.type === 'discard').reduce((s,r)=>s+Math.abs(r.delta||0),0);
  const totalCount   = filtered.filter(r => r.type === 'count_adjust').length;
  setText('stat-in', totalIn.toLocaleString(), container);
  setText('stat-used', totalUsed.toLocaleString(), container);
  setText('stat-discard', totalDiscard.toLocaleString(), container);
  setText('stat-count', totalCount.toLocaleString(), container);
  setText('stat-total', filtered.length.toLocaleString(), container);
}

function renderTable() {
  if (!filtered.length) {
    setHTML('activity-tbody', '', container);
    showEl('activity-empty', container);
    const bar = container.querySelector('#act-pagination');
    if (bar) bar.style.display = 'none';
    setText('act-pagination-info', '', container);
    return;
  }
  hideEl('activity-empty', container);
  const total      = remoteSummary ? remoteTotal : filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / ACT_PER_PAGE));
  if (actPage > totalPages) actPage = totalPages;
  const start = (actPage - 1) * ACT_PER_PAGE;
  const end   = Math.min(start + ACT_PER_PAGE, total);
  const slice = remoteSummary ? filtered : filtered.slice(start, end);
  setText('act-pagination-info', `Showing ${start + 1}–${end} of ${total} event${total !== 1 ? 's' : ''}`, container);
  setHTML('activity-tbody', slice.map(r => {
    const meta     = TYPE_META[r.type] || TYPE_META.legacy;
    const delta    = r.delta != null ? r.delta : null;
    const sign     = delta == null ? '' : delta > 0 ? '+' : delta < 0 ? '' : '±';
    const deltaFmt = delta == null ? '—' : `${sign}${delta}`;
    const deltaCls = delta == null ? '' : delta > 0 ? 'act-delta--pos' : delta < 0 ? 'act-delta--neg' : 'act-delta--zero';
    const beforeValue = Number(r.qtyBefore);
    const afterValue  = Number(r.qtyAfter);
    const before   = r.qtyBefore != null && Number.isFinite(beforeValue) ? beforeValue : '—';
    const after    = r.qtyAfter  != null && Number.isFinite(afterValue)  ? afterValue  : '—';
    return `
      <tr>
        <td>${fmtDate(r.loggedAt, true)}</td>
        <td><span class="act-type-badge ${meta.cls}">${meta.label}</span></td>
        <td>
          <div class="act-item-name">${esc(r.itemName)}</div>
          ${r.sku ? `<div class="act-item-sku">${esc(r.sku)}</div>` : ''}
        </td>
        <td>${esc(r.department || '—')}</td>
        <td>${esc(r.userLabel || 'Unknown')}</td>
        <td class="act-delta ${deltaCls}">${deltaFmt}</td>
        <td>${r.type === 'batch_in' ? '<span style="color:var(--color-text-muted);font-size:11px">new batch</span>' : r.type === 'invoice_in' ? '<span style="color:var(--color-text-muted);font-size:11px">invoice receipt</span>' : r.type === 'invoice_return' ? '<span style="color:var(--color-text-muted);font-size:11px">invoice return</span>' : `${before} → ${after}`}</td>
        <td>${esc(r.reason || '—')}</td>
        <td>${esc(r.notes  || '')}</td>
      </tr>`;
  }).join(''), container);
  // render pagination bar — shared utility from ui.js
  // pass null for infoEl: the info text above already uses 'events' wording
  if (remoteSummary) {
    const bar = container.querySelector('#act-pagination');
    if (bar) {
      bar.style.display = totalPages > 1 ? '' : 'none';
      bar.innerHTML = `<button class="btn btn-secondary" data-act-page="${actPage - 1}" ${actPage === 1 ? 'disabled' : ''}>Previous</button><span style="padding:0 8px">Page ${actPage} of ${totalPages}</span><button class="btn btn-secondary" data-act-page="${actPage + 1}" ${actPage === totalPages ? 'disabled' : ''}>Next</button>`;
      bar.querySelectorAll('[data-act-page]').forEach(button => button.addEventListener('click', async () => { try { actPage = Number(button.dataset.actPage); await loadRemotePage(); renderSummary(); renderTable(); } catch (err) { if (!lifecycle.signal.aborted) { window.IGSDiagnostics?.capture?.('activity:load', err, { toast: false }); showToast('Failed to load activity.', 'error'); } } }));
    }
    return;
  }
  buildPaginationBar(
    container.querySelector('#act-pagination'),
    null,
    filtered, actPage, ACT_PER_PAGE,
    p => { actPage = p; renderTable(); }
  );
}


  } // end init
};
