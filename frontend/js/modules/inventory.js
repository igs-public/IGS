/**
 * inventory.js — Inventory page module (SPA)
 * Pagination + items-per-page + sort dropdown added.
 */
'use strict';
window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.inventory = {
  init: async function (container) {
    const esc = escHtml;
    await window.IGSAuth?.ready;
    const can = permission => window.IGSAuth?.hasPermission?.(permission) !== false;
    const canCreateItems = can('items.create');
    const canEditItems = can('items.edit');
    const canDeleteItems = can('items.delete');
    const canReceiveStock = can('stock.receive');
    const canCountStock = can('stock.count');
    const canImportInvoices = can('invoices.import');
    const canScan = can('phone.use');
    const canViewSales = can('reports.view');
    const permissionErrorMessage = err => {
      if (err?.status === 401 || err?.status === 403 || /missing permission/i.test(err?.message || '')) {
        return err.message || 'You do not have permission for this action.';
      }
      return '';
    };
    const captureInventoryError = (action, err, options = {}) => {
      if (err?.status === 409) {
        showToast(err.message || 'Stock changed. Refresh before trying again.', 'warning');
        return;
      }
      const permissionMessage = permissionErrorMessage(err);
      if (permissionMessage) {
        showToast(permissionMessage, 'warning');
        return;
      }
      window.IGSDiagnostics.capture(action, err, options);
    };
    const canManageSettings = can('settings.manage');
    container.innerHTML = renderInventoryView(canViewSales, canManageSettings);

    // ── State ──────────────────────────────────────────────────────────────────
    let allItems = [], filteredItems = [], sortedItems = [], departments = [];
    let showingLowStock = false;
    let sortField = 'name', sortDir = 'asc';

    const departmentLabel = item => {
      const department = item.departmentName || item.department_name || item.category || '';
      const departmentCode = item.departmentCode || item.department_code || '';
      const subdepartment = item.subdepartmentName || item.subdepartment_name || '';
      const subdepartmentCode = item.subdepartmentCode || item.subdepartment_code || '';
      const root = department ? `${departmentCode ? `${departmentCode} - ` : ''}${department}` : 'Unassigned';
      return subdepartment ? `${root} / ${subdepartmentCode ? `${subdepartmentCode} - ` : ''}${subdepartment}` : root;
    };
    let currentPage = 1, perPage = 10;
    let activeBatchItemId = null;

    // ── Scoped helpers — always use container as context ──────────────────────
    const $C  = (id) => container.querySelector('#' + id);
    const setV = (id, v) => { const el = $C(id); if (el) el.value = v ?? ''; };

    // ── ID helper — items use UUID strings since db.js v20 ───────────────────
    // Never coerce to Number — UUIDs are strings, Number('uuid') === NaN.
    function resolveId(btn, target) {
      return (
        btn?.dataset.id ||
        target.closest('[data-id]')?.dataset.id ||
        null
      );
    }

    // ── Data load ──────────────────────────────────────────────────────────────
    function pageFilters() {
      return {
        page: currentPage, perPage, sort: sortField, dir: sortDir,
        q: getFormString('search-input', container),
        departmentId: getFormString('filter-department', container),
        subdepartmentId: getFormString('filter-subdepartment', container),
        zone: getFormString('filter-zone', container),
        supplier: getFormString('filter-supplier', container),
        supplierId: $C('filter-supplier')?.selectedOptions?.[0]?.dataset?.id || '',
        lowStock: showingLowStock ? '1' : '0',
      };
    }
    let pageTotal = 0, lowStockCount = 0, supplierNames = [];
    let requestGeneration = 0, pageController = null, disposed = false, metadataDirty = true, searchTimer = null;
    async function loadPage() {
      if (disposed) return;
      clearTimeout(refreshTimer);
      const generation = ++requestGeneration;
      pageController?.abort();
      pageController = new AbortController();
      try {
        const result = await window.DB.getInventoryPage({ ...pageFilters(), includeMeta: metadataDirty ? '1' : undefined }, { signal: pageController.signal });
        if (disposed || generation !== requestGeneration) return;
        allItems = result.items;
        filteredItems = sortedItems = allItems;
        pageTotal = result.total;
        currentPage = result.page;
        if (metadataDirty) {
          lowStockCount = result.lowStockCount ?? lowStockCount;
          supplierNames = result.supplierNames || supplierNames;
          metadataDirty = false;
        }
        renderPage();
        checkLowStockBanner();
      } catch (err) {
        if (disposed || generation !== requestGeneration || err.name === 'AbortError') return;
        throw err;
      }
    }
    async function refreshAll() {
      metadataDirty = true;
      const locationsPromise = window.DB.getAllLocations();
      const [departmentRows] = await Promise.all([
        window.DB.getAllDepartments(), loadPage(),
        populateZoneFilter(locationsPromise),
      ]);
      if (disposed) return;
      departments = departmentRows;
      populateDepartmentFilters();
      await populateSupplierFilter();
    }
    async function requestPage() {
      try { await loadPage(); }
      catch (err) { captureInventoryError('inventory:page-load', err, { message: 'Could not load Inventory page.' }); }
    }

    // Server filters/sorts the complete catalog before applying LIMIT.
    function applyFilters() {
      currentPage = 1;
      return requestPage();
    }
    function scheduleSearch() {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { searchTimer = null; applyFilters(); }, 250);
    }
    function applySortAndRender() { return requestPage(); }

    function renderPage() {
      const tbody = container.querySelector('#inventory-tbody');
      if (!tbody) return;

      const total = pageTotal;
      const totalPages = Math.max(1, Math.ceil(total / perPage));
      if (currentPage > totalPages) currentPage = totalPages;

      const start  = (currentPage - 1) * perPage;
      const end    = Math.min(start + perPage, total);
      const page   = sortedItems;

      // ── Info bar ────────────────────────────────────────────────────────────
      const infoEl = container.querySelector('#inv-pagination-info');
      if (infoEl) {
        if (total === 0) { infoEl.style.display = 'none'; }
        else { infoEl.style.display = ''; infoEl.textContent = `Showing ${start + 1}–${end} of ${total} item${total !== 1 ? 's' : ''}`; }
      }

      // ── Table rows ──────────────────────────────────────────────────────────
      if (!page.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="empty-row">No items found.</td></tr>';
      } else {
        const today = new Date().toISOString().slice(0, 10);
        const actionColspan = 8;
        tbody.innerHTML = page.map(item => {
          const qty    = item._totalQty ?? item.quantity ?? 0;
          const isLow  = qty <= (item.lowStockThreshold ?? 0);
          const expBadge = item._nearestExpiry
            ? renderExpiryBadge(item._nearestExpiry, today)
            : '<span style="color:#d1d5db">—</span>';
          const loc = item.location ? formatLocBadge(item.location) : '—';
          const skuBarcode = `<div style="display:flex;flex-direction:column;gap:2px;line-height:1.3">
            <code style="font-size:11px">${esc(item.sku)}</code>
            ${item.barcode
              ? `<code style="font-size:10px;color:#9ca3af">${esc(formatBarcode(item.barcode))}</code>`
              : `<span style="font-size:10px;color:#d1d5db">no barcode</span>`}
          </div>`;
          return `<tr class="${isLow ? 'low-stock' : ''} inv-row-clickable" data-id="${esc(item.id)}" style="cursor:pointer" title="Click for details">
            <td><strong>${esc(item.name)}</strong>${item.pos_stub ? ' <span title="Imported from POS — needs details" style="font-size:10px;background:var(--color-gold-highlight);color:var(--color-gold);padding:1px 6px;border-radius:4px;font-weight:600;vertical-align:middle">⚠️ Needs details</span>' : ''}</td>
            <td>${skuBarcode}</td>
            <td>${esc(item.supplier || '—')}</td>
            <td>${esc(departmentLabel(item))}</td>
            <td>${qty}${isLow ? ' ⚠️' : ''}</td>
            <td>${expBadge}</td>
            <td>${loc}</td>
            <td><div class="action-btns">
              <button class="btn-batches"     data-id="${esc(item.id)}" title="Batches"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg></button>
              <button class="btn-queue-label" data-id="${esc(item.id)}" title="Queue Label"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg></button>
              ${canEditItems ? `<button class="btn-edit"        data-id="${esc(item.id)}" title="Edit"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>` : ''}
              ${canDeleteItems ? `<button class="btn-delete"      data-id="${esc(item.id)}" title="Delete"><svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>` : ''}
            </div></td>
          </tr>`;
        }).join('');
      }

      // ── Pagination bar ──────────────────────────────────────────────────────
      renderPaginationBar(total, totalPages);

      // ── Update sort arrow indicators in <th> ───────────────────────────────
      container.querySelectorAll('th[data-sort]').forEach(th => {
        const arrow = th.dataset.sort === sortField ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
        th.textContent = th.textContent.replace(/ [▲▼]$/, '') + arrow;
      });
    }

    function renderPaginationBar(total, totalPages) {
      const bar = container.querySelector('#inv-pagination');
      if (!bar) return;

      if (totalPages <= 1) { bar.style.display = 'none'; return; }
      bar.style.display = 'flex';

      const pages = [];
      const delta = 2;
      const left  = currentPage - delta;
      const right = currentPage + delta;

      for (let p = 1; p <= totalPages; p++) {
        if (p === 1 || p === totalPages || (p >= left && p <= right)) {
          pages.push(p);
        } else if (pages[pages.length - 1] !== '…') {
          pages.push('…');
        }
      }

      bar.innerHTML = `
        <button class="inv-page-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>‹ Prev</button>
        ${pages.map(p =>
          p === '…'
            ? `<span class="inv-page-ellipsis">…</span>`
            : `<button class="inv-page-btn ${p === currentPage ? 'active' : ''}" data-page="${p}">${p}</button>`
        ).join('')}
        <button class="inv-page-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>Next ›</button>`;

      bar.querySelectorAll('.inv-page-btn:not([disabled])').forEach(btn => {
        btn.addEventListener('click', async () => {
          currentPage = Number(btn.dataset.page);
          await requestPage();
          const tw = container.querySelector('.table-wrapper');
          if (tw) tw.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    }

    // ── Expiry / location helpers ──────────────────────────────────────────────
    function renderExpiryBadge(dateStr, today, showDays = false) {
      const days = Math.round((new Date(dateStr) - new Date(today)) / 86400000);
      if (showDays) {
        const label = days < 0 ? `${Math.abs(days)} ${days === -1 ? 'day' : 'days'} overdue` : `${days} ${days === 1 ? 'day' : 'days'}`;
        const kind = days <= 0 ? 'expired' : days <= 7 ? 'critical' : days <= 30 ? 'warning' : 'ok';
        return `<span class="badge badge-${kind}">${esc(label)}</span>`;
      }
      if (days <  0) return `<span class="badge badge-expired">Expired</span>`;
      if (days === 0) return `<span class="badge badge-expired">Today</span>`;
      const safeDate = esc(dateStr);
      if (days <=  7) return `<span class="badge badge-critical">${safeDate}</span>`;
      if (days <= 30) return `<span class="badge badge-warning">${safeDate}</span>`;
      return `<span class="badge badge-ok">${safeDate}</span>`;
    }
    function formatLocBadge(loc) {
      if (!loc || loc.zone === 'Unassigned') return '<span class="location-badge">Unassigned</span>';
      const parts = [esc(loc.zone)];
      if (loc.shelf) parts.push(esc(loc.shelf));
      if (loc.levelIndex != null) parts.push('L' + (Number(loc.levelIndex) + 1));
      return `<span class="location-badge">${parts.join(' &rarr; ')}</span>`;
    }

    async function uploadDetailImage(item, file) {
      if (!item || !file) return;
      try {
        showToast('Uploading image...', 'info');
        const updated = await window.DB.uploadItemImage(item.id, file);
        allItems = allItems.map(row => row.id === item.id ? { ...row, ...updated } : row);
        filteredItems = filteredItems.map(row => row.id === item.id ? { ...row, ...updated } : row);
        sortedItems = sortedItems.map(row => row.id === item.id ? { ...row, ...updated } : row);
        openDetailModal({ ...item, ...updated });
        renderPage();
        showToast('Image saved.', 'success');
      } catch (err) {
        showToast(err.message || 'Image upload failed.', 'error');
      }
    }

    // ── Item detail modal ──────────────────────────────────────────────────────
    function renderMovementGraph(data, activeRange = '1y') {
      const ranges = [
        ['1w', '1W'],
        ['1m', '1M'],
        ['6m', '6M'],
        ['1y', '1Y'],
      ];
      const points = Array.isArray(data?.points) ? data.points : [];
      const totals = data?.totals || {};
      const startTime = new Date(data?.start || points[0]?.date || Date.now()).getTime();
      const endTime = new Date(data?.end || points[points.length - 1]?.date || Date.now()).getTime();
      const safeStart = Number.isFinite(startTime) ? startTime : Date.now();
      const safeEnd = Number.isFinite(endTime) && endTime > safeStart ? endTime : safeStart + 86400000;
      const sorted = [...points].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      let receivedRunning = 0;
      let soldRunning = 0;
      let discardedRunning = 0;
      const series = sorted.map(point => {
        receivedRunning += Number(point.received || 0);
        soldRunning += Number(point.sold || 0);
        discardedRunning += Number(point.discarded || 0);
        return {
          ...point,
          time: new Date(`${point.date}T12:00:00Z`).getTime(),
          receivedTotal: receivedRunning,
          soldTotal: soldRunning,
          discardedTotal: discardedRunning,
          countedValue: point.counted == null ? null : Number(point.counted || 0),
        };
      }).filter(point => Number.isFinite(point.time));
      const valuePool = [
        0,
        Number(totals.received || 0),
        Number(totals.sold || 0),
        Number(totals.discarded || 0),
        ...series.flatMap(point => [point.receivedTotal, point.soldTotal, point.discardedTotal, point.countedValue ?? 0]),
      ];
      const maxValue = Math.max(
        1,
        ...valuePool
      );
      const width = 640;
      const height = 230;
      const pad = { top: 18, right: 18, bottom: 42, left: 48 };
      const plotW = width - pad.left - pad.right;
      const plotH = height - pad.top - pad.bottom;
      const y = value => pad.top + plotH - (Number(value || 0) / maxValue) * plotH;
      const x = time => pad.left + ((time - safeStart) / (safeEnd - safeStart)) * plotW;
      const pathFor = key => {
        const linePoints = [
          `${pad.left.toFixed(1)},${y(0).toFixed(1)}`,
          ...series.map(point => `${x(point.time).toFixed(1)},${y(point[key]).toFixed(1)}`),
        ];
        if (series.length) linePoints.push(`${(width - pad.right).toFixed(1)},${y(series[series.length - 1][key]).toFixed(1)}`);
        return linePoints.join(' ');
      };
      const countPoints = series.filter(point => point.countedValue != null);
      const yTicks = [0, 0.25, 0.5, 0.75, 1].map(scale => Math.round(maxValue * scale));
      const tickLines = yTicks.map(value => `
        <line x1="${pad.left}" y1="${y(value).toFixed(1)}" x2="${width - pad.right}" y2="${y(value).toFixed(1)}" stroke="var(--color-border)" stroke-opacity="${value === 0 ? '1' : '.55'}" />
        <text x="${pad.left - 8}" y="${(y(value) + 3).toFixed(1)}" text-anchor="end" fill="var(--color-text-muted)" font-size="10">${Number(value).toLocaleString()}</text>
      `).join('');
      const dateTicks = [0, 0.5, 1].map(scale => {
        const time = safeStart + (safeEnd - safeStart) * scale;
        const date = new Date(time);
        const label = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        return `
          <line x1="${x(time).toFixed(1)}" y1="${pad.top}" x2="${x(time).toFixed(1)}" y2="${pad.top + plotH}" stroke="var(--color-border)" stroke-opacity=".35" />
          <text x="${x(time).toFixed(1)}" y="${height - 16}" text-anchor="middle" fill="var(--color-text-muted)" font-size="10">${esc(label)}</text>
        `;
      }).join('');
      const eventMarkers = series.map(point => {
        const dateLabel = new Date(`${point.date}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        const discardDetail = point.discarded
          ? ` (${(point.discardReasons || []).join(', ') || 'No reason'}${point.discardExpiryDates?.length ? `; expires ${(point.discardExpiryDates || []).map(fmtDate).join(', ')}` : ''})`
          : '';
        const title = `${dateLabel}: invoice +${Number(point.received || 0).toLocaleString()}, PLU -${Number(point.sold || 0).toLocaleString()}, discard -${Number(point.discarded || 0).toLocaleString()}${discardDetail}${point.counted == null ? '' : `, count ${Number(point.counted || 0).toLocaleString()}`}`;
        return `
          ${point.received ? `<circle cx="${x(point.time).toFixed(1)}" cy="${y(point.receivedTotal).toFixed(1)}" r="4" fill="#16a34a"><title>${esc(title)}</title></circle>` : ''}
          ${point.sold ? `<circle cx="${x(point.time).toFixed(1)}" cy="${y(point.soldTotal).toFixed(1)}" r="4" fill="#dc2626"><title>${esc(title)}</title></circle>` : ''}
          ${point.discarded ? `<circle cx="${x(point.time).toFixed(1)}" cy="${y(point.discardedTotal).toFixed(1)}" r="4" fill="#d97706"><title>${esc(title)}</title></circle>` : ''}
          ${point.counted == null ? '' : `<circle cx="${x(point.time).toFixed(1)}" cy="${y(point.countedValue).toFixed(1)}" r="5" fill="#2563eb" stroke="var(--color-surface)" stroke-width="2"><title>${esc(title)}</title></circle>`}
        `;
      }).join('');
      const empty = !points.length;
      const receivedPath = pathFor('receivedTotal');
      const soldPath = pathFor('soldTotal');
      const discardedPath = pathFor('discardedTotal');
      const countPath = countPoints.map(point => `${x(point.time).toFixed(1)},${y(point.countedValue).toFixed(1)}`).join(' ');

      return `
        <div class="item-movement-panel">
          <div class="item-movement-toolbar">
            <div class="item-movement-ranges">
              ${ranges.map(([value, label]) => `
                <button type="button" class="item-movement-range ${value === activeRange ? 'active' : ''}" data-range="${value}">${label}</button>
              `).join('')}
            </div>
            <div class="item-movement-legend">
              <span><i style="background:#16a34a"></i>Invoice</span>
              <span><i style="background:#2563eb"></i>Count</span>
              <span><i style="background:#dc2626"></i>PLU</span>
              <span><i style="background:#d97706"></i>Discard</span>
            </div>
          </div>
          <div class="item-movement-summary">
            <div><strong>${Number(totals.received || 0).toLocaleString()}</strong><span>received</span></div>
            <div><strong>${Number(totals.counted || 0).toLocaleString()}</strong><span>counted</span></div>
            <div><strong>${Number(totals.sold || 0).toLocaleString()}</strong><span>sold</span></div>
            <div><strong>${Number(totals.discarded || 0).toLocaleString()}</strong><span>discarded</span></div>
          </div>
          ${empty ? `
            <div class="item-movement-empty">No movement data for this range yet.</div>
          ` : `
            <svg class="item-movement-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Inventory movement graph">
              <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="var(--color-surface-2)" opacity=".35" rx="6"></rect>
              ${tickLines}
              ${dateTicks}
              <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="var(--color-border)" />
              <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${width - pad.right}" y2="${pad.top + plotH}" stroke="var(--color-border)" />
              <polyline points="${receivedPath}" fill="none" stroke="#16a34a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></polyline>
              <polyline points="${soldPath}" fill="none" stroke="#dc2626" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></polyline>
              <polyline points="${discardedPath}" fill="none" stroke="#d97706" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></polyline>
              ${countPath ? `<polyline points="${countPath}" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="5 4"></polyline>` : ''}
              ${eventMarkers}
              <text x="${pad.left}" y="12" fill="var(--color-text-muted)" font-size="10">units</text>
            </svg>
          `}
        </div>`;
    }

    function loadItemMovementGraph(item, range = '1y') {
      const trendEl = container.querySelector('#detail-sales-trend');
      if (!trendEl || !canViewSales) return;
      trendEl.innerHTML = '<div style="color:var(--color-text-muted);font-size:12px">Loading movement data...</div>';
      if (!window.DB?.getItemMovements) {
        trendEl.innerHTML = '';
        return;
      }
      window.DB.getItemMovements(item.id, range).then(data => {
        if (!container.querySelector('#item-detail-overlay.visible')) return;
        trendEl.innerHTML = renderMovementGraph(data, data?.range || range);
        trendEl.querySelectorAll('[data-range]').forEach(button => {
          button.addEventListener('click', () => loadItemMovementGraph(item, button.dataset.range || '1y'));
        });
      }).catch(err => {
        window.IGSDiagnostics?.capture?.('inventory:item-movement-graph', err, { toast: false });
        trendEl.innerHTML = '<div style="color:var(--color-text-muted);font-size:12px">Movement data is unavailable right now.</div>';
      });
    }

    function openDetailModal(item) {
      const qty    = item._totalQty ?? item.quantity ?? 0;
      const isLow  = qty <= (item.lowStockThreshold ?? 0);
      const today  = new Date().toISOString().slice(0, 10);
      const qrData = 'IGS:ITEM-' + String(item.id).padStart(3, '0');
      const loc    = item.location || {};
      const image  = itemImageUrl(item);

      const titleEl = container.querySelector('#detail-title');
      if (titleEl) titleEl.textContent = item.name;

      const rows = [
        ['SKU',            `<code>${esc(item.sku)}</code>`],
        ['Barcode',        item.barcode    ? `<code>${esc(formatBarcode(item.barcode))}</code>`    : '—'],
        ['Case Barcode',   item.caseBarcode ? `<code>${esc(formatBarcode(item.caseBarcode))}</code>` : '—'],
        ['Department',     esc(departmentLabel(item))],
        ['Supplier',       esc(item.supplier  || '—')],
        ['Retail Price/Unit',  (item.retailPrice ?? item.price) != null ? fmtCurrency(item.retailPrice ?? item.price) : '—'],
        ['Retail Price/Case',  item.pricePerCase != null ? fmtCurrency(item.pricePerCase) : '—'],
        ['Supplier Cost/Unit', item.costPrice    != null ? `<span style="color:var(--color-warning)">${fmtCurrency(item.costPrice)}</span>` : '—'],
        ['Supplier Cost/Case', item.costPerCase  != null ? `<span style="color:var(--color-warning)">${fmtCurrency(item.costPerCase)}</span>` : '—'],
        ['DC Suggested Retail', item.dcSuggestedRetail  != null ? fmtCurrency(item.dcSuggestedRetail) : '—'],
        ['Gross Margin %',      item.grossMargin        != null ? (() => {
          const m = Number(item.grossMargin);
          const color = m >= 30 ? 'var(--color-success,#16a34a)' : m >= 20 ? 'var(--color-warning,#d97706)' : 'var(--color-error,#dc2626)';
          return `<span style="color:${color};font-weight:600">${m.toFixed(1)}%</span>`;
        })() : '—'],
        ['Calc. Suggested Retail', item.calcSuggestedRetail != null ? fmtCurrency(item.calcSuggestedRetail) : '—'],
        ['Price Manually Set', item.retailPriceOverride ? '<span style="color:var(--color-primary)">Yes — won\'t auto-update on import</span>' : 'No'],
        ['Units/Case',     esc(item.caseQty ?? item.caseSize ?? '—')],
        ['Qty',            `${qty}${isLow ? ' <span style="color:#ef4444">⚠️ Low</span>' : ''}`],
        ['Low Stock At',   esc(item.lowStockThreshold ?? 10)],
        ['Nearest Expiry', item._nearestExpiry ? renderExpiryBadge(item._nearestExpiry, today) : '—'],
        ['Location',       (loc.zone && loc.zone !== 'Unassigned') ? `${esc(loc.zone)} → Shelf ${esc(loc.shelf || '—')}` : 'Unassigned'],
        ['Notes',          item.notes ? `<em>${esc(item.notes)}</em>` : '—'],
        ['Item ID',        `<span style="font-family:monospace">${esc(qrData)}</span>`],
      ];

      setHTML('detail-fields',
        `<dl style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:13px">` +
        rows.map(([label, val]) =>
          `<dt style="color:#6b7280;white-space:nowrap;padding:3px 0">${label}</dt><dd style="padding:3px 0;word-break:break-word">${val}</dd>`
        ).join('') + `</dl>`, container);

      const canvas = container.querySelector('#detail-qr');
      const side = canvas?.parentElement;
      if (side) {
        side.querySelectorAll('.item-detail-photo, .item-detail-photo-btn, #detail-image-input').forEach(el => el.remove());
        side.insertAdjacentHTML('afterbegin', `
          <div class="item-detail-photo">
            ${image ? `<img src="${esc(image)}" alt="">` : '<span>No image</span>'}
          </div>
          ${canEditItems ? `<button type="button" class="item-detail-photo-btn">
            Add / Change Image
          </button>
          <input id="detail-image-input" type="file" accept="image/*" hidden>` : ''}
        `);
        side.querySelector('.item-detail-photo-btn')?.addEventListener('click', () => {
          side.querySelector('#detail-image-input')?.click();
        });
        side.querySelector('#detail-image-input')?.addEventListener('change', (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          uploadDetailImage(item, file);
        });
      }
      if (canvas) { canvas.width = 100; canvas.height = 100; }
      setText('detail-qr-label', qrData, container);
      if (canvas && typeof QRCode !== 'undefined') {
        try {
          if (typeof QRCode.toCanvas === 'function') {
            QRCode.toCanvas(canvas, qrData, { width: 100, margin: 1 }, () => {});
          } else {
            new QRCode(canvas, { text: qrData, width: 100, height: 100, margin: 1 });
          }
        } catch (_) {}
      }

      setHTML('detail-sales-trend', '<div style="color:var(--color-text-muted);font-size:12px">Loading movement data...</div>', container);

      setHTML('detail-actions', `
        <button class="btn btn-secondary" id="detail-btn-close">Close</button>
        <button class="btn btn-secondary" id="detail-btn-batches">📦 Batches</button>
        ${can('print.manage') ? '<button class="btn btn-secondary" id="detail-btn-label">🏷️ Queue Label</button>' : ''}
        ${canEditItems ? '<button class="btn btn-primary" id="detail-btn-edit">Edit</button>' : ''}`, container);

      // Wire up detail action buttons fresh each time the modal opens
      const btnClose   = container.querySelector('#detail-btn-close');
      const btnBatches = container.querySelector('#detail-btn-batches');
      const btnLabel   = container.querySelector('#detail-btn-label');
      const btnEdit    = container.querySelector('#detail-btn-edit');
      if (btnClose)   btnClose.addEventListener('click',   () => closeDetailModal());
      if (btnBatches) btnBatches.addEventListener('click', () => { closeDetailModal(); openBatchModal(item.id, item); });
      if (btnLabel)   btnLabel.addEventListener('click',   () => { closeDetailModal(); if (typeof window.queueLabel === 'function') window.queueLabel(item); });
      if (btnEdit)    btnEdit.addEventListener('click',    () => { closeDetailModal(); openEditModal(item); });

      openModal('item-detail-overlay', container);

      if (canViewSales) loadItemMovementGraph(item, '1y');
    }
    function closeDetailModal() {
      const el = container.querySelector('#item-detail-overlay');
      if (el) { el.style.display = 'none'; el.classList.remove('visible'); }
      window.updateModalOpenState?.();
    }

    // ── Batch modal ────────────────────────────────────────────────────────────
    async function openBatchModal(itemId, detailItem) {
      activeBatchItemId = itemId;
      const item = detailItem || allItems.find(i => i.id === itemId);
      setText('batch-modal-title', `Batches — ${item?.name || 'Item'}`, container);
      setFormValue('batch-received', new Date().toISOString().slice(0, 10), container);
      setFormValue('batch-expiry', '', container);
      setFormValue('batch-qty', '', container);
      setFormValue('batch-note', '', container);
      await renderBatchList(itemId);
      openModal('batch-modal-overlay', container);
      focusEl('batch-qty', container);
    }
    function closeBatchModal() {
      const el = container.querySelector('#batch-modal-overlay');
      if (el) { el.style.display = 'none'; el.classList.remove('visible'); }
      activeBatchItemId = null;
      window.updateModalOpenState?.();
    }

    // showConfirm — wraps global from ui.js with positional-arg signature used in this module.
    function showConfirm(message, okLabel, onOk) {
      window.showConfirm({ message, okLabel, onConfirm: onOk, container });
    }

    async function renderBatchList(itemId) {
      const [batches, history] = await Promise.all([
        getBatchesByItem(itemId),
        window.DB.getBatchHistoryByItem(itemId),
      ]);
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      setText('batch-history-count', history.length ? `(${history.length})` : '(0)', container);
      setHTML('batch-history-list', history.length ? `<table class="batch-table"><thead><tr>
        <th>Original Qty</th><th>Received</th><th>Expiry</th><th>Status</th><th>Note</th>
      </tr></thead><tbody>${history.map(b => `<tr style="opacity:.72">
        <td>${Number(b.openQty ?? b.quantity ?? 0)}</td>
        <td>${b.receivedDate ? fmtDate(b.receivedDate) : '—'}</td>
        <td>${b.expiryDate ? fmtDate(b.expiryDate) : '—'}</td>
        <td>${esc(b.status || 'depleted')}</td>
        <td>${esc(b.batchNote || '—')}</td>
      </tr>`).join('')}</tbody></table>` : '<p class="empty-state">No historical batches.</p>', container);
      if (!batches.length) { setHTML('batch-list', '<p class="empty-state" style="margin-bottom:12px">No active batches.</p>', container); return; }
      const sorted = [...batches].sort((a, b) => (a.expiryDate || '').localeCompare(b.expiryDate || ''));
      const batchListEl = container.querySelector('#batch-list');
      if (!batchListEl) return;
      batchListEl.innerHTML = `<table class="batch-table"><thead><tr>
        <th>Qty</th><th>Received</th><th>Expiry</th><th>Days Left</th><th>Note</th><th></th>
      </tr></thead><tbody>${sorted.map(b => {
        const badge = b.expiryDate ? renderExpiryBadge(b.expiryDate, today, true) : '<span style="color:#9ca3af;font-size:11px">⚠️ No expiry</span>';
        const quantity = Number(b.remaining ?? b.openQty ?? b.quantity ?? 0);
        return `<tr data-batch-row="${esc(b.id)}" data-expected-quantity="${quantity}">
          <td><span class="bv-display">${quantity}</span><input class="bv-edit bv-qty" type="number" min="0" step="1" value="${quantity}" style="display:none;width:60px" /></td>
          <td>${fmtDate(b.receivedDate)}</td>
          <td><span class="bv-display">${fmtDate(b.expiryDate)}</span><input class="bv-edit bv-expiry" type="date" value="${esc(b.expiryDate || '')}" style="display:none" /></td>
          <td>${badge}</td>
          <td><span class="bv-display">${esc(b.batchNote || '')}</span><input class="bv-edit bv-note" type="text" value="${esc(b.batchNote || '')}" placeholder="Note…" style="display:none;width:100px" /></td>
          <td style="white-space:nowrap;display:flex;gap:4px">
            ${canCountStock ? `<button class="btn-edit-batch" data-batch-id="${esc(b.id)}" style="font-size:11px;padding:3px 8px">✏️ Edit</button>
            <button class="btn-save-batch" data-batch-id="${esc(b.id)}" style="font-size:11px;padding:3px 8px;display:none">💾 Save</button>
            <button class="btn-cancel-batch" data-batch-id="${esc(b.id)}" style="font-size:11px;padding:3px 8px;display:none">✕</button>
            <button class="btn-transfer-batch" data-batch-id="${esc(b.id)}" style="font-size:11px;padding:3px 8px">Transfer</button>
            <button class="btn-delete" data-batch-id="${esc(b.id)}" style="font-size:11px;padding:3px 8px">🗑️</button>` : ''}
          </td>
        </tr>`;
      }).join('')}</tbody></table>`;
    }

    async function openTransferDialog(batchId) {
      const source = (await getBatchesByItem(activeBatchItemId)).find(batch => batch.id === batchId);
      const targets = (window.IGSSite?.getSites?.() || []).filter(site => site.id !== window.IGSSite?.getActiveId?.());
      if (!source || !targets.length) {
        showToast('Add another active stock site before transferring.', 'warning');
        return;
      }
      const available = Number(source.remaining ?? source.openQty ?? source.quantity ?? 0);
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay visible';
      overlay.id = 'transfer-batch-overlay';
      overlay.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="transfer-batch-title">
        <div class="modal-header"><h3 id="transfer-batch-title">Transfer Stock</h3><button class="modal-close" type="button" aria-label="Close">&times;</button></div>
        <form class="modal-form" id="transfer-batch-form">
          <p style="margin:0 0 12px;color:var(--color-text-muted);font-size:13px">Available at this site: <strong>${available}</strong></p>
          <div class="form-group"><label for="transfer-target-site">Destination site</label><select id="transfer-target-site">${targets.map(site => `<option value="${esc(site.id)}">${esc(site.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label for="transfer-quantity">Quantity</label><input id="transfer-quantity" type="number" min="1" max="${available}" step="1" required /></div>
          <div class="form-group"><label for="transfer-notes">Notes</label><input id="transfer-notes" type="text" maxlength="300" placeholder="Optional transfer note" /></div>
          <div class="modal-actions"><button class="btn btn-secondary" type="button" id="transfer-cancel">Cancel</button><button class="btn btn-primary" type="submit">Transfer</button></div>
        </form>
      </div>`;
      document.body.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.querySelector('.modal-close').addEventListener('click', close);
      overlay.querySelector('#transfer-cancel').addEventListener('click', close);
      overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
      overlay.querySelector('#transfer-batch-form').addEventListener('submit', async event => {
        event.preventDefault();
        const quantity = Number(overlay.querySelector('#transfer-quantity').value);
        if (!Number.isFinite(quantity) || quantity <= 0 || quantity > available) return showToast('Enter a valid transfer quantity.', 'warning');
        try {
          await window.DB.transferStock(batchId, quantity, overlay.querySelector('#transfer-target-site').value, overlay.querySelector('#transfer-notes').value.trim());
          close();
          await renderBatchList(activeBatchItemId);
          await refreshAll();
          showToast('Stock transferred.', 'success');
        } catch (err) {
          captureInventoryError('inventory:transfer', err, { message: 'Transfer was not completed.', extra: { batchId } });
        }
      });
      overlay.querySelector('#transfer-quantity').focus();
    }

    // ── Filter populators ──────────────────────────────────────────────────────
    function populateDepartmentFilters() {
      const currentDepartment = getFormString('filter-department', container);
      const currentSubdepartment = getFormString('filter-subdepartment', container);
      const roots = departments.filter(row => !(row.parentId ?? row.parent_id));
      const children = departments.filter(row => (row.parentId ?? row.parent_id) === currentDepartment);
      setHTML('filter-department', '<option value="">All Departments</option>' + roots.map(row =>
        `<option value="${esc(row.id)}" ${row.id === currentDepartment ? 'selected' : ''}>${esc(row.code)} - ${esc(row.name)}</option>`
      ).join(''), container);
      setHTML('filter-subdepartment', '<option value="">All Subdepartments</option>' + children.map(row =>
        `<option value="${esc(row.id)}" ${row.id === currentSubdepartment ? 'selected' : ''}>${esc(row.code)} - ${esc(row.name)}</option>`
      ).join(''), container);
    }
    async function populateZoneFilter(locationsPromise) {
      let locs = [];
      try {
        locs = await locationsPromise;
        if (disposed) return;
      } catch (err) {
        if (disposed) return;
        window.IGSDiagnostics.capture('inventory:zones-load', err, { toast: false });
        setHTML('filter-zone', '<option value="">Zones unavailable</option>', container);
        return;
      }
      const zones = [...new Set(locs.map(l => l.zone).filter(Boolean))].sort();
      const cur   = getFormString('filter-zone', container);
      setHTML('filter-zone', '<option value="">All Zones</option>' +
        zones.map(z => `<option value="${esc(z)}" ${z === cur ? 'selected' : ''}>${esc(z)}</option>`).join(''), container);
    }
    async function populateSupplierFilter() {
      let rows = [];
      try {
        if (typeof window.DB.getAllSuppliers === 'function') {
          rows = await window.DB.getAllSuppliers();
        }
        if (!rows.length) {
          const legacy = await getSetting('suppliers') || [];
          rows = legacy.map(n => ({ id: n, name: n }));
        }
      } catch (err) {
        if (disposed) return;
        window.IGSDiagnostics.capture('inventory:suppliers-load', err, { toast: false });
        setHTML('filter-supplier', '<option value="">Suppliers unavailable</option>', container);
        return;
      }

      if (disposed) return;
      const knownNames = new Set(rows.map(r => r.name));
      const orphans = supplierNames
        .filter(n => !knownNames.has(n))
        .map(n => ({ id: n, name: n }));
      const allRows = [...rows, ...orphans];

      const cur = getFormString('filter-supplier', container);
      setHTML('filter-supplier', '<option value="">All Suppliers</option>' +
        allRows.map(s =>
          `<option value="${esc(s.name)}" data-id="${esc(String(s.id))}" ${s.name === cur ? 'selected' : ''}>${esc(s.name)}</option>`
        ).join(''), container);
    }

    function checkLowStockBanner() {
      if (lowStockCount > 0) {
        setText('low-stock-banner-text', `${lowStockCount} item${lowStockCount > 1 ? 's are' : ' is'} running low.`, container);
        showEl('low-stock-banner', container);
      } else {
        hideEl('low-stock-banner', container);
        showingLowStock = false;
      }
    }

    // ── Add / Edit modal ───────────────────────────────────────────────────────
    let modalVersion = 0;
    function bindDepartmentEditor(rows) {
      const select = container.querySelector('#field-department');
      const hint = container.querySelector('#department-hint');
      hint.hidden = select.options.length > 1;
      hint.textContent = canManageSettings ? 'Add a department to save your first item.' :
        'Ask an administrator to create a department in Settings.';
      if (!canManageSettings) return;
      const version = modalVersion;
      const toggle = container.querySelector('#new-department');
      const editor = container.querySelector('#department-editor');
      const code = container.querySelector('#new-department-code');
      const name = container.querySelector('#new-department-name');
      const error = container.querySelector('#department-error');
      const save = container.querySelector('#save-department');
      const cancel = container.querySelector('#cancel-department');
      function expand(open) {
        editor.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        error.hidden = true;
        if (open) code.focus();
        else code.value = name.value = '';
      }
      expand(false);
      save.disabled = cancel.disabled = toggle.disabled = false;
      toggle.onclick = () => expand(editor.hidden);
      cancel.onclick = () => { expand(false); toggle.focus(); };
      editor.onkeydown = event => {
        if (event.key === 'Enter' && (event.target === name || event.target === code)) {
          event.preventDefault();
          save.click();
        }
      };
      save.onclick = async () => {
        const record = { code: code.value.trim(), name: name.value.trim() };
        if (!record.code || !record.name) {
          error.textContent = 'Enter both code and department name.';
          error.hidden = false;
          (record.code ? name : code).focus();
          return;
        }
        save.disabled = cancel.disabled = toggle.disabled = true;
        try {
          const saved = await window.DB.addDepartment(record);
          if (disposed || version !== modalVersion) return;
          rows.push(saved);
          departments = rows;
          populateDepartmentFilters();
          select.add(new Option(saved.code + ' - ' + saved.name, saved.id));
          select.value = saved.id;
          select.onchange();
          hint.hidden = true;
          expand(false);
          select.focus();
        } catch (err) {
          if (disposed || version !== modalVersion) return;
          error.textContent = err.message || 'Could not save department.';
          error.hidden = false;
        } finally {
          if (version === modalVersion) save.disabled = cancel.disabled = toggle.disabled = false;
        }
      };
    }

    async function openEditModal(item = null) {
      const version = ++modalVersion;
      const loadSuppliers = async () => {
        try {
          if (typeof window.DB.getAllSuppliers === 'function') {
            const rows = await window.DB.getAllSuppliers();
            if (rows && rows.length) return rows;
          }
        } catch (err) {
          window.IGSDiagnostics.capture('inventory:modal-suppliers-load', err, { toast: false, extra: { itemId: item?.id || 'new' } });
        }
        return (await getSetting('suppliers')) || [];
      };
      let allLocs = [];
      const [departmentRows, suppliers] = await Promise.all([
        window.DB.getAllDepartments(), loadSuppliers(),
      ]);
      try {
        allLocs = await window.DB.getAllLocations();
      } catch (err) {
        window.IGSDiagnostics.capture('inventory:modal-locations-load', err, { toast: false, extra: { itemId: item?.id || 'new' } });
        showToast('Shelf list is unavailable. You can still edit item details.', 'warning');
      }
      if (disposed || version !== modalVersion) return;
      const selectedDepartment = item?.departmentId ?? item?.department_id ?? '';
      let selectedSubdepartment = item?.subdepartmentId ?? item?.subdepartment_id ?? '';
      const roots = departmentRows.filter(row => !(row.parentId ?? row.parent_id));
      setHTML('field-department', '<option value="">Select department...</option>' + roots.map(row =>
        `<option value="${esc(row.id)}" ${row.id === selectedDepartment ? 'selected' : ''}>${esc(row.code)} - ${esc(row.name)}</option>`
      ).join(''), container);
      const populateSubdepartments = () => {
        const children = departmentRows.filter(row => (row.parentId ?? row.parent_id) === getFormString('field-department', container));
        setHTML('field-subdepartment', '<option value="">None</option>' + children.map(row =>
          `<option value="${esc(row.id)}" ${row.id === selectedSubdepartment ? 'selected' : ''}>${esc(row.code)} - ${esc(row.name)}</option>`
        ).join(''), container);
      };
      populateSubdepartments();
      container.querySelector('#field-department').onchange = () => {
        selectedSubdepartment = '';
        populateSubdepartments();
      };
      bindDepartmentEditor(departmentRows);
      const supplierOptions = [...(suppliers || [])];
      if (item?.supplier && !supplierOptions.some(s => (typeof s === 'object' ? s.name : s) === item.supplier)) {
        supplierOptions.push({ id: item.supplierId || '', name: item.supplier });
      }
      _populateSelect('field-supplier', supplierOptions, item?.supplier || '', 'Select supplier...');
      setText('modal-title', item ? 'Edit Item' : 'Add Item', container);
      setV('field-id',       item?.id ?? '');
      setV('field-name',     item?.name ?? '');
      setV('field-sku',      item?.sku ?? '');
      setV('field-barcode',  item?.barcode ?? '');
      setV('field-price',    item?.retailPrice ?? item?.price ?? '');
      setV('field-quantity', item?.quantity ?? '');
      setV('field-threshold', item?.lowStockThreshold ?? 10);
      setV('field-case-barcode', item?.caseBarcode ?? '');
      setV('field-case-qty',     item?.caseQty ?? item?.caseSize ?? '');
      setV('field-price-case',   item?.pricePerCase ?? '');
      setV('field-cost-price',   item?.costPrice    ?? '');
      setV('field-cost-case',    item?.costPerCase  ?? '');
      setV('field-dc-suggested-retail',  item?.dcSuggestedRetail   ?? '');
      setV('field-gross-margin',         item?.grossMargin         ?? '');
      setV('field-calc-suggested-retail',item?.calcSuggestedRetail ?? '');
      const overrideCb = container.querySelector('#field-retail-price-override');
      if (overrideCb) overrideCb.checked = !!item?.retailPriceOverride;
      setV('field-notes', item?.notes ?? '');
      container.querySelector('#field-quantity').disabled = !!item || !canReceiveStock;
      toggleEl('field-quantity-hint', !item && canReceiveStock, container);

      function _recalcSuggested() {
        const cost   = parseFloat(container.querySelector('#field-cost-price')?.value);
        const margin = parseFloat(container.querySelector('#field-gross-margin')?.value);
        const el     = container.querySelector('#field-calc-suggested-retail');
        if (!el) return;
        if (!isNaN(cost) && !isNaN(margin) && margin > 0 && margin < 100) {
          el.value = (cost / (1 - margin / 100)).toFixed(2);
        } else {
          el.value = '';
        }
      }
      container.querySelector('#field-cost-price')?.addEventListener('input', _recalcSuggested);
      container.querySelector('#field-gross-margin')?.addEventListener('input', _recalcSuggested);

      function _updateShelfFields(locId, selectedLevel) {
        const loc = allLocs.find(l => l.id == locId);
        const zoneDisplay = container.querySelector('#field-zone-display');
        const zoneHidden  = container.querySelector('#field-zone');
        const zone = loc?.zone || '';
        if (zoneDisplay) zoneDisplay.textContent = zone || '— set by shelf —';
        if (zoneHidden)  zoneHidden.value = zone;
        const levelGroup = container.querySelector('#field-level-group');
        const levelSel   = container.querySelector('#field-level-index');
        if (!levelGroup || !levelSel) return;
        if (!loc || !loc.levels || loc.levels < 2) {
          levelGroup.style.display = 'none';
          levelSel.value = '';
          return;
        }
        levelGroup.style.display = '';
        levelSel.innerHTML = '<option value="">— any —</option>' +
          Array.from({ length: loc.levels }, (_, i) =>
            `<option value="${i}" ${i == selectedLevel ? 'selected' : ''}>Level ${i + 1}</option>`
          ).join('');
      }
      const sel = container.querySelector('#field-shelf-id');
      if (sel) {
        sel.disabled = !canEditItems;
        sel.innerHTML = '<option value="">— none —</option>' +
          allLocs.map(l => `<option value="${esc(l.id)}" ${l.id == (item?.location?.shelfId) ? 'selected' : ''}>${esc(l.label || String(l.id))}${l.zone ? ' — ' + esc(l.zone) : ''}</option>`).join('');
        _updateShelfFields(sel.value, item?.location?.levelIndex ?? '');
        sel.removeEventListener('change', sel._shelfHandler);
        sel._shelfHandler = () => _updateShelfFields(sel.value, '');
        sel.addEventListener('change', sel._shelfHandler);
      }

      openModal('modal-overlay', container);
      focusEl('field-name', container);
    }

    function closeEditModal() {
      modalVersion++;
      _stopModalScanner();
      const el = container.querySelector('#modal-overlay');
      if (el) { el.style.display = 'none'; el.classList.remove('visible'); }
      container.querySelector('#item-form')?.reset();
      const fi = container.querySelector('#field-id'); if (fi) fi.value = '';
      window.updateModalOpenState?.();
    }

    function _populateSelect(id, items, selected = '', placeholder = '') {
      const sel = container.querySelector('#' + id); if (!sel) return;
      sel.innerHTML = (placeholder ? `<option value="">${placeholder}</option>` : '') +
        items.map(i => {
          const name = typeof i === 'object' ? i.name : i;
          const supplierId = typeof i === 'object' ? i.id : '';
          return `<option value="${esc(name)}" data-id="${esc(supplierId || '')}" ${name === selected ? 'selected' : ''}>${esc(name)}</option>`;
        }).join('');
    }

    // ── Events ────────────────────────────────────────────────────────────────
    if (!canCreateItems) container.querySelector('#btn-add-item')?.remove();
    if (!canImportInvoices || !canCreateItems) {
      container.querySelector('#btn-import-trigger')?.remove();
      container.querySelector('#btn-import')?.remove();
    }
    if (!canScan) {
      container.querySelector('#btn-scan')?.remove();
      container.querySelector('#btn-scan-close')?.remove();
    }
    if (!canReceiveStock) {
      container.querySelector('#btn-add-batch')?.remove();
      const addBatchTitle = container.querySelector('#batch-modal-overlay h4');
      if (addBatchTitle) addBatchTitle.remove();
      container.querySelector('#batch-modal-overlay .form-row')?.remove();
      container.querySelector('#batch-note')?.closest?.('.form-group')?.remove();
    }
    container.querySelector('#btn-add-item')?.addEventListener('click', () => openEditModal());
    // ── Confirm dialog: OK button ─────────────────────────────────────────────
    // Capture the stored handler BEFORE closeConfirm() can null it out, then execute.
    container.querySelector('#confirm-ok').addEventListener('click', () => {
      const okBtn  = container.querySelector('#confirm-ok');
      const handler = typeof okBtn?._handler === 'function' ? okBtn._handler : null;
      closeConfirm(container);
      if (handler) handler();
    });

    // Delegate all modal close actions to the container so re-navigation never
    // leaves orphaned listeners on stale elements.
    let _editBackdropDown   = false;
    let _batchBackdropDown  = false;
    let _detailBackdropDown = false;
    function _modalMousedown(e) {
      _editBackdropDown   = e.target.id === 'modal-overlay';
      _batchBackdropDown  = e.target.id === 'batch-modal-overlay';
      _detailBackdropDown = e.target.id === 'item-detail-overlay';
    }
    function _modalClick(e) {
      if (e.target.closest('#modal-close') || e.target.closest('#btn-cancel'))        { closeEditModal();   return; }
      if (e.target.id === 'modal-overlay'       && _editBackdropDown)                 { closeEditModal();   return; }
      if (e.target.closest('#batch-modal-close'))                                     { closeBatchModal();  return; }
      if (e.target.id === 'batch-modal-overlay' && _batchBackdropDown)               { closeBatchModal();  return; }
      if (e.target.closest('#detail-close'))                                          { closeDetailModal(); return; }
      if (e.target.id === 'item-detail-overlay' && _detailBackdropDown)              { closeDetailModal(); return; }
      if (e.target.closest('#confirm-cancel'))                                        { closeConfirm(container); return; }
      if (e.target.id === 'confirm-overlay')                                          { closeConfirm(container); return; }
    }
    // Remove any stale listeners from a previous init before adding fresh ones
    if (container._modalMousedown) document.removeEventListener('mousedown', container._modalMousedown);
    if (container._modalClick)     document.removeEventListener('click',     container._modalClick);
    container._modalMousedown = _modalMousedown;
    container._modalClick     = _modalClick;
    document.addEventListener('mousedown', _modalMousedown);
    document.addEventListener('click',     _modalClick);
    function _modalKeydown(e) {
      if (e.key === 'Escape') { closeEditModal(); closeBatchModal(); closeDetailModal(); }
    }
    document.addEventListener('keydown', _modalKeydown);
    let events, refreshTimer;
    if (window.EventSource && can('inventory.read')) {
      events = new EventSource(window.IGSApi.apiUrl('/api/inventory-events'), { withCredentials: true });
      // Re-fetch after reconnect to cover changes missed while disconnected.
      let connected = false;
      events.onopen = () => {
        if (connected) events.onmessage();
        connected = true;
      };
      events.onmessage = () => {
        clearTimeout(refreshTimer);
        window.ItemCache?.invalidate?.();
        metadataDirty = true;
        refreshTimer = setTimeout(() => {
          if (!disposed && !searchTimer) requestPage();
        }, 250);
      };
    }
    container._pageCleanup = () => {
      events?.close();
      clearTimeout(refreshTimer);
      disposed = true;
      ++requestGeneration;
      pageController?.abort();
      clearTimeout(searchTimer);
      exportController?.abort();
      document.removeEventListener('mousedown', _modalMousedown);
      document.removeEventListener('click',     _modalClick);
      document.removeEventListener('keydown',   _modalKeydown);
      window.updateModalOpenState?.();
    };

    // Search + filter inputs
    container.querySelector('#search-input').addEventListener('input', scheduleSearch);
    container.querySelector('#filter-department').addEventListener('change', () => {
      populateDepartmentFilters();
      applyFilters();
    });
    container.querySelector('#filter-subdepartment').addEventListener('change', applyFilters);
    container.querySelector('#filter-zone').addEventListener('change', applyFilters);
    container.querySelector('#filter-supplier').addEventListener('change', applyFilters);

    container.querySelector('#low-stock-filter-btn').addEventListener('click', () => {
      showingLowStock = !showingLowStock;
      container.querySelector('#low-stock-filter-btn').textContent =
        showingLowStock ? 'Show all items' : 'Show low stock only';
      applyFilters();
    });

    // Sort dropdown
    container.querySelector('#sort-select').addEventListener('change', e => {
      const [field, dir] = e.target.value.split('|');
      sortField = field; sortDir = dir;
      currentPage = 1;
      return applySortAndRender();
    });

    // Items-per-page
    container.querySelector('#per-page-select').addEventListener('change', e => {
      perPage = Number(e.target.value);
      currentPage = 1;
      return requestPage();
    });

    // Column header click sort
    container.querySelectorAll('th[data-sort]').forEach(th => {
      th.addEventListener('click', () => {
        const f = th.dataset.sort;
        sortDir   = (sortField === f && sortDir === 'asc') ? 'desc' : 'asc';
        sortField = f;
        const sel = container.querySelector('#sort-select');
        if (sel) {
          const opt = `${f}|${sortDir}`;
          if ([...sel.options].some(o => o.value === opt)) sel.value = opt;
        }
        currentPage = 1;
        return applySortAndRender();
      });
    });

    // ── Inline scanner (same pattern as receive / count pages) ──────
    let _invScanHandle = null;

    function _invStopScanner() {
      if (_invScanHandle) { _invScanHandle.stop(); _invScanHandle = null; }
      const panel = container.querySelector('#inv-scanner-panel');
      if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
      const btnScan = container.querySelector('#btn-scan');
      const btnClose = container.querySelector('#btn-scan-close');
      if (btnScan)  btnScan.textContent        = '📷 Scan';
      if (btnClose) btnClose.style.display     = 'none';
    }

    container.querySelector('#btn-scan')?.addEventListener('click', () => {
      if (_invScanHandle) { _invStopScanner(); return; }
      if (typeof window.openInlineScanner !== 'function') { showToast('Scanner not available.', 'error'); return; }
      const panel = container.querySelector('#inv-scanner-panel');
      panel.style.display = '';
      container.querySelector('#btn-scan').textContent           = '⏹ Scanning…';
      container.querySelector('#btn-scan-close').style.display   = '';
      _invScanHandle = window.openInlineScanner(panel, async (item) => {
        _invStopScanner();
        const generation = requestGeneration;
        try {
          const full = allItems.find(i => i.id === item.id) ||
            (await window.DB.getInventoryPage({ itemId: item.id }, { signal: pageController?.signal })).items[0];
          if (!disposed && generation === requestGeneration && full) openDetailModal(full);
        } catch (err) {
          if (!disposed && err.name !== 'AbortError') captureInventoryError('inventory:scanned-item',err,{message:'Could not load scanned item.'});
        }
      });
    });

    container.querySelector('#btn-scan-close')?.addEventListener('click', _invStopScanner);

    // ── Modal inline barcode scanner ─────────────────────────────────
    let _modalScanHandle = null;

    function _stopModalScanner() {
      if (_modalScanHandle) { _modalScanHandle.stop(); _modalScanHandle = null; }
      const panel = container.querySelector('#modal-scan-panel');
      if (panel) { panel.innerHTML = ''; panel.style.display = 'none'; }
      const btn = container.querySelector('#btn-modal-scan');
      if (btn) { btn.textContent = '📷 Scan'; btn.style.background = ''; }
    }

    container.querySelector('#btn-modal-scan').addEventListener('click', () => {
      if (_modalScanHandle) { _stopModalScanner(); return; }
      if (typeof window.openInlineScanner !== 'function') { showToast('Scanner not available.', 'error'); return; }
      const panel = container.querySelector('#modal-scan-panel');
      panel.style.display = '';
      const btn = container.querySelector('#btn-modal-scan');
      btn.textContent = '⏹ Stop';
      btn.style.background = '#fee2e2';
      _modalScanHandle = window.openInlineScanner(panel, async (raw) => {
        _stopModalScanner();
        setFormValue('field-barcode', raw, container);
        try {
          const matches = await window.DB.lookupItems(raw, { exact: true });
          if (disposed || getFormString('field-barcode',container) !== raw) return;
          const existing = matches.find(i => i.id !== getFormString('field-id',container));
          if (existing) showToast(`⚠️ Barcode already used by "${existing.name}" (SKU: ${existing.sku})`, 'warning');
        } catch (err) {
          if (!disposed) captureInventoryError('inventory:barcode-check',err,{ message: 'Could not check barcode duplicates.' });
        }
      }, { rawMode: true });
    });

    // ── Export CSV ─────────────────────────────────────────────────────────────
    let exportController = null;
    container.querySelector('#btn-export').addEventListener('click', async () => {
      if (exportController || disposed) return;
      const button = $C('btn-export');
      button.disabled = true;
      exportController = new AbortController();
      try {
        const filters = { ...pageFilters(), page: 1, perPage: 100 };
        const exported = [];
        let total;
        do {
          const result = await window.DB.getInventoryPage(filters, { signal: exportController.signal });
          if (disposed) return;
          if (total !== undefined && result.total !== total) throw new Error('Inventory changed during export. Please retry.');
          total = result.total;
          exported.push(...result.items);
          filters.page++;
        } while (exported.length < total);
      const headers = ['ID','Name','SKU','Barcode','Department Code','Department','Subdepartment Code','Subdepartment','Supplier','Qty','LowStockAt','RetailPrice','CostPrice','Location','Notes'];
      // Prevent a spreadsheet from interpreting exported inventory text as a formula.
      const csvCell = value => {
        const text = String(value ?? '');
        return /^[\s\u0000-\u001f]*[=+\-@]/.test(text) ? `'${text}` : text;
      };
      const rows = exported.map(item => [
        item.id, item.name, item.sku, item.barcode||'', item.departmentCode || '', item.departmentName || '', item.subdepartmentCode || '', item.subdepartmentName || '', item.supplier||'',
        item._totalQty ?? item.quantity ?? 0, item.lowStockThreshold ?? 10,
        item.retailPrice ?? item.price ?? '', item.costPrice ?? '',
        item.location ? `${item.location.zone||''}${item.location.shelf?' > '+item.location.shelf:''}` : '',
        item.notes || ''
      ].map(v => `"${csvCell(v).replace(/"/g,'""')}"`));
      const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
      downloadCSV(`IGS-inventory-${new Date().toISOString().slice(0,10)}.csv`, csv);
      } catch (err) {
        if (!disposed && err.name !== 'AbortError') captureInventoryError('inventory:export',err,{ message: 'Could not export Inventory.' });
      } finally { exportController = null; button.disabled = false; }
    });

    // ── Import CSV ─────────────────────────────────────────────────────────────
    container.querySelector('#btn-import-trigger')?.addEventListener('click', () => {
      container.querySelector('#btn-import').click();
    });
    container.querySelector('#btn-import')?.addEventListener('change', async e => {
      const file = e.target.files[0]; if (!file) return;
      const trigger = container.querySelector('#btn-import-trigger');
      if (trigger.disabled) return;
      trigger.disabled = true;
      try {
        const siteId = window.IGSSite?.getActiveId?.();
        const [text, catalog] = await Promise.all([file.text(), window.DB.getAllDepartments()]);
        const rows = parseInventoryCsv(text, catalog);
        if (disposed || siteId !== window.IGSSite?.getActiveId?.()) return;
        const result = await window.DB.importCatalog(rows);
        if (disposed) return;
        showToast(`Imported ${result.imported} item${result.imported === 1 ? '' : 's'}.`, 'success');
        await window.IGSDiagnostics.run('inventory:refresh-after-import', refreshAll,
          { message: 'Import saved. Refresh the list to see it.' });
      } catch (err) {
        if (!disposed) showToast(err.message || 'Inventory import could not be confirmed.', 'error');
      } finally {
        trigger.disabled = false;
        e.target.value = '';
      }
    });

    container.querySelector('#item-form').addEventListener('submit', async e => {
      e.preventDefault();
      const editor = container.querySelector('#department-editor');
      if (canManageSettings && editor && editor.hidden === false) {
        showToast('Save or cancel the new department first.', 'warning');
        return;
      }
      const id    = container.querySelector('#field-id').value;  // UUID string or ''
      const isNew = !id;
      const caseQtyRaw      = parseInt(container.querySelector('#field-case-qty').value, 10);
      const pricePerCaseRaw = parseFloat(container.querySelector('#field-price-case').value);
      const costPriceRaw    = parseFloat(container.querySelector('#field-cost-price').value);
      const costPerCaseRaw  = parseFloat(container.querySelector('#field-cost-case').value);
      const initialQty      = parseInt(container.querySelector('#field-quantity').value, 10) || 0;
      const shelfSelect     = container.querySelector('#field-shelf-id');
      const shelfId         = shelfSelect?.value || null;
      const item = {
        name:              container.querySelector('#field-name').value.trim(),
        departmentId:      container.querySelector('#field-department').value,
        subdepartmentId:   container.querySelector('#field-subdepartment').value || null,
        sku:               container.querySelector('#field-sku').value.trim(),
        barcode:           container.querySelector('#field-barcode').value.trim(),
        supplier:          container.querySelector('#field-supplier').value,
        supplierId:        container.querySelector('#field-supplier').selectedOptions[0]?.dataset.id || null,
        price:             Number.isFinite(parseFloat(container.querySelector('#field-price').value)) ? parseFloat(container.querySelector('#field-price').value) : 0,
        retailPrice:       Number.isFinite(parseFloat(container.querySelector('#field-price').value)) ? parseFloat(container.querySelector('#field-price').value) : 0,
        quantity:          initialQty,
        lowStockThreshold: Number.isFinite(parseInt(container.querySelector('#field-threshold').value, 10)) ? parseInt(container.querySelector('#field-threshold').value, 10) : 10,
        location: {
          zone:       container.querySelector('#field-zone').value,
          shelfId,
          shelf:      shelfSelect?.options[shelfSelect.selectedIndex]?.text?.split(' —')[0].trim() || '',
          levelIndex: container.querySelector('#field-level-index')?.value !== '' ? Number(container.querySelector('#field-level-index').value) : null,
        },
        notes: container.querySelector('#field-notes').value.trim(),
      };
      const caseBarcode = container.querySelector('#field-case-barcode').value.trim();
      if (caseBarcode)                                              item.caseBarcode   = caseBarcode;
      if (!isNaN(caseQtyRaw)      && caseQtyRaw > 0)              { item.caseQty = caseQtyRaw; item.caseSize = caseQtyRaw; }
      if (!isNaN(pricePerCaseRaw) && pricePerCaseRaw >= 0)         item.pricePerCase = pricePerCaseRaw;
      if (!isNaN(costPriceRaw)    && costPriceRaw   >= 0)          item.costPrice    = costPriceRaw;
      if (!isNaN(costPerCaseRaw)  && costPerCaseRaw >= 0)          item.costPerCase  = costPerCaseRaw;
      const dcSuggestedRetailRaw   = parseFloat(container.querySelector('#field-dc-suggested-retail')?.value);
      const grossMarginRaw         = parseFloat(container.querySelector('#field-gross-margin')?.value);
      const calcSuggestedRetailRaw = parseFloat(container.querySelector('#field-calc-suggested-retail')?.value);
      if (!isNaN(dcSuggestedRetailRaw)   && dcSuggestedRetailRaw   >= 0) item.dcSuggestedRetail   = dcSuggestedRetailRaw;
      if (!isNaN(grossMarginRaw)         && grossMarginRaw          >= 0) item.grossMargin         = grossMarginRaw;
      if (!isNaN(calcSuggestedRetailRaw) && calcSuggestedRetailRaw >= 0) item.calcSuggestedRetail = calcSuggestedRetailRaw;
      item.retailPriceOverride = !!container.querySelector('#field-retail-price-override')?.checked;
      if (!item.name)     { showToast('Name is required.',     'error'); return; }
      if (!item.sku)      { showToast('SKU is required.',      'error'); return; }
      if (!item.departmentId) { showToast('Department is required.', 'error'); return; }
      if (item.barcode) {
        const bcCheck = validateBarcode(item.barcode);
        if (!bcCheck.valid) { showToast(`Barcode warning: ${bcCheck.reason}`, 'warning'); }
      }
      if (caseBarcode) {
        const cbCheck = validateBarcode(caseBarcode);
        if (!cbCheck.valid) { showToast(`Case barcode warning: ${cbCheck.reason}`, 'warning'); }
      }
      try {
        const form = e.currentTarget;
        if (form._saving) return;
        form._saving = true;
        const button = form.querySelector('button[type="submit"]');
        if (button) button.disabled = true;
        try {
          await window.DB.saveItemWithStock(isNew ? item : { ...item, id, pos_stub: false }, isNew && canReceiveStock ? initialQty : 0, canEditItems ? item.location : undefined);
        } finally {
          form._saving = false;
          if (button) button.disabled = false;
        }
        showToast(isNew ? 'Item added!' : 'Item updated!', 'success');
        closeEditModal();
        await window.IGSDiagnostics.run('inventory:refresh-after-save', refreshAll, { message: 'Item saved, but the list could not refresh.' });
      } catch (err) {
        captureInventoryError('inventory:save-item', err, { message: err?.message?.includes('unique') ? 'SKU already exists.' : 'Error saving item.', extra: { itemId: id } });
      }
    });

    // ── Table row & action button delegation ──────────────────────────────────
    // Single listener on container survives tbody innerHTML replacements.
    container.addEventListener('click', async e => {
      // ── Confirm-OK is handled by its own direct listener above — skip here
      if (e.target.closest('#confirm-ok') || e.target.closest('#confirm-cancel')) return;

      // ── Batch-list buttons (inside #batch-modal-overlay) ──────────────────
      if (e.target.closest('#batch-list')) {
        // IDs are opaque strings; never interpolate them into CSS selectors.
        const batchId =
          e.target.dataset.batchId ||
          e.target.closest('[data-batch-id]')?.dataset.batchId ||
          null;
        if (!batchId) return;

        const row = e.target.closest('tr[data-batch-row]');

        if (e.target.closest('.btn-delete')) {
          showConfirm('Hide this batch from normal views? It will stay in SQLite history.', 'Hide', async () => {
            try {
              await window.DB.deleteBatch(batchId);
              await renderBatchList(activeBatchItemId);
              await refreshAll();
              showToast('Batch hidden.', 'warning');
            } catch (err) {
              captureInventoryError('inventory:delete-batch', err, { message: 'Error deleting batch.', extra: { batchId, itemId: activeBatchItemId } });
            }
          });
          return;
        }
        if (e.target.closest('.btn-transfer-batch')) {
          await openTransferDialog(batchId);
          return;
        }
        if (!row) return;
        if (e.target.closest('.btn-edit-batch')) {
          row.querySelectorAll('.bv-display').forEach(el => el.style.display = 'none');
          row.querySelectorAll('.bv-edit').forEach(el => el.style.display = '');
          row.querySelector('.btn-edit-batch').style.display = 'none';
          row.querySelector('.btn-save-batch').style.display = '';
          row.querySelector('.btn-cancel-batch').style.display = '';
          return;
        }
        if (e.target.closest('.btn-cancel-batch')) {
          row.querySelectorAll('.bv-display').forEach(el => el.style.display = '');
          row.querySelectorAll('.bv-edit').forEach(el => el.style.display = 'none');
          row.querySelector('.btn-edit-batch').style.display = '';
          row.querySelector('.btn-save-batch').style.display = 'none';
          row.querySelector('.btn-cancel-batch').style.display = 'none';
          return;
        }
        if (e.target.closest('.btn-save-batch')) {
          const qty    = parseInt(row.querySelector('.bv-qty')?.value, 10);
          const expiry = row.querySelector('.bv-expiry')?.value || '';
          const note   = row.querySelector('.bv-note')?.value  || '';
          if (isNaN(qty) || qty < 0) { showToast('Invalid quantity.', 'error'); return; }
          try {
            await window.DB.countStock(batchId, qty, Number(row.dataset.expectedQuantity), {
              expiry_date: expiry || null,
              notes: note,
            });
            await renderBatchList(activeBatchItemId);
            await refreshAll();
            showToast('Batch updated.', 'success');
          } catch (err) {
            captureInventoryError('inventory:update-batch', err, { message: 'Error updating batch.', extra: { batchId, itemId: activeBatchItemId } });
          }
          return;
        }
        return;
      }

      // ── Inventory tbody buttons + row clicks ──────────────────────────────
      if (!e.target.closest('#inventory-tbody')) return;

      const btn = e.target.closest('button[data-id]');
      // Keep ID as string — items use UUID strings since db.js v20
      const id = resolveId(btn, e.target);

      if (btn?.classList.contains('btn-edit') && id) {
        const item = allItems.find(i => i.id === id);
        if (item) openEditModal(item);
        return;
      }
      if (btn?.classList.contains('btn-delete') && id) {
        showConfirm('Hide this item from normal views? Its batch history will stay in SQLite for audit history.', 'Hide', async () => {
          try {
            await window.DB.deleteItem(id);
            showToast('Item hidden.', 'warning');
            await refreshAll();
          } catch (err) {
            captureInventoryError('inventory:delete-item', err, { message: 'Error deleting item.', extra: { itemId: id } });
          }
        });
        return;
      }
      if (btn?.classList.contains('btn-batches') && id) {
        await openBatchModal(id);
        return;
      }
      if (btn?.classList.contains('btn-queue-label') && id) {
        const item = allItems.find(i => i.id === id);
        if (item && typeof window.queueLabel === 'function') window.queueLabel(item);
        return;
      }

      // ── Row click → detail modal (only when no action button clicked) ──────
      if (!btn) {
        const row = e.target.closest('tr.inv-row-clickable');
        if (row) {
          const rowId = row.dataset.id;  // UUID string — do NOT coerce to Number
          if (rowId) {
            const item = allItems.find(i => String(i.id) === String(rowId));
            if (item) openDetailModal(item);
          }
        }
      }
    });

    // ── Add batch button ───────────────────────────────────────────────────────
    container.querySelector('#btn-add-batch')?.addEventListener('click', async () => {
      const qty    = parseInt(getFormString('batch-qty', container), 10);
      const expiry = getFormString('batch-expiry',    container);
      const recv   = getFormString('batch-received',  container);
      const note   = getFormString('batch-note',      container);
      if (!activeBatchItemId)           { showToast('No item selected.',    'error'); return; }
      if (isNaN(qty) || qty < 1)        { showToast('Enter a valid quantity.', 'error'); return; }
      try {
        await window.DB.receiveStock({ itemId: activeBatchItemId, quantity: qty, expiryDate: expiry, receivedDate: recv, batchNote: note });
        setFormValue('batch-qty',      '', container);
        setFormValue('batch-expiry',   '', container);
        setFormValue('batch-note',     '', container);
        await renderBatchList(activeBatchItemId);
        await refreshAll();
        showToast('Batch added.', 'success');
      } catch (err) {
        captureInventoryError('inventory:add-batch', err, { message: 'Error adding batch.', extra: { itemId: activeBatchItemId } });
      }
    });

    // ── Initial data load ──────────────────────────────────────────────────────
    await refreshAll();
  }
};
