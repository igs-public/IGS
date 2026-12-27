/** Dashboard — display-only summary cards. */
'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
const DASHBOARD_CARDS = [
  ['total', '📦', '', 'Total Items', null],
  ['out-of-stock', '📭', 'card-value--danger', 'Out of Stock', 'No units on hand'],
  ['lowstock', '⚠️', 'card-value--warning', 'Low Stock', 'At or below threshold'],
  ['negative-stock', '➖', 'card-value--danger', 'Negative Stock', 'Needs investigation'],
  ['expiring', '🕐', 'card-value--danger', 'Expiry Alerts', 'Active dated batches'],
  ['consumed-week', '✅', '', 'Used Last 7 Days', 'Units · POS + manual consumption'],
  ['received-week', '📥', '', 'Received Last 7 Days', 'Units received into this site'],
  ['discarded-week', '🗑️', 'card-value--danger', 'Discarded Last 7 Days', 'Units removed as waste'],
  ['top-consumed', '📈', '', 'Top Used Item', 'Last 7 days'],
  ['pos-import', '🧾', '', 'Last POS Import', 'Import freshness'],
];
window.IGS_PAGES.dashboard = {
  async init(container) {
    const lifecycle = { active: true, siteId: window.IGSSite?.getActiveId?.() || 'local-main-site' };
    container._pageCleanup = () => { lifecycle.active = false; };
    _dashRenderShell(container);
    const isCurrent = () => lifecycle.active && lifecycle.siteId === (window.IGSSite?.getActiveId?.() || 'local-main-site');
    try {
      const configuredDays = Number(await getSetting('expiryWarningDays'));
      if (!isCurrent()) return;
      const expiryWarningDays = Number.isInteger(configuredDays) && configuredDays >= 1 && configuredDays <= 365 ? configuredDays : 7;
      const summary = await window.DB.getDashboardSummary({ expiryWarningDays });
      if (!isCurrent()) return;
      _dashRenderCards(container, summary);
    } catch (err) {
      if (!isCurrent()) return;
      window.IGSDiagnostics.capture('dashboard:load', err, { message: 'Failed to load dashboard data.', toast: false });
      throw err;
    }
  }
};

function _dashRenderShell(container) {
  container.innerHTML = `
    <h2 class="page-title">Dashboard</h2>
    <div class="cards-grid" aria-label="Dashboard summary">
      ${DASHBOARD_CARDS.map(([id, icon, tone, label, detail]) => `<div class="card"><div class="card-icon" aria-hidden="true">${icon}</div><div class="card-value ${tone}" id="stat-${id}"${id === 'top-consumed' || id === 'pos-import' ? ' style="font-size:16px;font-weight:700"' : ''}>…</div><div class="card-label">${label}</div>${detail == null ? '' : `<div class="card-sublabel" id="stat-${id}-detail">${detail}</div>`}</div>`).join('')}
    </div>`;
}

function _dashRenderCards(container, summary) {
  const text = (id, value) => { const node = container.querySelector('#' + id); if (node) node.textContent = value; };
  const number = value => Number.isFinite(value) ? value.toLocaleString() : 'Unavailable';
  text('stat-total', number(summary.totalItems));
  text('stat-out-of-stock', number(summary.outOfStockCount));
  text('stat-lowstock', number(summary.lowStockCount));
  text('stat-negative-stock', number(summary.negativeStockCount));
  text('stat-expiring', number(summary.expiry?.total));
  const days = summary.expiry?.days;
  text('stat-expiring-detail', Number.isFinite(days)
    ? summary.expiry.total === 0 ? `None expired or due within ${days} days` : `Expired or due within ${days} days`
    : 'Expiry data unavailable');
  const volume = row => number(row?.weekUnits) + (row?.weight ? ' + ' + (row.weight / 1000).toLocaleString() + ' lb' : '');
  text('stat-consumed-week', volume(summary.consumption));
  if (window.IGSStock) {
    text('stat-consumed-week-detail', 'Posted POS sales');
    text('stat-lowstock-detail', 'Positive stock at or below target');
  }
  text('stat-received-week', volume(summary.received));
  text('stat-discarded-week', volume(summary.discarded));
  const top = summary.consumption?.topItem;
  text('stat-top-consumed', top?.itemName || (summary.consumption?.weekUnits === 0 ? 'No usage recorded' : 'Unavailable'));
  text('stat-top-detail', top ? `${number(top.totalQty)} units · last 7 days` : 'Last 7 days');
  const importedAt = summary.posImport?.lastImportedAt;
  const imported = importedAt && !Number.isNaN(new Date(importedAt).getTime()) ? new Date(importedAt) : null;
  text('stat-pos-import', imported ? imported.toLocaleDateString() : (importedAt === null ? 'No import recorded' : 'Unavailable'));
  text('stat-pos-import-detail', imported ? `Imported ${imported.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Import freshness');
}
