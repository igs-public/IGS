/**
 * reconciliation.js — Inventory Reconciliation Report
 * Registered as window.IGS_PAGES['reconciliation']
 *
 * Tabbed layout:
 *   Tab 1 – Report    : reconciliation table (Received vs Sold vs On-Hand)
 *   Tab 2 – PLU Import: full pos-import flow embedded inline
 *
 * #pos-import hash also lands here (router alias), opening PLU Import tab.
 *
 * Formula per item:
 *   Received  = receipts less invoice returns in the selected period
 *   Sold      = period POS unit sales (scale quantities remain separate)
 *   Expected  = opening stock + received + known adjustments - sold
 *   Scanned   = site stock at the selected period end (current if no end)
 *   Variance  = Scanned - Expected  (negative = shrinkage/loss)
 *
 * Report reads have no writes. Save Snapshot explicitly stores the selected report.
 * Server calculations include opening stock, invoice returns and known non-sales adjustments.
 */

'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['reconciliation'] = {
  init: async function (container) {
    const canManage = !window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission('pos.manage');
    const startTab = (window.location.hash === '#pos-import' && canManage) ? 'plu' : 'report';

    container.innerHTML = `
      <div style="max-width:1060px;margin:0 auto;padding:0 0 40px">
        <!-- Tab bar -->
        <div id="rec-tab-bar" style="display:flex;gap:0;border-bottom:2px solid var(--color-border);margin-bottom:0;padding:0 16px">
          <button id="rec-tab-report" data-tab="report"
            style="padding:12px 20px;font-size:14px;font-weight:600;border:none;background:none;cursor:pointer;
                   border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .18s;color:var(--color-text-muted)">
            ⚖️ Reconciliation
          </button>
          <button id="rec-tab-plu" data-tab="plu"
            style="padding:12px 20px;font-size:14px;font-weight:600;border:none;background:none;cursor:pointer;
                   border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .18s;color:var(--color-text-muted)">
            💳 PLU Import
          </button>
        </div>
        <!-- Tab panels -->
        <div id="rec-panel-report" style="padding:20px 16px"><div style="text-align:center;padding:40px;color:var(--color-text-muted)">Loading…</div></div>
        <div id="rec-panel-plu"    style="padding:20px 16px;display:none"></div>
      </div>`;

    const tabs   = container.querySelectorAll('[data-tab]');
    const panels = {
      report: container.querySelector('#rec-panel-report'),
      plu:    container.querySelector('#rec-panel-plu'),
    };
    const pluTab=container.querySelector('#rec-tab-plu');
    if (!canManage && pluTab) pluTab.style.display='none';

    let alive = true, pluInited = false;
    const reportState = {disposed:false,revision:0};
    panels.report._reconciliationState = reportState;
    container._pageCleanup = () => {
      alive = false;reportState.disposed = true;reportState.revision++;
      panels.plu._pageCleanup?.();
      panels.report._pageCleanup?.();
    };
    const switchTab = async tab => {
      if (!alive) return;
      if (tab==='plu'&&!canManage) return;
      reportState.revision++;
      tabs.forEach(t => {
        const active=t.dataset.tab===tab;
        t.style.color=active?'var(--color-primary)':'var(--color-text-muted)';
        t.style.borderBottomColor=active?'var(--color-primary)':'transparent';
      });
      panels.report.style.display=tab==='report'?'':'none';
      panels.plu.style.display=tab==='plu'?'':'none';
      if (tab==='plu'&&!pluInited) {
        panels.report._pageCleanup?.();
        const page=window.IGS_PAGES['pos-import'];
        if (!page?.init) {panels.plu.innerHTML='PLU Import module not loaded.';return;}
        pluInited=true;
        try {await page.init(panels.plu);} catch(err) {pluInited=false;throw err;}
      }
      if (tab==='report') {
        panels.plu._pageCleanup?.();pluInited=false;
        panels.report.innerHTML='<div><div style="text-align:center;padding:40px;color:var(--color-text-muted)">Loading…</div></div>';
        if (window.IGSStock) await window.IGSStock.mount(panels.report, 'reconciliation');
        else await _reconciliationLoad(panels.report);
      }
    };
    tabs.forEach(t=>t.addEventListener('click',()=>switchTab(t.dataset.tab).catch(err=>{
      if(alive) window.IGSDiagnostics.capture('reconciliation:tab',err);
    })));
    await switchTab(startTab);
    container._reloadReconciliation=()=>switchTab('report');
  }
};

// ─── HELPERS ─────────────────────────────────────────────────────────────────
var _esc = escHtml;

function _varClass(v) {
  if (v === null || v === undefined) return 'var(--color-text-muted)';
  if (v < -2) return 'var(--color-error)';
  if (v < 0)  return 'var(--color-warning)';
  if (v > 5)  return 'var(--color-blue)';
  return 'var(--color-success)';
}

function _varIcon(v) {
  if (v === null || v === undefined) return '—';
  if (v < 0) return '▼';
  if (v > 0) return '▲';
  return '✔';
}

function _reconciliationDepartmentLabel(row) {
  const root = [row.departmentCode, row.departmentName].filter(Boolean).join(' ');
  const child = [row.subdepartmentCode, row.subdepartmentName].filter(Boolean).join(' ');
  if (root && child) return `${root} / ${child}`;
  return root || child || row.department || row.category || 'Unassigned';
}

// ─── SERVER SAVE ────────────────────────────────────────────────────────────

/**
 * Push the computed reconciliation rows to the server.
 * A stable ID derived from the site and period lets repeated saves update the snapshot.
 */
async function _serverSaveReconciliation(rows, periodStartStr, periodEndStr, periodDays) {
  if (!rows || !rows.length) return;
  try {
    // Stable id: SHA-like key from period dates so the same period upserts
    const siteId = window.IGSSite?.getActiveId?.() || 'local-main-site';
    const idKey  = `rec:${siteId}:${periodStartStr || 'all'}:${periodEndStr || 'all'}`;
    // Simple deterministic UUID-ish string (no crypto needed, server upserts on conflict)
    const id = idKey;
    const now    = new Date().toISOString();
    // Slim rows for storage — drop large fields, keep what’s needed for server reports
    const slimRows = rows.map(r => ({
      itemId:   r.itemId,
      name:     r.name,
      barcode:  r.barcode,
      department: _reconciliationDepartmentLabel(r),
      departmentId: r.departmentId || '',
      subdepartmentId: r.subdepartmentId || '',
      departmentCode: r.departmentCode || '',
      subdepartmentCode: r.subdepartmentCode || '',
      // Keep the former field for existing history consumers.
      category: r.category,
      received: r.received,
      sold:     r.sold,
      opening: r.opening || 0,
      adjustments: r.adjustments || 0,
      expected: r.expected,
      scanned:  r.scanned,
      variance: r.variance,
      velocity: r.velocity,
      lastRcvd: r.lastRcvd,
    }));
    const response = await fetch('/api/pos/reconciliations', {
      method:  'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        id,
        site_id: siteId,
        date_from:   periodStartStr || null,
        date_to:     periodEndStr   || null,
        period_days: periodDays     || null,
        rows:        slimRows,
        updated_at:  now,
      }),
    });
    const requestId = response.headers?.get?.('X-Request-ID') || '';
    let payload = {};
    try { payload = await response.json(); }
    catch {
      const err = new Error(`Invalid server response (${response.status})`);
      err.status = response.status;
      err.method = 'POST';
      err.path = '/api/pos/reconciliations';
      err.requestId = requestId;
      throw err;
    }
    if (!response.ok || payload.ok === false) {
      const err = new Error(payload.error || 'Could not save reconciliation');
      err.status = response.status;
      err.method = 'POST';
      err.path = '/api/pos/reconciliations';
      err.requestId = payload.requestId || requestId;
      err.errorCode = payload.errorCode || '';
      throw err;
    }
    return true;
  } catch (e) {
    window.IGSDiagnostics.capture('reconciliation:save', e, { message: 'Reconciliation displayed, but could not be saved.' });
    return false;
  }
}

// ─── LOAD ──────────────────────────────────────────────────────────────────────

async function _reconciliationLoad(container, dateFrom = null, dateTo = null) {
  const state=container._reconciliationState||(container._reconciliationState={disposed:false,revision:0});
  const revision=++state.revision;
  const current=()=>!state.disposed&&state.revision===revision;
  try {
    if (!window.PosDB?.getReconciliationReport) {
      throw new Error('POS reconciliation adapter unavailable');
    }
    const report = await window.PosDB.getReconciliationReport({ dateFrom, dateTo });
    if (!current()) return;
    const {
      rows,
      unmatched,
      scaleItems,
      snapshots,
      hasSalesData,
      periodStartStr,
      periodEndStr,
      periodDays,
    } = report;

    if (!rows.length && !hasSalesData) {
      _renderNoData(container, 'No stock data yet.', '📊', 'Receive stock via batches or CSV import to begin reconciliation.');
      return;
    }

    _renderReconciliation(container, rows, unmatched, scaleItems,
      snapshots, hasSalesData, dateFrom, dateTo, periodStartStr, periodEndStr, periodDays);

  } catch (err) {
    if (!current()) return;
    window.IGSDiagnostics.capture('reconciliation:load', err, { toast: false });
    container.innerHTML = `
      <div style="padding:16px;color:var(--color-error);background:var(--color-error-highlight);border-radius:8px">
        ⛔ Error loading reconciliation: ${_esc(err.message)}
      </div>`;
  }
}

function _renderNoData(container, title, icon, msg) {
  container.innerHTML = `
    <div style="text-align:center;padding:60px 20px">
      <div style="font-size:48px;margin-bottom:12px">${icon}</div>
      <div style="font-size:17px;font-weight:700;margin-bottom:6px">${_esc(title)}</div>
      <div style="font-size:13px;color:var(--color-text-muted);margin-bottom:20px">${_esc(msg)}</div>
      ${!window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission('pos.manage') ? `<button onclick="document.querySelector('#rec-tab-plu')?.click()"
        style="padding:9px 22px;background:var(--color-primary);color:#fff;
               border:none;border-radius:7px;font-size:13px;font-weight:600;cursor:pointer">
        💳 Import PLU Movement
      </button>` : ''}
    </div>`;
}

function _renderReconciliation(container, rows, unmatched, scaleItems, snapshots, hasSalesData, dateFrom, dateTo, periodStartStr, periodEndStr, periodDays) {
  const fullyReconciled = rows.filter(r => r.hasReceives && r.hasSales);
  const receivedOnly    = rows.filter(r => r.hasReceives && !r.hasSales);
  const soldOnly        = rows.filter(r => !r.hasReceives && r.hasSales);

  const shrinkageItems  = fullyReconciled.filter(r => r.variance < 0);
  const totalShrinkage  = shrinkageItems.reduce((s, r) => s + Math.abs(r.variance), 0);
  const totalVariance   = fullyReconciled.filter(r => r.variance !== null);
  const perfectItems    = totalVariance.filter(r => r.variance === 0).length;

  const lastSnap = snapshots.sort((a,b) => new Date(b.importedAt) - new Date(a.importedAt))[0];
  const _snapLabel = lastSnap
    ? (lastSnap.reportDate
        ? `Report date: <strong>${_esc(fmtDate(lastSnap.reportDate))}</strong>`
        : `Uploaded: ${_esc(fmtDate(lastSnap.importedAt))}`)
    : '';
  const _periodLabel = periodDays
    ? `${Math.round(periodDays)}d period`
    : '';

  const root = container.querySelector('div');
  root.innerHTML = `
    <!-- Header row -->
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap">
      <h2 style="margin:0;font-size:20px">📊 Inventory Reconciliation</h2>
      <span style="font-size:12px;color:var(--color-text-muted)">${_snapLabel}</span>
      ${_periodLabel ? `<span style="font-size:11px;background:var(--color-primary-highlight);color:var(--color-primary);padding:2px 8px;border-radius:10px;font-weight:600">${_periodLabel}</span>` : ''}
      <div style="margin-left:auto">
        <button id="recon-save-snapshot"
          style="font-size:12px;color:#fff;background:var(--color-primary);border:none;border-radius:6px;padding:6px 12px;cursor:pointer;font-weight:600;margin-right:10px">
          Save Snapshot
        </button>
        ${!window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission('pos.manage') ? `<button onclick="document.querySelector('#rec-tab-plu')?.click()"
          style="font-size:12px;color:var(--color-primary);background:none;border:none;padding:0;cursor:pointer;font-weight:600">
          💳 Import new PLU data
        </button>` : ''}
      </div>
    </div>

    <!-- Date range filter -->
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;padding:10px 14px;
                background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;flex-wrap:wrap">
      <span style="font-size:12px;font-weight:600;white-space:nowrap">📅 Date Range:</span>
      <label style="font-size:12px;color:var(--color-text-muted)">From</label>
      <input type="date" id="recon-date-from" value="${_esc(dateFrom || '')}"
        style="padding:5px 8px;border:1px solid var(--color-border);border-radius:6px;font-size:12px;background:var(--color-bg);color:var(--color-text)" />
      <label style="font-size:12px;color:var(--color-text-muted)">To</label>
      <input type="date" id="recon-date-to" value="${_esc(dateTo || '')}"
        style="padding:5px 8px;border:1px solid var(--color-border);border-radius:6px;font-size:12px;background:var(--color-bg);color:var(--color-text)" />
      <button id="recon-apply-dates"
        style="padding:5px 14px;background:var(--color-primary);color:#fff;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer">
        Apply
      </button>
      ${(dateFrom || dateTo) ? `<button id="recon-clear-dates"
        style="padding:5px 10px;background:none;border:1px solid var(--color-border);border-radius:6px;font-size:12px;cursor:pointer;color:var(--color-text-muted)">
        Clear
      </button>` : ''}
      ${periodStartStr && periodEndStr ? `
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:auto">
          PLU period: ${_esc(fmtDate(periodStartStr))} → ${_esc(fmtDate(periodEndStr))}
          ${periodDays ? `(${Math.round(periodDays)} days)` : ''}
        </span>` : ''}
    </div>

    <!-- KPI cards -->
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:20px">
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:14px;text-align:center">
        <div style="font-size:24px;font-weight:700;color:var(--color-primary)">${fullyReconciled.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Fully Reconciled</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:14px;text-align:center">
        <div style="font-size:24px;font-weight:700;color:var(--color-error)">${shrinkageItems.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Items w/ Shrinkage</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:14px;text-align:center">
        <div style="font-size:24px;font-weight:700;color:var(--color-warning)">${totalShrinkage}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Total Units Missing</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:14px;text-align:center">
        <div style="font-size:24px;font-weight:700;color:var(--color-success)">${perfectItems}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Items Exact Match</div>
      </div>
      <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;padding:14px;text-align:center">
        <div style="font-size:24px;font-weight:700;color:var(--color-gold)">${unmatched.length}</div>
        <div style="font-size:11px;color:var(--color-text-muted)">Unmatched UPCs</div>
      </div>
    </div>

    <!-- Filter bar -->
    <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;align-items:center">
      <span style="font-size:12px;font-weight:600;color:var(--color-text-muted)">FILTER:</span>
      <button class="recon-filter-btn active" data-filter="all"
        style="padding:5px 12px;border:1px solid var(--color-primary);border-radius:20px;
               background:var(--color-primary);color:#fff;font-size:12px;cursor:pointer">All (${fullyReconciled.length})</button>
      <button class="recon-filter-btn" data-filter="shrinkage"
        style="padding:5px 12px;border:1px solid var(--color-border);border-radius:20px;
               background:var(--color-surface);color:var(--color-text);font-size:12px;cursor:pointer">⚠️ Shrinkage (${shrinkageItems.length})</button>
      <button class="recon-filter-btn" data-filter="ok"
        style="padding:5px 12px;border:1px solid var(--color-border);border-radius:20px;
               background:var(--color-surface);color:var(--color-text);font-size:12px;cursor:pointer">✔ OK</button>
      <button class="recon-filter-btn" data-filter="over"
        style="padding:5px 12px;border:1px solid var(--color-border);border-radius:20px;
               background:var(--color-surface);color:var(--color-text);font-size:12px;cursor:pointer">▲ Overstock</button>
      <input id="recon-search" placeholder="Search item…" style="margin-left:auto;padding:6px 10px;
        border:1px solid var(--color-border);border-radius:6px;font-size:12px;
        background:var(--color-surface);color:var(--color-text);width:180px">
    </div>

    <!-- Main reconciliation table -->
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:20px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border)">
        <span style="font-size:13px;font-weight:600">📦 Fully Reconciled Items</span>
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:8px">(received + sold data available)</span>
      </div>
      <div style="overflow-x:auto">
        <table id="recon-table" style="width:100%;font-size:12px;border-collapse:collapse">
          <thead>
            <tr style="background:var(--color-surface-offset)">
              <th style="padding:9px 12px;text-align:left;font-weight:600">Item</th>
              <th style="padding:9px 12px;text-align:left;font-weight:600;color:var(--color-text-muted)">Department</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Received</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Sold</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Expected</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Scanned</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Variance</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Last Rcvd</th>
              <th style="padding:9px 12px;text-align:right;font-weight:600">Vel/wk</th>
            </tr>
          </thead>
          <tbody id="recon-tbody"></tbody>
        </table>
      </div>
      <div id="recon-main-info"></div><div id="recon-main-pages" class="pagination"></div>
    </div>

    <!-- Receives only (no POS sales match) -->
    ${receivedOnly.length ? `
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:20px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border)">
        <span style="font-size:13px;font-weight:600">📥 Received — No POS Sales Match</span>
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:8px">${receivedOnly.length} items in IGS with no matching POS UPC</span>
      </div>
      <div style="overflow-x:auto;max-height:300px;overflow-y:auto">
        <table style="width:100%;font-size:12px;border-collapse:collapse">
          <thead><tr style="background:var(--color-surface-offset)">
            <th style="padding:8px 12px;text-align:left;font-weight:600">Item</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">Received</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">On Hand</th>
          </tr></thead>
          <tbody id="recon-received-tbody"></tbody>
        </table>
      </div>
      <div id="recon-received-info"></div><div id="recon-received-pages" class="pagination"></div>
    </div>` : ''}

    <!-- Unmatched UPCs from POS -->
    ${soldOnly.length ? `
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:20px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border)">
        <span style="font-size:13px;font-weight:600">📤 Sold — No Recorded Receipts</span>
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:8px">${soldOnly.length} items — review their stock history</span>
      </div>
      <div style="overflow-x:auto;max-height:300px;overflow-y:auto">
        <table style="width:100%;font-size:12px;border-collapse:collapse">
          <thead><tr style="background:var(--color-surface-offset)">
            <th style="padding:8px 12px;text-align:left;font-weight:600">Item</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">Sold</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">On Hand</th>
          </tr></thead>
          <tbody id="recon-sold-tbody"></tbody>
        </table>
      </div>
      <div id="recon-sold-info"></div><div id="recon-sold-pages" class="pagination"></div>
    </div>` : ''}

    ${unmatched.length ? `
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:20px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border)">
        <span style="font-size:13px;font-weight:600">🔄 Unmatched UPCs from POS</span>
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:8px">${unmatched.length} UPCs sold at POS but not in IGS — add them to reconcile</span>
      </div>
      <div style="overflow-x:auto;max-height:300px;overflow-y:auto">
        <table style="width:100%;font-size:12px;border-collapse:collapse">
          <thead><tr style="background:var(--color-surface-offset)">
            <th style="padding:8px 12px;text-align:left;font-weight:600">UPC</th>
            <th style="padding:8px 12px;text-align:left;font-weight:600">POS Description</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">Total Sold</th>
          </tr></thead>
          <tbody>${unmatched.map(r => `
            <tr style="border-top:1px solid var(--color-border)">
              <td style="padding:7px 12px;font-family:monospace;font-size:11px">${_esc(r.upc)}</td>
              <td style="padding:7px 12px">${_esc(r.description)}</td>
              <td style="padding:7px 12px;text-align:right">${r.qtySold.toLocaleString()}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>` : ''}

    <!-- Scale items -->
    ${scaleItems.length ? `
    <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden;margin-bottom:20px">
      <div style="padding:10px 14px;border-bottom:1px solid var(--color-border)">
        <span style="font-size:13px;font-weight:600">⚖️ Scale / Weight Items</span>
        <span style="font-size:11px;color:var(--color-text-muted);margin-left:8px">${scaleItems.length} items — excluded from unit stock deductions</span>
      </div>
      <div style="overflow-x:auto;max-height:250px;overflow-y:auto">
        <table style="width:100%;font-size:12px;border-collapse:collapse">
          <thead><tr style="background:var(--color-surface-offset)">
            <th style="padding:8px 12px;text-align:left;font-weight:600">UPC</th>
            <th style="padding:8px 12px;text-align:left;font-weight:600">Description</th>
            <th style="padding:8px 12px;text-align:right;font-weight:600">Qty Sold (units/lbs)</th>
          </tr></thead>
          <tbody>${scaleItems.map(r => `
            <tr style="border-top:1px solid var(--color-border)">
              <td style="padding:7px 12px;font-family:monospace;font-size:11px">${_esc(r.upc)}</td>
              <td style="padding:7px 12px">${_esc(r.description)}</td>
              <td style="padding:7px 12px;text-align:right">${r.qtySold.toLocaleString()}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>` : ''}
  `;

  _bindReconTable(root, 'received', receivedOnly, r => `
            <tr style="border-top:1px solid var(--color-border)">
              <td style="padding:7px 12px">${_esc(r.name)}</td>
              <td style="padding:7px 12px;text-align:right">${r.received}</td>
              <td style="padding:7px 12px;text-align:right">${r.scanned}</td>
            </tr>`);
  _bindReconTable(root, 'sold', soldOnly, r => `<tr style="border-top:1px solid var(--color-border)">
            <td style="padding:7px 12px">${_esc(r.name)}</td>
            <td style="padding:7px 12px;text-align:right">${r.sold}</td>
            <td style="padding:7px 12px;text-align:right">${r.scanned}</td>
          </tr>`);
  // Filter & search logic
  _bindReconFilters(root, fullyReconciled, container, {
    rows,
    periodStartStr,
    periodEndStr,
    periodDays,
  });
}

function _reconRows(rows) {
  if (!rows.length) {
    return `<tr><td colspan="9" style="padding:20px;text-align:center;color:var(--color-text-muted)">No reconciled items yet.</td></tr>`;
  }
  return rows.map(r => {
    const vColor = _varClass(r.variance);
    const vIcon  = _varIcon(r.variance);
    const vText  = r.variance === null ? '—' : (r.variance > 0 ? '+' : '') + r.variance;
    const lastRcvdFmt = r.lastRcvd
      ? fmtDateShort(r.lastRcvd).replace(/,\s*\d{4}$/, '')
      : '—';
    const velFmt = r.velocity !== null ? r.velocity.toFixed(1) : '—';
    // Colour velocity: high = green, medium = gold, low = muted
    const velColor = r.velocity === null ? 'var(--color-text-muted)'
      : r.velocity >= 10 ? 'var(--color-success)'
      : r.velocity >= 3  ? 'var(--color-gold)'
      : 'var(--color-text-muted)';
    return `
      <tr class="recon-row" data-variance="${r.variance ?? 'null'}" data-name="${_esc(r.name.toLowerCase())}"
        style="border-top:1px solid var(--color-border)">
        <td style="padding:8px 12px">
          <div style="font-weight:500">${_esc(r.name)}</div>
          <div style="font-size:10px;color:var(--color-text-muted);font-family:monospace">${_esc(r.barcode)}</div>
        </td>
        <td style="padding:8px 12px;color:var(--color-text-muted)">${_esc(_reconciliationDepartmentLabel(r))}</td>
        <td style="padding:8px 12px;text-align:right">${r.received.toLocaleString()}</td>
        <td style="padding:8px 12px;text-align:right">${r.sold.toLocaleString()}</td>
        <td style="padding:8px 12px;text-align:right;font-weight:600" title="${_esc(`Opening ${r.opening || 0} + received ${r.received} + adjustments ${r.adjustments || 0} − sold ${r.sold}`)}">${r.expected.toLocaleString()}</td>
        <td style="padding:8px 12px;text-align:right">${r.scanned.toLocaleString()}</td>
        <td style="padding:8px 12px;text-align:right;font-weight:700;color:${vColor}">
          ${vIcon} ${vText}
        </td>
        <td style="padding:8px 12px;text-align:right;font-size:11px;color:var(--color-text-muted)">${lastRcvdFmt}</td>
        <td style="padding:8px 12px;text-align:right;font-weight:600;color:${velColor}">${velFmt}</td>
      </tr>`;
  }).join('');
}

function _bindReconTable(root, id, rows, renderRow) {
  const tbody = root.querySelector(`#recon-${id}-tbody`);
  if (!tbody) return;
  const perPage = 50;
  function render(page) {
    tbody.innerHTML = rows.slice((page - 1) * perPage, page * perPage).map(renderRow).join('');
    buildPaginationBar(root.querySelector(`#recon-${id}-pages`), root.querySelector(`#recon-${id}-info`), rows, page, perPage, render);
  }
  render(1);
}

function _bindReconFilters(root, allRows, container, snapshot = {}) {
  const snapshotRows = snapshot.rows || allRows;
  const periodStartStr = snapshot.periodStartStr || null;
  const periodEndStr = snapshot.periodEndStr || null;
  const periodDays = snapshot.periodDays || null;
  const tbody  = root.querySelector('#recon-tbody');
  const search = root.querySelector('#recon-search');
  const btns   = root.querySelectorAll('.recon-filter-btn');
  let activeFilter = 'all';
  let searchVal    = '';
  let page = 1;
  const perPage = 50;

  function applyFilter() {
    let filtered = allRows;
    if (activeFilter === 'shrinkage') filtered = filtered.filter(r => r.variance !== null && r.variance < 0);
    if (activeFilter === 'ok')        filtered = filtered.filter(r => r.variance !== null && r.variance === 0);
    if (activeFilter === 'over')      filtered = filtered.filter(r => r.variance !== null && r.variance > 0);
    if (searchVal) filtered = filtered.filter(r => r.name.toLowerCase().includes(searchVal));
    const renderPage = () => {
      tbody.innerHTML = _reconRows(filtered.slice((page - 1) * perPage, page * perPage));
      buildPaginationBar(root.querySelector('#recon-main-pages'), root.querySelector('#recon-main-info'), filtered, page, perPage, next => { page = next; renderPage(); });
    };
    renderPage();
  }

  btns.forEach(btn => {
    btn.addEventListener('click', () => {
      btns.forEach(b => {
        b.style.background = 'var(--color-surface)';
        b.style.color = 'var(--color-text)';
        b.style.borderColor = 'var(--color-border)';
      });
      btn.style.background  = 'var(--color-primary)';
      btn.style.color       = '#fff';
      btn.style.borderColor = 'var(--color-primary)';
      activeFilter = btn.dataset.filter;
      page = 1;
      applyFilter();
    });
  });

  if (search) {
    search.addEventListener('input', () => {
      searchVal = search.value.trim().toLowerCase();
      page = 1;
      applyFilter();
    });
  }

  applyFilter();

  // Date range apply / clear
  const applyBtn = root.querySelector('#recon-apply-dates');
  const clearBtn = root.querySelector('#recon-clear-dates');
  const saveBtn = root.querySelector('#recon-save-snapshot');
  if (saveBtn && window.IGSAuth?.hasPermission && !window.IGSAuth.hasPermission('pos.manage')) saveBtn.style.display='none';
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      const oldText = saveBtn.textContent;
      saveBtn.textContent = 'Saving...';
      const saved = await _serverSaveReconciliation(snapshotRows, periodStartStr, periodEndStr, periodDays);
      saveBtn.textContent = saved ? 'Saved' : 'Save Failed';
      if (saved) window.showToast?.('Reconciliation snapshot saved.', 'success');
      setTimeout(() => {
        saveBtn.disabled = false;
        saveBtn.textContent = oldText;
      }, 1200);
    });
  }
  if (applyBtn) {
    applyBtn.addEventListener('click', async () => {
      const from = root.querySelector('#recon-date-from')?.value || null;
      const to   = root.querySelector('#recon-date-to')?.value   || null;
      container.innerHTML = `<div><div style="text-align:center;padding:40px;color:var(--color-text-muted)">Loading…</div></div>`;
      await _reconciliationLoad(container, from, to);
    });
  }
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      container.innerHTML = `<div><div style="text-align:center;padding:40px;color:var(--color-text-muted)">Loading…</div></div>`;
      await _reconciliationLoad(container, null, null);
    });
  }
}
