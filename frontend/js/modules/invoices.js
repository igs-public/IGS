/**
 * invoices.js — Invoices page (tabbed: History + Import)
 * Registered as window.IGS_PAGES.invoices
 *
 * Tab 1 – History : list of saved invoices, drill-down by invoice
 * Tab 2 – Import  : full invoice import flow (delegates to IGS_PAGES['import'])
 *
 * #import hash also lands here (router alias), opening the Import tab directly.
 */

'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.invoices = {
  init: async function (container, revealPage) {
    // Determine which tab to open: #import alias → open Import tab
    const startTab = (window.location.hash === '#import' || window.location.hash === '#imports') ? 'import' : 'history';

    // ── Shell ──────────────────────────────────────────────────────────────
    container.innerHTML = `
      <div style="max-width:1060px;margin:0 auto;padding:0 0 40px">
        <!-- Tab bar -->
        <div id="inv-tab-bar" style="display:flex;gap:0;border-bottom:2px solid var(--color-border);margin-bottom:0;padding:0 16px">
          <button id="inv-tab-history" data-tab="history"
            style="padding:12px 20px;font-size:14px;font-weight:600;border:none;background:none;cursor:pointer;
                   border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .18s;color:var(--color-text-muted)">
            🧾 Invoices
          </button>
          <button id="inv-tab-import" data-tab="import"
            style="padding:12px 20px;font-size:14px;font-weight:600;border:none;background:none;cursor:pointer;
                   border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .18s;color:var(--color-text-muted)">
            📥 Import
          </button>
          <button id="inv-tab-create" data-tab="create"
            style="padding:12px 20px;font-size:14px;font-weight:600;border:none;background:none;cursor:pointer;
                   border-bottom:3px solid transparent;margin-bottom:-2px;transition:all .18s;color:var(--color-text-muted)">
            ✏️ Create Invoice
          </button>
        </div>
        <!-- Tab panels -->
        <div id="inv-panel-history" style="padding:20px 16px"></div>
        <div id="inv-panel-import"  style="padding:20px 16px;display:none"></div>
        <div id="inv-panel-create" style="padding:20px 16px;display:none"></div>
      </div>`;

    if (window.IGSStock && !window.IGSAuth.hasPermission('invoices.import')) container.querySelector('#inv-tab-create').remove();
    const tabs   = container.querySelectorAll('[data-tab]');
    const panels = {
      history: container.querySelector('#inv-panel-history'),
      import:  container.querySelector('#inv-panel-import'),
      create:  container.querySelector('#inv-panel-create'),
    };

    let alive = true, currentTab = '', historyVersion = 0;
    let importInited = false, createInited = false, backfillChecked = false;
    const histPanel = panels.history;
    const cancelHistory = () => {
      historyVersion++;
      histPanel._invoiceDetailRequest = null;
      histPanel._invoiceSupplierRequest = null;
      histPanel._invoiceBackfillRequest = null;
      histPanel._invoiceCloseSupplier?.();
      histPanel._invoiceBackfillCancel?.();
    };
    container._pageCleanup = () => {
      alive = false;
      histPanel._invoiceDisposed = true;
      cancelHistory();
      panels.import._pageCleanup?.();
      panels.create?._pageCleanup?.();
    };
    const refreshHistory = async () => {
      const version = ++historyVersion;
      const current = () => alive && currentTab === 'history' && historyVersion === version;
      try {
        let invoices = await window.DB.getAllInvoices();
        if (!current()) return;
        if (!window.IGSStock && !invoices.length && !backfillChecked) {
          const count = await _invoicesBackfillFromStockLog(histPanel, container, revealPage);
          if (!current()) return;
          backfillChecked = true;
          if (count === null) return;
          if (count > 0) invoices = await window.DB.getAllInvoices();
          if (!current()) return;
        }
        invoices.sort((a, b) => {
          const time = invoice => new Date(invoice.invoiceDate || invoice.deliveryDate || invoice.importedAt || 0).getTime() || 0;
          return time(b) - time(a);
        });
        _invoicesRenderList(histPanel, invoices);
      } catch (err) {
        if (!current()) return;
        window.IGSDiagnostics.capture('invoices:history-load', err, { toast: false });
        histPanel.innerHTML = `<div style="padding:40px;text-align:center;color:var(--color-error,#ef4444)">⚠️ Could not load invoices: ${_invEsc(err.message || err)}</div>`;
      }
    };
    const switchTab = async tab => {
      if (!alive) return;
      if (currentTab !== tab) cancelHistory();
      currentTab = tab;
      tabs.forEach(t => {
        const active = t.dataset.tab === tab;
        t.style.color = active ? 'var(--color-primary)' : 'var(--color-text-muted)';
        t.style.borderBottomColor = active ? 'var(--color-primary)' : 'transparent';
      });
      panels.history.style.display = tab === 'history' ? '' : 'none';
      panels.import.style.display = tab === 'import' ? '' : 'none';
      if (panels.create) panels.create.style.display = tab === 'create' ? '' : 'none';
      if (tab !== 'import' && importInited) { panels.import._pageCleanup?.(); importInited = false; }
      if (tab !== 'create' && createInited) { panels.create?._pageCleanup?.(); createInited = false; }
      if (tab === 'create' && !createInited) {
        createInited = true;
        try { await window.IGSManualInvoice.init(panels.create, { onSaved: () => switchTab('history') }); }
        catch (err) { createInited = false; if (alive && currentTab === 'create') throw err; }
      }
      if (tab === 'import' && !importInited) {
        importInited = true;
        const importPage = window.IGS_PAGES['import'];
        if (importPage?.init) {
          try { await importPage.init(panels.import); }
          catch (err) {
            importInited = false;
            if (alive && currentTab === 'import') throw err;
          }
        } else {
          importInited = false;
          panels.import.innerHTML = '<div style="padding:40px;text-align:center;color:var(--color-text-muted)">Import module not loaded.</div>';
        }
      }
      if (tab === 'history') {
        await refreshHistory();
      }
    };
    tabs.forEach(t => t.addEventListener('click', () => {
      switchTab(t.dataset.tab).catch(err => window.IGSDiagnostics.capture('invoices:tab', err));
    }));
    await switchTab(startTab);
  }
};

// ---------------------------------------------------------------------------
// Backfill invoices from stockLog (one-time, runs when SQLite invoices are empty)
// Returns: number of invoices saved, or null if aborted/errored before saving
// ---------------------------------------------------------------------------
async function _invoicesBackfillFromStockLog(container, pageContainer, revealPage) {
  const request = Symbol('invoice-backfill');
  container._invoiceBackfillRequest = request;
  const current = () => container._invoiceBackfillRequest === request && !container._invoiceDisposed;
  // Show loading state
  container.innerHTML = `
    <div style="padding:60px 20px;text-align:center;color:var(--color-text-muted)">
      <div style="font-size:32px;margin-bottom:12px">⏳</div>
      <p style="margin:0;font-size:15px">Scanning activity log for past invoices…</p>
    </div>`;

  let allLogs = [];
  try {
    const [active, archived] = await Promise.all([
      window.LogsDB.getAllStockLog(),
      window.LogsDB.getAllStockLogArchive(),
    ]);
    allLogs = [...active, ...archived];
  } catch (e) {
    if (!current()) return null;
    window.IGSDiagnostics.capture('invoices:backfill-read', e, { toast: false });
    container.innerHTML = `
      <div style="padding:40px;text-align:center;color:var(--color-error,#ef4444)">
        ⚠️ Could not scan activity logs for invoice backfill: ${_invEsc(e.message || e)}
      </div>`;
    return null;
  }
  if (!current()) return null;

  // Only batch_in entries with a ref (invoiceNo)
  const batchInLogs = allLogs.filter(l =>
    (l.logType === 'batch_in' || l.logType === 'batchin') && l.ref
  );

  if (batchInLogs.length === 0) return 0; // no importable data

  // Group by ref (invoiceNo)
  const byRef = Object.create(null);
  batchInLogs.forEach(l => {
    if (!byRef[l.ref]) byRef[l.ref] = [];
    byRef[l.ref].push(l);
  });

  const refs = Object.keys(byRef);
  const count = refs.length;

  // Show confirmation prompt
  await new Promise(resolve => {
    container.innerHTML = `
      <div style="max-width:520px;margin:60px auto;padding:32px 24px;
                  background:var(--color-surface);border:1px solid var(--color-border);
                  border-radius:12px;text-align:center">
        <div style="font-size:40px;margin-bottom:12px">📥</div>
        <h3 style="margin:0 0 8px;font-size:17px">Restore Past Invoices?</h3>
        <p style="margin:0 0 20px;font-size:13px;color:var(--color-text-muted)">
          Found <strong>${count} invoice${count !== 1 ? 's' : ''}</strong> in the activity log
          that were imported before invoice saving was added.<br><br>
          Restore them now to populate the Invoices page.
        </p>
        <div style="display:flex;gap:10px;justify-content:center">
          <button id="inv-backfill-yes" class="btn btn-primary">Restore ${count} Invoice${count !== 1 ? 's' : ''}</button>
          <button id="inv-backfill-skip" class="btn btn-outline">Skip</button>
        </div>
      </div>`;
    const choose = confirmed => {
      container._invoiceBackfillCancel = null;
      resolve(confirmed);
    };
    container.querySelector('#inv-backfill-yes').onclick = () => choose(true);
    container.querySelector('#inv-backfill-skip').onclick  = () => choose(false);
    container._invoiceBackfillCancel = () => choose(false);
    // Data is loaded; this screen now needs the user's choice rather than more loading.
    revealPage?.();
  }).then(async (confirmed) => {
    if (!confirmed) { byRef._skip = true; return; }

    container.innerHTML = `
      <div style="padding:60px 20px;text-align:center;color:var(--color-text-muted)">
        <div style="font-size:32px;margin-bottom:12px">⏳</div>
        <p style="margin:0;font-size:15px">Restoring invoices…</p>
      </div>`;

    let saved = 0;
    const failed = [];
    for (const ref of refs) {
      if (!current()) break;
      const logs = byRef[ref];
      // Use earliest loggedAt as importedAt, derive supplier from first log
      const sortedLogs = logs.slice().sort((a, b) => (a.loggedAt || '').localeCompare(b.loggedAt || ''));
      const firstLog   = sortedLogs[0];
      const importedAt = firstLog.loggedAt || new Date().toISOString();
      const supplier   = firstLog.supplier || '';

      // Derive deliveryDate: parse from notes CSV if possible, else use importedAt date portion
      // stockLog entries don't carry deliveryDate directly — best we can do is importedAt date
      const deliveryDate = importedAt.slice(0, 10);

      const zeroLogs  = logs.filter(l => l.qty === 0);
      const activeLogs = logs.filter(l => l.qty > 0);
      const totalCost = logs.reduce((s, l) => s + ((l.cost || 0) * (l.qty || 0)), 0);

      // Build lightweight row objects from log entries
      const rows = logs.map(l => ({
        name:        (l.note || '').replace(/^(CSV import|Not shipped qty 0)\s*/i, '').replace(/^[—\-]\s*/, '').trim(),
        qty:         l.qty || 0,
        costPerCase: l.cost || 0,
        costPrice:   l.cost || 0,
        invoiceNo:   l.ref  || ref,
        itemId:      l.itemId || null,
        batchId:     l.batchId || null,
        _status:     l.qty === 0 ? 'zero_qty' : 'new',
        _department: '',
      }));

      try {
        await window.DB.saveInvoice({
          invoiceNo:    ref,
          deliveryDate: deliveryDate,
          supplierName: supplier,
          supplierId:   null,
          importedAt:   importedAt,
          source:       'csvimport',
          rowCount:     activeLogs.length,
          zeroQtyCount: zeroLogs.length,
          totalCost:    parseFloat(totalCost.toFixed(2)),
          rows,
          _backfilled:  true,
        });
        saved++;
      } catch (err) {
        failed.push({ ref, error: err.message || String(err) });
        window.IGSDiagnostics.capture('invoices:backfill-save', err, { toast: false, extra: { invoiceNo: ref } });
      }
    }
    byRef._savedCount = saved;
    byRef._failedCount = failed.length;
    if (failed.length) {
      container.innerHTML = `
        <div style="padding:40px;text-align:center;color:var(--color-error,#ef4444)">
          ⚠️ Restored ${saved} invoice${saved === 1 ? '' : 's'}, but ${failed.length} failed. Check Settings &gt; Data &gt; System &amp; Error Logs.
        </div>`;
    }
  });

  if (byRef._skip)  return 0;
  if (byRef._failedCount) return null;
  return byRef._savedCount || 0;
}

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------
function _invoicesRenderList(container, invoices) {
  // Invalidate any in-flight detail request before replacing the view.
  container._invoiceDetailRequest = null;
  container._invoiceSupplierRequest = null;
  container._invoiceCloseSupplier?.();
  const fmt = _invoicesFmtDate;
  const money = (n) => {
    const v = parseFloat(n);
    return isNaN(v) ? '—' : '$' + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  container.innerHTML = `
    <div style="max-width:960px;margin:0 auto;padding:20px 16px">

      <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px;flex-wrap:wrap">
        <h2 style="margin:0;font-size:20px">🧳 Invoices</h2>
        <span style="font-size:12px;color:var(--color-text-muted)">${invoices.length} saved invoice${invoices.length !== 1 ? 's' : ''}</span>
        <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input id="inv-search" placeholder="🔍 Search supplier or invoice #"
            style="padding:7px 10px;border:1px solid var(--color-border);border-radius:6px;
                   background:var(--color-surface-2);color:var(--color-text);font-size:13px;min-width:220px" />
        </div>
      </div>

      ${invoices.length === 0 ? `
        <div style="text-align:center;padding:60px 20px;color:var(--color-text-muted)">
          <div style="font-size:48px;margin-bottom:12px">📥</div>
          <p style="margin:0;font-size:15px">No invoices imported yet.</p>
          <p style="margin:8px 0 0;font-size:13px"><button onclick="document.querySelector('[data-tab=import]')?.click()" style="background:none;border:none;padding:0;color:var(--color-primary);cursor:pointer;font-size:13px">Switch to Import tab</button> to upload your first invoice.</p>
        </div>
      ` : `
        <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden">
          <table id="inv-table" style="width:100%;border-collapse:collapse;font-size:13px">
            <thead>
              <tr style="background:var(--color-surface-2);text-align:left">
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border)">Invoice #</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border)">Invoice Date</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border)">Imported</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border)">Supplier</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:right">Items</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:right">⛔ Not Shipped</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:right">Total Cost</th>
                <th style="padding:10px 12px;font-weight:600;border-bottom:1px solid var(--color-border)"></th>
              </tr>
            </thead>
            <tbody id="inv-tbody">
              ${invoices.map((inv, idx) => `
                <tr class="inv-row" data-idx="${idx}"
                  style="cursor:pointer;border-bottom:1px solid var(--color-border);transition:background 0.1s"
                  onmouseover="this.style.background='var(--color-surface-2)'"
                  onmouseout="this.style.background=''">
                  <td style="padding:10px 12px;font-weight:600">${_invEsc(inv.invoiceNo || '—')}</td>
                  <td style="padding:10px 12px">${_invEsc(fmt(inv.invoiceDate || inv.deliveryDate))}</td>
                  <td style="padding:10px 12px;color:var(--color-text-muted);font-size:12px">${_invEsc(fmt(inv.importedAt))}</td>
                  <td style="padding:10px 12px">${_invEsc(inv.supplierName || '—')}</td>
                  <td style="padding:10px 12px;text-align:right">${_invEsc(inv.rowCount ?? '—')}</td>
                  <td style="padding:10px 12px;text-align:right;color:${(inv.zeroQtyCount || 0) > 0 ? 'var(--color-warning,#d97706)' : 'var(--color-text-muted)'}">
                    ${(inv.zeroQtyCount || 0) > 0 ? '⛔ ' + inv.zeroQtyCount : '—'}
                  </td>
                  <td style="padding:10px 12px;text-align:right;font-weight:600">${money(inv.totalCost)}</td>
                  <td style="padding:10px 12px;text-align:right">
                    <button class="btn btn-sm btn-outline inv-view-btn" data-idx="${idx}" style="font-size:11px">View →</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;

  // Store invoices on container for drill-down
  container._invData = invoices;

  // Row click / View button
  container.querySelectorAll('.inv-row, .inv-view-btn').forEach(el => {
    el.addEventListener('click', (e) => {
      const idx = parseInt(el.dataset.idx, 10);
      if (!isNaN(idx)) {
        e.stopPropagation();
        _invoicesRenderDetail(container, invoices[idx], invoices);
      }
    });
  });

  // Search filter
  const search = container.querySelector('#inv-search');
  if (search) {
    search.addEventListener('input', () => {
      const q = search.value.toLowerCase();
      container.querySelectorAll('.inv-row').forEach((row, i) => {
        const inv = invoices[i];
        const match = !q ||
          (inv.invoiceNo   || '').toLowerCase().includes(q) ||
          (inv.supplierName || '').toLowerCase().includes(q);
        row.style.display = match ? '' : 'none';
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Drill-down / detail view
// ---------------------------------------------------------------------------
async function _invoicesRenderDetail(container, inv, allInvoices) {
  container._invoiceCloseSupplier?.();
  container._invoiceSupplierRequest = null;
  const request = Symbol('invoice-detail');
  container._invoiceDetailRequest = request;
  container.innerHTML = `
    <div style="max-width:960px;margin:0 auto;padding:60px 16px;text-align:center;color:var(--color-text-muted)">
      <div style="font-size:30px;margin-bottom:10px">⏳</div>
      <p style="margin:0">Loading invoice items…</p>
    </div>`;

  let savedRows = inv.rows || [];
  if (inv.id && typeof window.DB.getInvoiceLines === 'function') {
    try {
      savedRows = await window.DB.getInvoiceLines(inv.id);
    } catch (err) {
      window.IGSDiagnostics.capture('invoices:detail-lines-load', err, { toast: false, extra: { invoiceId: inv.id } });
      if (!Array.isArray(inv.rows)) {
        if (container._invoiceDetailRequest !== request) return;
        container.innerHTML = `
          <div style="max-width:960px;margin:0 auto;padding:40px 16px;text-align:center">
            <p style="margin:0 0 14px;color:var(--color-error,#ef4444)">⚠️ Could not load this invoice's items: ${_invEsc(err.message || err)}</p>
            <button id="inv-back-btn" class="btn btn-sm btn-outline">← All Invoices</button>
          </div>`;
        container.querySelector('#inv-back-btn')?.addEventListener('click', () => _invoicesRenderList(container, allInvoices));
        return;
      }
    }
  }
  if (container._invoiceDetailRequest !== request) return;

  const rows = _invoicesDetailRows(savedRows);
  const fmt = _invoicesFmtDate;
  const money = (n) => {
    const v = parseFloat(n);
    return isNaN(v) ? '—' : '$' + v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  // Split rows: zero-qty (not shipped) go to top section, rest grouped by dept
  const zeroRows  = rows.filter(r => r._status === 'zero_qty' || r.qty === 0);
  const activeRows = rows.filter(r => r._status !== 'zero_qty' && r.qty !== 0);

  const deptMap = Object.create(null);
  activeRows.forEach(r => {
    const dept = r._department || 'Uncategorized';
    if (!deptMap[dept]) deptMap[dept] = [];
    deptMap[dept].push(r);
  });
  const depts = Object.keys(deptMap).sort();

  const statusBadge = (r) => {
    if (r.reviewReason) return 'Review · ' + _invEsc(r.reviewReason);
    if (r._status === 'zero_qty' || r.qty === 0) {
      return `<span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:4px;
               padding:1px 6px;font-size:10px;font-weight:600;white-space:nowrap">⛔ Not shipped</span>`;
    }
    if (r._status === 'new')    return `<span style="background:#dcfce7;color:#166534;border:1px solid #86efac;border-radius:4px;padding:1px 6px;font-size:10px;font-weight:600">✅ New</span>`;
    if (r._status === 'update') return `<span style="background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;border-radius:4px;padding:1px 6px;font-size:10px;font-weight:600">🔄 Updated</span>`;
    if (r._status === 'skip')   return `<span style="background:#f3f4f6;color:#6b7280;border:1px solid #d1d5db;border-radius:4px;padding:1px 6px;font-size:10px;font-weight:600">⚠️ Skipped</span>`;
    return '';
  };

  container.innerHTML = `
    <div style="max-width:960px;margin:0 auto;padding:20px 16px">

      <!-- Back button + header -->
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px;flex-wrap:wrap">
        <button id="inv-back-btn" class="btn btn-sm btn-outline">← All Invoices</button>
        <div>
          <h2 style="margin:0;font-size:18px">🧳 Invoice ${_invEsc(inv.invoiceNo || '(no number)')}</h2>
          <span style="font-size:12px;color:var(--color-text-muted)">
            Invoice Date: ${_invEsc(fmt(inv.invoiceDate || inv.deliveryDate))} &nbsp;&bull;&nbsp;
            Supplier: <strong id="inv-detail-supplier-name">${_invEsc(inv.supplierName || '—')}</strong> &nbsp;&bull;&nbsp;
            Imported: ${_invEsc(fmt(inv.importedAt))}
          </span>
        </div>
        <div style="margin-left:auto;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          ${!window.IGSStock && (!window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission('invoices.import')) ? '<button id="inv-change-supplier-btn" class="btn btn-sm btn-outline">🚚 Change Supplier</button>' : ''}
          <div style="text-align:right">
            <div style="font-size:11px;color:var(--color-text-muted)">TOTAL COST</div>
            <div style="font-size:18px;font-weight:800">${money(inv.totalCost)}</div>
          </div>
          <div style="text-align:right">
            <div style="font-size:11px;color:var(--color-text-muted)">ITEMS</div>
            <div style="font-size:18px;font-weight:800">${_invEsc(inv.rowCount ?? rows.filter(r => r._status !== 'skip').length)}</div>
          </div>
          ${(inv.zeroQtyCount || 0) > 0 ? `
          <div style="text-align:right">
            <div style="font-size:11px;color:var(--color-text-muted)">⛔ NOT SHIPPED</div>
            <div style="font-size:18px;font-weight:800;color:var(--color-warning,#d97706)">${inv.zeroQtyCount}</div>
          </div>` : ''}
        </div>
      </div>

      <!-- Not Shipped section (pinned to top) -->
      ${zeroRows.length > 0 ? `
        <div style="margin-bottom:28px">
          <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
            <h3 style="margin:0;font-size:14px;font-weight:700;text-transform:uppercase;
                        letter-spacing:.04em;color:var(--color-warning,#d97706)">⛔ Not Shipped</h3>
            <span style="font-size:12px;color:var(--color-text-muted)">${zeroRows.length} item${zeroRows.length !== 1 ? 's' : ''} — not included in this delivery</span>
          </div>
          <div style="background:var(--color-surface);border:1px solid rgba(245,158,11,0.35);border-radius:10px;overflow:hidden">
            <table style="width:100%;border-collapse:collapse;font-size:12px">
              <thead>
                <tr style="background:rgba(245,158,11,0.07);text-align:left">
                  <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid rgba(245,158,11,0.2)">Description</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid rgba(245,158,11,0.2)">SKU / UPC</th>
                  <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid rgba(245,158,11,0.2)">Department</th>
                  <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid rgba(245,158,11,0.2);text-align:right">Cost/Case</th>
                </tr>
              </thead>
              <tbody>
                ${zeroRows.map(r => `
                  <tr style="border-bottom:1px solid rgba(245,158,11,0.12)">
                    <td style="padding:8px 10px;font-weight:500;color:var(--color-text-muted)">${_invEsc(r.name || '')}</td>
                    <td style="padding:8px 10px;color:var(--color-text-muted);font-family:monospace;font-size:11px">${_invEsc(r.productCode || '')}</td>
                    <td style="padding:8px 10px;color:var(--color-text-muted);font-size:11px">${_invEsc(r._department || '—')}</td>
                    <td style="padding:8px 10px;text-align:right;color:var(--color-text-muted)">${money(r.costPerCase)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}

      <!-- Departments -->
      ${depts.map(dept => {
        const deptRows = deptMap[dept];
        const deptTotal = deptRows.reduce((s, r) => s + (r.extendedCost ?? ((r.costPerCase || 0) * (r.qty || 0))), 0);
        return `
          <div style="margin-bottom:24px">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
              <h3 style="margin:0;font-size:14px;font-weight:700;text-transform:uppercase;
                          letter-spacing:.04em;color:var(--color-text-muted)">${_invEsc(dept)}</h3>
              <span style="font-size:12px;color:var(--color-text-muted)">${deptRows.length} item${deptRows.length !== 1 ? 's' : ''}</span>
              <span style="margin-left:auto;font-size:13px;font-weight:600">${money(deptTotal)}</span>
            </div>
            <div style="background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;overflow:hidden">
              <table style="width:100%;border-collapse:collapse;font-size:12px">
                <thead>
                  <tr style="background:var(--color-surface-2);text-align:left">
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border)">Description</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border)">SKU / UPC</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:center">Pack</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:center">Cases</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:right">Cost/Case</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border);text-align:right">Line Total</th>
                    <th style="padding:8px 10px;font-weight:600;border-bottom:1px solid var(--color-border)">Status</th>
                  </tr>
                </thead>
                <tbody>
                  ${deptRows.map(r => {
                    const isZero = false; // zero-qty rows are in the Not Shipped section above
                    const rowBg  = '';
                    const lineTotal = r.extendedCost ?? ((r.costPerCase || 0) * (r.qty || 0));
                    return `
                      <tr style="border-bottom:1px solid var(--color-border);${rowBg}">
                        <td style="padding:8px 10px;font-weight:500">${_invEsc(r.name || '')}</td>
                        <td style="padding:8px 10px;color:var(--color-text-muted);font-family:monospace">${_invEsc(r.productCode || '')}</td>
                        <td style="padding:8px 10px;text-align:center">${_invEsc(r.pack || '—')}</td>
                        <td style="padding:8px 10px;text-align:center;font-weight:${isZero ? '400' : '600'};color:${isZero ? 'var(--color-warning,#d97706)' : ''}">${_invEsc(r.qty ?? '—')}</td>
                        <td style="padding:8px 10px;text-align:right">${money(r.costPerCase)}</td>
                        <td style="padding:8px 10px;text-align:right;font-weight:600">${isZero ? '—' : money(lineTotal)}</td>
                        <td style="padding:8px 10px">${statusBadge(r)}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      }).join('')}

    </div>
  `;

  container.querySelector('#inv-back-btn')?.addEventListener('click', () => {
    _invoicesRenderList(container, allInvoices);
  });
  container.querySelector('#inv-change-supplier-btn')?.addEventListener('click', () => {
    _invoicesOpenSupplierEditor(container, inv, allInvoices);
  });
}

function _invoicesDetailRows(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => {
    const qty = Number(row.qtyReceived ?? row.qtyOrdered ?? row.qty ?? 0);
    const rawCost = Number(row.unitCost ?? row.costPerCase ?? 0);
    const costPerCase = qty < 0 ? Math.abs(rawCost) : rawCost;
    const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
    return {
      ...row,
      qty: Number.isFinite(qty) ? qty : 0,
      costPerCase: Number.isFinite(costPerCase) ? costPerCase : 0,
      productCode: row.sku || row.upc || '',
      ...(meta.pack != null ? { pack: meta.pack } : {}),
      ...(meta.status ? { _status: meta.status } : {}),
      _department: row._department || row.department || meta.department || 'Invoice items',
    };
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const _invEsc = escHtml;

function _invoicesFmtDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return '—';

  const mdY = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (mdY) {
    const mm = mdY[1].padStart(2, '0');
    const dd = mdY[2].padStart(2, '0');
    const yyyy = mdY[3].length === 2 ? `20${mdY[3]}` : mdY[3];
    return `${mm}/${dd}/${yyyy}`;
  }

  const yMd = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (yMd) return `${yMd[2].padStart(2, '0')}/${yMd[3].padStart(2, '0')}/${yMd[1]}`;

  const d = new Date(raw);
  return isNaN(d) ? raw : d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
}

async function _invoicesOpenSupplierEditor(container, inv, allInvoices) {
  container._invoiceCloseSupplier?.();
  const request = Symbol('invoice-supplier');
  container._invoiceSupplierRequest = request;
  const existing = container.querySelector('#inv-supplier-modal');
  if (existing) existing.remove();

  let suppliers = [];
  try {
    suppliers = await window.DB.getAllSuppliers();
  } catch (err) {
    window.IGSDiagnostics.capture('invoices:suppliers-load', err, { toast: false, extra: { invoiceId: inv.id } });
    window.showToast?.('Could not load suppliers.', 'error');
    return;
  }
  if (container._invoiceSupplierRequest !== request || container._invoiceDisposed) return;

  suppliers.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const currentId = inv.supplierId != null ? String(inv.supplierId) : '';

  const modal = document.createElement('div');
  modal.id = 'inv-supplier-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.62);display:flex;align-items:center;justify-content:center;padding:20px';
  modal.innerHTML = `
    <div style="width:min(420px,100%);background:var(--color-surface);border:1px solid var(--color-border);border-radius:10px;box-shadow:0 20px 60px rgba(0,0,0,.28);padding:18px">
      <div style="display:flex;align-items:flex-start;gap:12px;margin-bottom:14px">
        <div>
          <h3 style="margin:0;font-size:17px">Change Invoice Supplier</h3>
          <p style="margin:5px 0 0;color:var(--color-text-muted);font-size:12px">Invoice ${_invEsc(inv.invoiceNo || inv.id || '')}</p>
        </div>
        <button id="inv-supplier-close" class="btn btn-sm btn-outline" style="margin-left:auto">✕</button>
      </div>
      <label for="inv-supplier-select" style="display:block;margin-bottom:6px;font-size:12px;font-weight:700;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.04em">Supplier</label>
      <select id="inv-supplier-select" style="width:100%;padding:9px 10px;border:1px solid var(--color-border);border-radius:7px;background:var(--color-surface-2);color:var(--color-text);font-size:14px">
        <option value="">— No supplier assigned —</option>
        ${suppliers.map(s => `<option value="${_invEsc(String(s.id))}" ${String(s.id) === currentId ? 'selected' : ''}>${_invEsc(s.name || 'Unnamed supplier')}</option>`).join('')}
      </select>
      ${suppliers.length === 0 ? `<p style="margin:10px 0 0;color:var(--color-warning,#d97706);font-size:12px">No suppliers are saved yet. Add suppliers in Settings first.</p>` : ''}
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:18px">
        <button id="inv-supplier-cancel" class="btn btn-outline">Cancel</button>
        <button id="inv-supplier-save" class="btn btn-primary">Save Supplier</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const close = () => {
    modal.remove();
    document.removeEventListener('keydown', onKeyDown);
    if (container._invoiceSupplierRequest === request) container._invoiceSupplierRequest = null;
    if (container._invoiceCloseSupplier === close) container._invoiceCloseSupplier = null;
  };
  const onKeyDown = event => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onKeyDown);
  container._invoiceCloseSupplier = close;
  modal.querySelector('#inv-supplier-close')?.addEventListener('click', close);
  modal.querySelector('#inv-supplier-cancel')?.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  modal.querySelector('#inv-supplier-save')?.addEventListener('click', async (event) => {
    const select = modal.querySelector('#inv-supplier-select');
    const supplierId = select?.value || null;
    const supplier = supplierId ? suppliers.find(s => String(s.id) === String(supplierId)) : null;
    const supplierName = supplier?.name || '';

    await window.IGSDiagnostics.action('invoices:supplier-save', event.currentTarget, async () => {
      const updated = await window.DB.updateInvoice({
        id: inv.id,
        supplierId,
        supplierName,
      });
      if (container._invoiceSupplierRequest !== request || container._invoiceDisposed) return;
      const idx = allInvoices.findIndex(row => row.id === updated.id);
      const nextInvoices = idx >= 0
        ? allInvoices.map(row => row.id === updated.id ? updated : row)
        : allInvoices;
      close();
      window.showToast?.('Invoice supplier updated.', 'success');
      _invoicesRenderDetail(container, updated, nextInvoices);
    }, { message: 'Could not update invoice supplier.', extra: { invoiceId: inv.id, supplierId } });
  });
}
