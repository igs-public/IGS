/**
 * map.js — Shelf Map page module
 * Registered as window.IGS_PAGES.map
 *
 * Features:
 *  - SVG floor-plan viewer (zoom + pan)
 *  - Zone filter toolbar
 *  - Click shelf → shelf modal with items
 *  - Edit mode (admin): draw-to-create, drag-to-move, resize
 *  - Add / Edit / Delete shelf modals
 *  - Shelf barcode scan jump (?shelf=id in URL)
 *  - Seed shortcut button when no locations exist
 */

'use strict';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const MAP_SVG_W   = 1000;
const MAP_SVG_H   = 700;
const MAP_MIN_W   = 30;
const MAP_MIN_H   = 20;
const MAP_MIN_ZOOM = 0.4;
const MAP_MAX_ZOOM = 4;

// ---------------------------------------------------------------------------
// Module state  (reset on each init call)
// ---------------------------------------------------------------------------
let _mapLifecycle      = null;
let _mapLoadSerial=0,_mapSearchSerial=0,_mapDrawerSerial=0,_mapDrawerReadSerial=0,_mapDetailSerial=0,_mapSearchTimer=null;
let _mapSearchMatchedLocationIds=new Set();
let _mapAllLocations   = [];
let _mapFilteredLocs   = [];
let _mapLocationSummary = {};
let _mapInventoryCache = { entriesByLocation: Object.create(null) };
let _mapCurrentZone    = '__all__';
let _mapEditMode       = false;
let _mapSelectedId     = null;
let _mapDrawing        = false;
let _mapDragState      = null;   // { type:'move'|'resize', id, ox, oy, sx, sy, sw, sh }
let _mapVB             = { x: 0, y: 0, w: MAP_SVG_W, h: MAP_SVG_H }; // viewBox
let _mapPanState       = null;   // { startX, startY, vbx, vby }
let _mapDrawStart      = null;   // { x, y } in SVG coords

// ---------------------------------------------------------------------------
// Register page
// ---------------------------------------------------------------------------
window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.map = {
  init: async function (container) {
    _mapResetState(container);
    const lifecycle = _mapLifecycle;
    _mapRenderShell(container);
    await _mapLoad();
    if (lifecycle.signal.aborted) return;

    // Auto-open shelf if ?shelf=id or #map?shelf=id
    const params = new URLSearchParams(window.location.search);
    const shelfId = params.get('shelf') ||
      (window.location.hash.includes('?') ?
        new URLSearchParams(window.location.hash.split('?')[1]).get('shelf') : null);
    if (shelfId) {
      const loc = _mapAllLocations.find(l => l.id == shelfId || l.barcode === shelfId);
      if (loc) _mapOpenDrawer(loc.id);
    }
  }
};

// ---------------------------------------------------------------------------
// State reset
// ---------------------------------------------------------------------------
function _mapResetState(container) {
  _mapLifecycle?.abort();
  const lifecycle = new AbortController();
  _mapLifecycle = lifecycle;
  container._pageCleanup = () => {
    lifecycle.abort();clearTimeout(_mapSearchTimer);_mapDrawerSerial++;_mapDetailSerial++;
    for (const id of ['map-item-detail-modal', 'map-add-modal', 'map-edit-modal', 'map-delete-confirm']) {
      if(id==='map-delete-confirm')document.getElementById(id)?.querySelector('.btn.btn-secondary')?.click();
      document.getElementById(id)?.remove();
    }
    _mapAllLocations = [];
    _mapFilteredLocs = [];
    _mapInventoryCache = { entriesByLocation: Object.create(null) };
    _mapLocationSummary = {};
    _mapSearchResults = [];
  };
  _mapAllLocations = [];
  _mapFilteredLocs = [];
  _mapLocationSummary = {};
  _mapInventoryCache = { entriesByLocation: Object.create(null) };
  _mapCurrentZone  = '__all__';
  _mapEditMode     = false;
  _mapSelectedId   = null;
  _mapDrawing      = false;
  _mapDragState    = null;
  _mapPanState     = null;
  _mapDrawStart    = null;
  _mapVB           = { x: 0, y: 0, w: MAP_SVG_W, h: MAP_SVG_H };
  _mapSearchResults        = [];
  _mapSearchQuery = '';
  _mapSearchMatchedLocationIds=new Set();
  _mapSearchHighlightItemId = null;
}

// ---------------------------------------------------------------------------
// Shell HTML
// ---------------------------------------------------------------------------
function _mapRenderShell(container) {
  const canManage = _mapCanManage();
  container.innerHTML = renderMapView(canManage, MAP_SVG_W, MAP_SVG_H);

  _mapBindShellEvents();
}

function _mapCanManage() {
  return window.IGSAuth?.hasPermission?.('settings.manage') === true;
}

function _mapItemImageUrl(item) {
  if (!(item?.imagePath || item?.image_path)) return '';
  const version = item.imageUpdatedAt || item.image_updated_at || item.updatedAt || item.updated_at || '';
  return `/api/items/${encodeURIComponent(item.id)}/image${version ? `?v=${encodeURIComponent(version)}` : ''}`;
}

function _mapNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

// ---------------------------------------------------------------------------
// Load data + render
// ---------------------------------------------------------------------------
async function _mapLoad() {
  const lifecycle=_mapLifecycle,serial=++_mapLoadSerial;
  try {
    const data=await window.DB.getMapSummary();
    if(lifecycle?.signal.aborted||serial!==_mapLoadSerial)return false;
    _mapAllLocations=data.locations;
    _mapLocationSummary=Object.fromEntries(data.locations.map(loc=>[loc.id,loc.summary]));
    _mapInventoryCache={entriesByLocation:Object.create(null)};
    _mapBuildZoneFilter();_mapApplyFilter();_mapRenderShelves();
    if(_mapSearchQuery)_mapApplySearch();
    return true;
  }catch(err){
    if(lifecycle?.signal.aborted||serial!==_mapLoadSerial)return false;
    window.IGSDiagnostics.capture('map:load',err,{toast:false});
    const wrap=document.getElementById('map-canvas-wrap');
    if(wrap&&!_mapAllLocations.length){
      let error=document.getElementById('map-load-error');
      if(!error){error=document.createElement('div');error.id='map-load-error';error.className='map-error';error.style.cssText='position:absolute;inset:20px;display:flex;align-items:center;justify-content:center;gap:12px;background:var(--color-surface);z-index:5';wrap.appendChild(error);}
      error.innerHTML=`Failed to load map data. <button class="btn btn-secondary" id="map-retry">Retry</button>`;
      error.querySelector('#map-retry')?.addEventListener('click',async()=>{if(await _mapLoad())error.remove();});
    }else showToast('Map refresh failed. The previous map is still available.','warning');
    return false;
  }
}
function _mapEntriesForLocation(id){return _mapInventoryCache.entriesByLocation?.[id]||[];}
async function _mapCommit(body,button,after){
  const lifecycle=_mapLifecycle;if(lifecycle?.pending||lifecycle?.signal.aborted)return null;
  lifecycle.pending=true;if(button)button.disabled=true;
  try{const result=await window.DB.mutateMap(body);if(!lifecycle.signal.aborted)await after?.(result,lifecycle);return result;}
  catch(err){if(!lifecycle.signal.aborted){window.IGSDiagnostics.capture('map:save',err,{toast:false});showToast(err.status===409?err.message:!err.status||err.status>=500?'Could not confirm the shelf change. Retry the same values or reload Map to check.':err.message,'warning');}return null;}
  finally{lifecycle.pending=false;if(button&&button.isConnected!==false)button.disabled=false;}
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
let _mapSearchQuery = '';
let _mapSearchResults        = [];    // ranked array of { loc, matchLabel }
let _mapSearchHighlightItemId = null; // item id to highlight inside the drawer after open

function _mapNorm(s){return String(s||'').trim().toLowerCase().replace(/\s+/g,' ');}
function _mapPaintSearch(){
  document.querySelectorAll('#map-shelves .map-shelf-group').forEach(group=>{
    const id=String(group.dataset.id),hit=_mapSearchMatchedLocationIds.has(id),active=String(_mapSelectedId)===id;
    group.style.opacity=_mapSearchQuery?(hit?'1':'0.12'):'';
    const rect=group.querySelector('rect');if(!rect)return;
    const status=_mapLocationSummary[id]?.status;
    rect.setAttribute('stroke',_mapSearchQuery?(hit?'#f59e0b':'var(--color-border)'):active?'var(--color-primary)':status==='critical'?'var(--color-error, #ef4444)':'var(--color-border)');
    rect.setAttribute('stroke-width',_mapSearchQuery?(hit?3:1):active?2.5:1);
  });
}
async function _mapApplySearch(){
  const lifecycle=_mapLifecycle,serial=++_mapSearchSerial,q=_mapNorm(_mapSearchQuery),panel=document.getElementById('map-search-results');
  _mapSearchResults=[];
  if(!q){_mapSearchMatchedLocationIds=new Set();_mapSearchHighlightItemId=null;_mapPaintSearch();_mapClearSearchPin();if(panel)panel.style.display='none';return;}
  try{
    const data=await window.DB.searchMap(q);
    if(lifecycle?.signal.aborted||serial!==_mapSearchSerial)return;
    _mapSearchMatchedLocationIds=new Set(data.locationIds.map(String));
    _mapSearchResults=data.results.map(result=>({...result,loc:_mapAllLocations.find(loc=>String(loc.id)===String(result.locationId))})).filter(result=>result.loc);
    _mapPaintSearch();if(!panel)return;panel.style.display=_mapSelectedId!=null?'none':'block';
    panel.innerHTML=_mapSearchResults.length?_mapSearchResults.map((result,index)=>`<div class="map-search-result-row" data-idx="${index}" style="padding:8px 14px;cursor:pointer;border-bottom:1px solid var(--color-border);font-size:12px;line-height:1.4">
      <div style="font-weight:700">${_esc(result.loc.label)}${result.loc.zone?' ('+_esc(result.loc.zone)+')':''}</div><div style="font-size:11px">${_esc(result.matchLabel)} · ${_mapNumber(result.loc.levels,1)} levels</div></div>`).join(''):'<div style="padding:10px 14px">No matches found</div>';
    panel.querySelectorAll('.map-search-result-row').forEach(row=>row.addEventListener('click',()=>{const result=_mapSearchResults[Number(row.dataset.idx)];if(result&&serial===_mapSearchSerial){_mapJumpToResult(result);panel.style.display='none';}}));
  }catch(err){if(!lifecycle?.signal.aborted&&serial===_mapSearchSerial){window.IGSDiagnostics.capture('map:search',err,{toast:false});if(panel){panel.textContent='Search unavailable. Try again.';panel.style.display=_mapSelectedId!=null?'none':'block';}}}
}

/** Pan to a result, show pin tooltip, open drawer */
function _mapJumpToResult(s) {
  const loc = s.loc;
  if(_mapCurrentZone!=='__all__'&&_mapCurrentZone!==loc.zone){_mapCurrentZone=loc.zone||'__all__';const select=document.getElementById('map-zone-filter');if(select)select.value=_mapCurrentZone;_mapApplyFilter();}
  const cx  = (loc.x || 0) + (loc.w || 60) / 2;
  const cy  = (loc.y || 0) + (loc.h || 40) / 2;
  _mapSetViewBox({ x: cx - _mapVB.w / 2, y: cy - _mapVB.h / 2, w: _mapVB.w, h: _mapVB.h });
  _mapShowSearchPin(loc, s.matchLabel);
  // If match was on an item field, record which item to highlight in the drawer
  _mapSearchHighlightItemId = s.matchedItemId || null;
  _mapOpenDrawer(loc.id);
}

/** Render an SVG callout pin above a shelf */
function _mapShowSearchPin(loc, matchLabel) {
  const pin    = document.getElementById('map-search-pin');
  const arrow  = document.getElementById('map-pin-arrow');
  const box    = document.getElementById('map-pin-rect');
  const line1  = document.getElementById('map-pin-line1');
  const line2  = document.getElementById('map-pin-line2');
  if (!pin) return;

  const shelfCX = (loc.x || 0) + (loc.w || 60) / 2;
  const shelfY  = (loc.y || 0);
  const lvl     = loc.levels || 1;

  const l1 = loc.label;
  const l2 = `${lvl} level${lvl !== 1 ? 's' : ''}  ·  ${matchLabel}`;

  // Measure text roughly: ~6.5px per char for 11px bold, ~5.5px for 9px
  const w = Math.max(Math.max(l1.length, l2.length) * 6 + 20, 80);
  const h = 34;
  const tipH = 8; // arrow height
  const rx   = shelfCX - w / 2;
  const ry   = shelfY - h - tipH - 6; // sit above the shelf

  box.setAttribute('x',      rx);
  box.setAttribute('y',      ry);
  box.setAttribute('width',  w);
  box.setAttribute('height', h);

  // Arrow: small triangle pointing down from center of box bottom
  const ax = shelfCX;
  const ay = ry + h + tipH;
  arrow.setAttribute('points', `${ax - 6},${ry + h} ${ax + 6},${ry + h} ${ax},${ay}`);

  line1.setAttribute('x', shelfCX);
  line1.setAttribute('y', ry + h * 0.35);
  line1.textContent = l1;

  line2.setAttribute('x', shelfCX);
  line2.setAttribute('y', ry + h * 0.72);
  line2.textContent = l2;

  pin.style.display = '';
}

function _mapClearSearchPin() {
  const pin = document.getElementById('map-search-pin');
  if (pin) pin.style.display = 'none';
}

function _mapBuildZoneFilter() {
  const sel = document.getElementById('map-zone-filter');
  if (!sel) return;
  const zones = [...new Set(_mapAllLocations.map(l => l.zone).filter(Boolean))].sort();
  if(_mapCurrentZone!=='__all__'&&!zones.includes(_mapCurrentZone))_mapCurrentZone='__all__';
  // Keep first 'All zones' option, re-add zone options
  while (sel.options.length > 1) sel.remove(1);
  zones.forEach(z => {
    const opt = document.createElement('option');
    opt.value = z;
    opt.textContent = z;
    sel.appendChild(opt);
  });
  sel.value = _mapCurrentZone;
}

function _mapApplyFilter() {
  if (_mapCurrentZone === '__all__') {
    _mapFilteredLocs = _mapAllLocations.slice();
  } else {
    _mapFilteredLocs = _mapAllLocations.filter(l => l.zone === _mapCurrentZone);
  }
}

// ---------------------------------------------------------------------------
// SVG rendering
// ---------------------------------------------------------------------------
function _mapRenderShelves() {
  const g     = document.getElementById('map-shelves');
  const empty = document.getElementById('map-empty-hint');
  if (!g) return;

  g.innerHTML = '';

  if (_mapFilteredLocs.length === 0) {
    if (empty) empty.style.display = 'flex';
    return;
  }
  if (empty) empty.style.display = 'none';

  _mapFilteredLocs.forEach(loc => {
    const summary = _mapLocationSummary[loc.id] || {
      itemCount: 0,
      totalQty: 0,
      lowCount: 0,
      expiringCount: 0,
      status: 'empty',
    };
    const status = summary.status || 'empty';
    const statusColors = {
      empty:    { fill: 'var(--color-surface-2)', stroke: 'var(--color-border)', text: 'var(--color-text-muted)' },
      normal:   { fill: loc.color || 'var(--color-primary-highlight)', stroke: 'var(--color-border)', text: 'var(--color-text)' },
      critical: { fill: 'color-mix(in oklch, var(--color-error, #ef4444) 12%, var(--color-surface))', stroke: 'var(--color-error, #ef4444)', text: 'var(--color-text)' },
    };
    const palette = statusColors[status] || statusColors.normal;
    const grp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    grp.setAttribute('class', `map-shelf-group map-shelf-group--${status}`);
    grp.setAttribute('data-id', loc.id);
    grp.setAttribute('tabindex', '0');
    grp.setAttribute('role', 'button');
    grp.setAttribute('aria-label', `Shelf ${loc.label}, zone ${loc.zone}, ${summary.itemCount} products, quantity ${summary.totalQty}`);

    // Main rect
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', loc.x || 0);
    rect.setAttribute('y', loc.y || 0);
    rect.setAttribute('width',  loc.w || 60);
    rect.setAttribute('height', loc.h || 40);
    rect.setAttribute('rx', 4);
    rect.setAttribute('fill',   palette.fill);
    rect.setAttribute('stroke', _mapSelectedId === loc.id ? 'var(--color-primary)' : palette.stroke);
    rect.setAttribute('stroke-width', _mapSelectedId === loc.id ? 2.5 : 1);

    // Label
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', loc.x + loc.w / 2);
    text.setAttribute('y', loc.y + Math.max(14, loc.h * 0.38));
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'middle');
    text.setAttribute('font-size', Math.max(10, Math.min(14, loc.w / 6)));
    text.setAttribute('font-weight', '700');
    text.setAttribute('fill', palette.text);
    text.setAttribute('pointer-events', 'none');
    text.textContent = loc.label;
    if(text.textContent.length*Number(text.getAttribute('font-size'))*.56>loc.w-8){text.setAttribute('textLength',Math.max(20,loc.w-8));text.setAttribute('lengthAdjust','spacingAndGlyphs');}

    // Level count badge
    const levText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    levText.setAttribute('x', loc.x + loc.w - 4);
    levText.setAttribute('y', loc.y + 10);
    levText.setAttribute('text-anchor', 'end');
    levText.setAttribute('font-size', 8);
    levText.setAttribute('fill', 'var(--color-text-muted)');
    levText.setAttribute('pointer-events', 'none');
    levText.textContent = `${loc.levels || 1}L`;

    const summaryText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    summaryText.setAttribute('x', loc.x + loc.w / 2);
    summaryText.setAttribute('y', loc.y + Math.min(loc.h - 18, Math.max(28, loc.h * 0.62)));
    summaryText.setAttribute('text-anchor', 'middle');
    summaryText.setAttribute('dominant-baseline', 'middle');
    summaryText.setAttribute('font-size', Math.max(8, Math.min(11, loc.w / 8)));
    summaryText.setAttribute('font-weight', '600');
    summaryText.setAttribute('fill', 'var(--color-text-muted)');
    summaryText.setAttribute('pointer-events', 'none');
    summaryText.textContent = summary.itemCount ? `${summary.itemCount} products · Qty ${summary.totalQty}` : 'empty';
    if(summaryText.textContent.length*Number(summaryText.getAttribute('font-size'))*.56>loc.w-8){summaryText.setAttribute('textLength',Math.max(20,loc.w-8));summaryText.setAttribute('lengthAdjust','spacingAndGlyphs');}

    const alertText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    alertText.setAttribute('x', loc.x + loc.w / 2);
    alertText.setAttribute('y', loc.y + loc.h - 7);
    alertText.setAttribute('text-anchor', 'middle');
    alertText.setAttribute('font-size', 8);
    alertText.setAttribute('font-weight', '800');
    alertText.setAttribute('fill', 'var(--color-error, #ef4444)');
    alertText.setAttribute('pointer-events', 'none');
    alertText.textContent = summary.lowCount || summary.expiringCount
      ? `${summary.lowCount ? `${summary.lowCount} low` : ''}${summary.lowCount && summary.expiringCount ? ' · ' : ''}${summary.expiringCount ? `${summary.expiringCount} exp` : ''}`
      : '';

    grp.appendChild(rect);
    grp.appendChild(text);
    grp.appendChild(levText);
    grp.appendChild(summaryText);
    if (alertText.textContent) grp.appendChild(alertText);

    // Resize handle (edit mode only)
    if (_mapEditMode) {
      const handle = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      handle.setAttribute('class', 'map-resize-handle');
      handle.setAttribute('data-resize', loc.id);
      handle.setAttribute('x', loc.x + loc.w - 10);
      handle.setAttribute('y', loc.y + loc.h - 10);
      handle.setAttribute('width',  10);
      handle.setAttribute('height', 10);
      handle.setAttribute('rx', 2);
      handle.setAttribute('fill', 'var(--color-primary)');
      handle.setAttribute('opacity', '0.7');
      grp.appendChild(handle);
    }

    g.appendChild(grp);
  });

  // Re-apply search highlight after re-render (defer so DOM is ready)
  _mapPaintSearch();
}

// ---------------------------------------------------------------------------
// Viewbox helpers (zoom + pan)
// ---------------------------------------------------------------------------
function _mapSetViewBox(vb) {
  _mapVB = vb;
  const svg = document.getElementById('map-svg');
  if (svg) svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
}

function _mapFitView() {
  _mapSetViewBox({ x: 0, y: 0, w: MAP_SVG_W, h: MAP_SVG_H });
}

/** Convert mouse event coords to SVG user-space coords */
function _mapSVGCoords(svg, e) {
  const pt  = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const inv = svg.getScreenCTM().inverse();
  const tp  = pt.matrixTransform(inv);
  return { x: tp.x, y: tp.y };
}

// ---------------------------------------------------------------------------
// Drawer
// ---------------------------------------------------------------------------
function _mapOpenDrawer(locationId) {
  const drawerVersion=++_mapDrawerSerial,lifecycle=_mapLifecycle;_mapDetailSerial++;document.getElementById('map-item-detail-modal')?.remove();
  const results=document.getElementById('map-search-results');if(results)results.style.display='none';
  _mapSelectedId = locationId;
  _mapRenderShelves(); // re-render to show selection highlight

  const drawer = document.getElementById('map-drawer');
  const title  = document.getElementById('map-drawer-title');
  const body   = document.getElementById('map-drawer-body');
  if (!drawer || !title || !body) return;

  const loc = _mapAllLocations.find(l => l.id === locationId);
  if (!loc) return;
  const summary = _mapLocationSummary[locationId] || {
    itemCount: 0,
    placementCount: 0,
    totalQty: 0,
    lowCount: 0,
    expiringCount: 0,
    status: 'empty',
  };

  drawer.classList.add('map-drawer--open');
  title.textContent = `${loc.label}`;

  body.innerHTML = `
    <div class="map-shelf-meta">
      <span>📍 ${_esc(loc.zone || 'No zone')}</span>
      <span>📐 ${loc.w}×${loc.h}</span>
      <span class="map-levels-stepper">
        ${_mapCanManage() ? '<button class="map-levels-btn" id="map-levels-dec" title="Remove level">−</button>' : ''}
        <span id="map-levels-display">🗂️ <strong id="map-levels-val">${loc.levels || 1}</strong> level${(loc.levels || 1) !== 1 ? 's' : ''}</span>
        ${_mapCanManage() ? '<button class="map-levels-btn" id="map-levels-inc" title="Add level">+</button>' : ''}
      </span>
    </div>
    ${loc.barcode ? `<div style="font-size:11px;color:var(--color-text-muted);margin-bottom:10px">🏷️ ${_esc(loc.barcode)}</div>` : ''}
    <div class="map-shelf-stats" aria-label="Shelf inventory summary">
      <div class="map-shelf-stat">
        <span>Products</span>
        <strong>${summary.itemCount}</strong>
      </div>
      <div class="map-shelf-stat">
        <span>Total Qty</span>
        <strong>${summary.totalQty}</strong>
      </div>
      <div class="map-shelf-stat${summary.lowCount ? ' map-shelf-stat--warn' : ''}">
        <span>Low</span>
        <strong>${summary.lowCount}</strong>
      </div>
      <div class="map-shelf-stat${summary.expiringCount ? ' map-shelf-stat--danger' : ''}">
        <span>Expiring</span>
        <strong>${summary.expiringCount}</strong>
      </div>
    </div>
    <div id="map-drawer-items"><div class="map-drawer-empty"><div class="map-drawer-empty-icon">⏳</div><p>Loading items…</p></div></div>
    ${_mapCanManage() && window.IGSAuth?.hasPermission?.('items.edit') ? '<div class="map-assign-panel" style="margin-top:14px;border-top:1px solid var(--color-border);padding-top:14px">' +
      '<div style="font-size:12px;font-weight:700;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">Assign item to shelf</div>' +
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) 76px 76px;gap:6px;align-items:end">' +
      '<label style="font-size:11px;color:var(--color-text-muted)">Item<input type="search" id="map-assign-search" class="form-control" style="display:block;width:100%;margin-top:3px" placeholder="Search item name, SKU or barcode…" /><select id="map-assign-item" class="form-control" style="width:100%;margin-top:3px"><option value="">Select item…</option></select></label>' +
      '<label style="font-size:11px;color:var(--color-text-muted)">Level<select id="map-assign-level" class="form-control" style="width:100%;margin-top:3px"></select></label>' +
      '<label style="font-size:11px;color:var(--color-text-muted)">Qty<input id="map-assign-qty" class="form-control" type="number" min="0" step="any" value="0" style="width:100%;margin-top:3px" /></label>' +
      '</div><button class="btn btn-sm btn-primary" id="map-assign-save" style="margin-top:8px">Assign item</button>' +
      '<span id="map-assign-status" role="status" aria-live="polite" style="margin-left:8px;font-size:12px"></span></div>' : ''}
    ${_mapEditMode ? `
      <div style="display:flex;gap:8px;margin-top:14px;border-top:1px solid var(--color-border);padding-top:14px">
        <button class="btn btn-sm btn-outline" id="map-edit-shelf-btn" data-id="${escHtml(loc.id)}">✏️ Edit shelf</button>
        <button class="btn btn-sm btn-danger"  id="map-del-shelf-btn"  data-id="${escHtml(loc.id)}">🗑 Delete</button>
      </div>` : ''}
  `;

  if (_mapEditMode) {
    document.getElementById('map-edit-shelf-btn')?.addEventListener('click', () => _mapOpenEditModal(loc));
    document.getElementById('map-del-shelf-btn')?.addEventListener('click',  () => _mapConfirmDelete(loc));
  }

  if (_mapCanManage()) {
    const itemSelect = document.getElementById('map-assign-item');
    const levelSelect = document.getElementById('map-assign-level');
    const input=document.getElementById('map-assign-search');let lookup=0,timer;
    input?.addEventListener('input',()=>{
      const serial=++lookup;clearTimeout(timer);const query=input.value.trim();itemSelect.innerHTML='<option value="">Select item…</option>';if(!query)return;
      timer=setTimeout(async()=>{try{const items=await window.DB.lookupItems(query);
        if(lifecycle?.signal.aborted||drawerVersion!==_mapDrawerSerial||serial!==lookup||input.isConnected===false)return;
        items.forEach(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.name||item.sku||item.id;itemSelect.appendChild(option);});
      }catch(err){if(!lifecycle?.signal.aborted&&serial===lookup)window.IGSDiagnostics.capture('map:assignment-search',err,{toast:false});}},180);
    });
    if (levelSelect) {
      for (let i = 0; i < Math.max(1, loc.levels || 1); i++) {
        const option = document.createElement('option');
        option.value = String(i);
        option.textContent = 'L' + (i + 1);
        levelSelect.appendChild(option);
      }
    }
    document.getElementById('map-assign-save')?.addEventListener('click', async () => {
      if(lifecycle?.pending)return;
      const itemId = itemSelect?.value;
      const levelIndex = Number(levelSelect?.value || 0);
      const qty = Number(document.getElementById('map-assign-qty')?.value || 0);
      const status = document.getElementById('map-assign-status');
      if (!itemId) {
        if (status) status.textContent = 'Select an item.';
        return;
      }
      if(!Number.isFinite(qty)||qty<0||!Number.isSafeInteger(levelIndex)){if(status)status.textContent='Enter a valid level and nonnegative quantity.';return;}
      if(status)status.textContent='Saving…';
      const result=await _mapCommit({action:'assign',locationId:loc.id,expectedVersion:loc.version,itemId,levelIndex,qty},document.getElementById('map-assign-save'),async()=>{
        const refreshed=await _mapLoad();
        if(!lifecycle?.signal.aborted&&drawerVersion===_mapDrawerSerial&&String(_mapSelectedId)===String(loc.id)){if(refreshed)_mapOpenDrawer(loc.id);else if(status)status.textContent='Assignment saved. Reload Map to see current details.';showToast(refreshed?'Item assigned to shelf.':'Assignment saved. Refresh Map to reload details.','success');}
      });
      if(!result&&status&&status.isConnected!==false)status.textContent='Could not confirm assignment. Retry or reload Map.';
    });
  }

  // Levels stepper — always visible (not just in edit mode)
  (function() {
    let _levels = loc.levels || 1;
    const valEl  = document.getElementById('map-levels-val');
    const dispEl = document.getElementById('map-levels-display');

    async function _setLevels(n) {
      if (!_mapCanManage()) return;
      n = Math.max(1, Math.min(20, n));
      if (n === _levels) return;
      await _mapCommit({action:'update',locationId:loc.id,expectedVersion:loc.version,shelf:{levels:n}},null,async()=>{
        const refreshed=await _mapLoad();if(!lifecycle?.signal.aborted&&drawerVersion===_mapDrawerSerial&&String(_mapSelectedId)===String(loc.id)){if(refreshed)_mapOpenDrawer(loc.id);showToast('Shelf levels saved.','success');}
      });
    }

    document.getElementById('map-levels-dec')?.addEventListener('click', () => _setLevels(_levels - 1));
    document.getElementById('map-levels-inc')?.addEventListener('click', () => _setLevels(_levels + 1));
  })();

  _mapLoadDrawerItems(locationId);
}

async function _mapLoadDrawerItems(locationId, page) {
  const lifecycle=_mapLifecycle,owner=_mapDrawerSerial,serial=++_mapDrawerReadSerial;
  const el = document.getElementById('map-drawer-items');
  if (!el) return;
  try {
    const loc     = _mapAllLocations.find(l => l.id === locationId);
    const levels  = Math.max(1, loc?.levels || 1);
    const data=await window.DB.getMapShelfItems(locationId,{page:page??1,perPage:25,...(page==null&&_mapSearchHighlightItemId?{focusItemId:_mapSearchHighlightItemId}:{})});
    if(lifecycle?.signal.aborted||owner!==_mapDrawerSerial||serial!==_mapDrawerReadSerial||el.isConnected===false)return;
    const entries=data.entries;_mapInventoryCache.entriesByLocation[locationId]=entries;
    const now     = new Date();

    // Group entries by levelIndex; unassigned items go to last level
    const byLevel = Array.from({ length: levels }, () => []);
    entries.forEach(e => {
      if (!e.item) return;
      const idx = (e.itemLocation.levelIndex != null && e.itemLocation.levelIndex >= 0 && e.itemLocation.levelIndex < levels)
        ? e.itemLocation.levelIndex : levels - 1;
      byLevel[idx].push(e);
    });

    // Build one row per level (top = level 1)
    const levelRows = byLevel.map((items, idx) => {
      const tags = items.length ? items.map(({ itemLocation: il, item, batch }) => {
        const qty      = il.qty ?? (batch?.remaining ?? batch?.openQty ?? '?');
        const minStock = _mapNumber(item.lowStockThreshold,0);
        const isLow    = minStock > 0 && qty <= minStock;
        const expiry   = batch?.expiryDate ? new Date(batch.expiryDate) : null;
        const daysLeft = expiry ? Math.ceil((expiry - now) / 86400000) : null;
        const isExpiry = daysLeft !== null && daysLeft <= 7;
        const mod      = isExpiry ? ' shelf-tag--expiry' : isLow ? ' shelf-tag--low' : '';
        const barcode  = item.barcode || item.sku || '';
        const imageUrl = _mapItemImageUrl(item);
        return `<button class="shelf-tag${mod}" data-item-id="${_esc(item.id)}" title="Open ${_esc(item.name)}" type="button">
          <span class="shelf-tag__thumb">${imageUrl ? `<img src="${_esc(imageUrl)}" alt="" loading="lazy" />` : '<span class="shelf-tag__thumb-placeholder">📦</span>'}</span>
          <span class="shelf-tag__body">
            <span class="shelf-tag__name">${_esc(item.name)}</span>
            ${barcode ? `<span class="shelf-tag__barcode">${_esc(barcode)}</span>` : ''}
            <span class="shelf-tag__meta">
              <span class="shelf-tag__qty${isLow ? ' shelf-tag__qty--low' : ''}"><span class="shelf-tag__qty-label">Qty</span> ${_esc(String(qty))}</span>
              ${isExpiry ? `<span class="shelf-tag__flag shelf-tag__flag--expiry">⚠️ ${daysLeft}d</span>` : ''}
              ${isLow && !isExpiry ? `<span class="shelf-tag__flag shelf-tag__flag--low">↓ low</span>` : ''}
            </span>
          </span>
        </button>`;
      }).join('') : `<span class="shelf-level__empty">${data.total>entries.length?'No items on this page':'empty'}</span>`;

      return `<div class="shelf-level">
        <div class="shelf-level__label">L${idx + 1}</div>
        <div class="shelf-level__board">
          <div class="shelf-level__items">${tags}</div>
          <div class="shelf-level__plank"></div>
        </div>
      </div>`;
    }).join('');

    el.innerHTML = `<div class="shelf-illustration">
      <div class="shelf-frame">
        <div class="shelf-frame__side"></div>
        <div class="shelf-frame__levels">${levelRows}</div>
        <div class="shelf-frame__side"></div>
      </div>
      ${!entries.length ? '<p class="shelf-illustration__hint">No items assigned to this shelf yet.</p>' : ''}
    </div>`;

    el.insertAdjacentHTML('beforeend',`<div style="display:flex;align-items:center;gap:8px;justify-content:center;margin-top:12px"><button id="map-items-prev" class="btn btn-sm btn-outline" ${data.page<=1?'disabled':''}>Previous</button><span id="map-items-page">${data.total?(data.page-1)*data.perPage+1:0}–${Math.min(data.total,data.page*data.perPage)} of ${data.total} placements</span><button id="map-items-next" class="btn btn-sm btn-outline" ${data.page*data.perPage>=data.total?'disabled':''}>Next</button></div>`);
    el.querySelector('#map-items-prev')?.addEventListener('click',()=>_mapLoadDrawerItems(locationId,data.page-1));
    el.querySelector('#map-items-next')?.addEventListener('click',()=>_mapLoadDrawerItems(locationId,data.page+1));

    // Highlight the searched item if one was matched
    if (_mapSearchHighlightItemId) {
      const tag = [...el.querySelectorAll('.shelf-tag')].find(tag => tag.dataset.itemId === String(_mapSearchHighlightItemId));
      if (tag) {
        tag.classList.add('shelf-tag--search-match');
        // Also mark the parent level row
        tag.closest('.shelf-level')?.classList.add('shelf-level--search-match');
        // Scroll into view after a brief paint delay
        tag.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

  } catch (err) {
    if(lifecycle?.signal.aborted||owner!==_mapDrawerSerial||serial!==_mapDrawerReadSerial||el.isConnected===false)return;
    window.IGSDiagnostics.capture("map:action", err, { toast: false });
    el.innerHTML = `<p style="color:var(--color-error);font-size:13px">Failed to load items.</p>`;
  }
}

function _mapCloseDrawer() {
  _mapDrawerSerial++;_mapDetailSerial++;
  _mapSelectedId = null;
  document.getElementById('map-drawer')?.classList.remove('map-drawer--open');
  _mapClearSearchPin();
  _mapRenderShelves();
}

// ---------------------------------------------------------------------------
// Item detail modal (self-contained, no dependency on inventory page)
// ---------------------------------------------------------------------------
async function _mapOpenItemDetail(itemId) {
  const lifecycle = _mapLifecycle,serial=++_mapDetailSerial,shelf=_mapAllLocations.find(loc=>String(loc.id)===String(_mapSelectedId));
  const placement=_mapEntriesForLocation(_mapSelectedId).find(entry=>String(entry.item?.id)===String(itemId))?.itemLocation;
  const existing = document.getElementById('map-item-detail-modal');
  if (existing) existing.remove();

  let item;
  try {
    item = await window.DB.getItemById(itemId);
  } catch (e) {
    window.IGSDiagnostics.capture("map:action", e, { toast: false });
    return;
  }
  if (!item || lifecycle?.signal.aborted || serial!==_mapDetailSerial) return;

  // Fetch batches for expiry / qty info
  let batches = [];
  let batchesUnavailable = false;
  try {
    batches = (await window.DB.getBatchesByItem(itemId)) || [];
  } catch (err) {
    batchesUnavailable = true;
    window.IGSDiagnostics.capture('map:item-batches-load', err, { toast: false, extra: { itemId } });
  }

  if (lifecycle?.signal.aborted || serial!==_mapDetailSerial) return;
  const qty     = _mapNumber(item.on_hand ?? item.onHand,0);
  const isLow   = (item.lowStockThreshold ?? 0) > 0 && qty <= item.lowStockThreshold;
  const loc     = item.location || (shelf?{zone:shelf.zone,shelf:shelf.label,levelIndex:placement?.levelIndex}:{});
  const locStr  = loc.zone && loc.zone !== 'Unassigned'
    ? [loc.zone, loc.shelf, loc.levelIndex != null ? 'L' + (loc.levelIndex + 1) : null].filter(Boolean).join(' → ')
    : 'Unassigned';
  const imageUrl = _mapItemImageUrl(item);

  const rows = [
    ['SKU',          `<code>${_esc(item.sku || '—')}</code>`],
    ['Barcode',      item.barcode     ? `<code>${_esc(item.barcode)}</code>`     : '—'],
    ['Case Barcode', item.caseBarcode ? `<code>${_esc(item.caseBarcode)}</code>` : '—'],
    ['Department',   _esc([[item.departmentCode || item.department_code, item.departmentName || item.department_name].filter(Boolean).join(' '), [item.subdepartmentCode || item.subdepartment_code, item.subdepartmentName || item.subdepartment_name].filter(Boolean).join(' ')].filter(Boolean).join(' / ') || item.category || '—')],
    ['Supplier',     _esc(item.supplier  || '—')],
    ['Price',        item.price != null ? fmtCurrency(item.price) : '—'],
    ['Units / Case', _esc(String(item.caseQty ?? '—'))],
    ['Qty',          `${qty}${isLow ? ' <span style="color:var(--color-error)">⚠️ Low</span>' : ''}`],
    ['Low Stock At', _esc(item.lowStockThreshold ?? 10)],
    ['Location',     _esc(locStr)],
    ['Notes',        item.notes ? `<em>${_esc(item.notes)}</em>` : '—'],
  ];

  const batchRows = batches.length
    ? batches.map(b => {
        const exp = b.expiryDate ? b.expiryDate.slice(0,10) : '—';
        const daysLeft = b.expiryDate ? Math.ceil((new Date(b.expiryDate) - new Date()) / 86400000) : null;
        const flag = daysLeft != null && daysLeft <= 7
          ? `<span style="color:var(--color-error);margin-left:6px">⚠️ ${daysLeft}d</span>` : '';
        return `<tr>
          <td style="padding:4px 8px">${_esc(b.receivedDate?.slice(0,10) || '—')}</td>
          <td style="padding:4px 8px">${_esc(exp)}${flag}</td>
          <td style="padding:4px 8px;text-align:right">${_mapNumber(b.remaining ?? b.openQty ?? b.quantity)}</td>
        </tr>`;
      }).join('')
    : `<tr><td colspan="3" style="padding:8px;color:${batchesUnavailable ? 'var(--color-warning,#d97706)' : 'var(--color-text-muted)'};text-align:center">${batchesUnavailable ? 'Batch details unavailable' : 'No batches'}</td></tr>`;

  const overlay = document.createElement('div');
  overlay.id        = 'map-item-detail-modal';
  overlay.className = 'map-modal-overlay';
  overlay.innerHTML = `
    <div class="map-modal" role="dialog" aria-modal="true" aria-labelledby="map-item-modal-h" style="max-width:480px;width:92vw">
      <div class="map-modal-header">
        <h3 id="map-item-modal-h" style="font-size:15px;font-weight:600">${_esc(item.name)}</h3>
        <button class="map-drawer-close" id="map-item-modal-close" aria-label="Close">×</button>
      </div>
      <div class="map-modal-body" style="padding:0 0 12px">
        <div class="map-item-detail-hero">
          <div class="map-item-detail-image">
            ${imageUrl ? `<img src="${_esc(imageUrl)}" alt="" />` : '<span>📦</span>'}
          </div>
          <div class="map-item-detail-summary">
            <div class="map-item-detail-qty${isLow ? ' map-item-detail-qty--low' : ''}">
              <span>Quantity</span>
              <strong>${qty}</strong>
            </div>
            ${isLow ? '<div class="map-item-detail-alert">Low stock</div>' : ''}
          </div>
        </div>
        <dl style="display:grid;grid-template-columns:auto 1fr;gap:3px 12px;font-size:13px;padding:12px 16px">
          ${rows.map(([l,v]) => `<dt style="color:var(--color-text-muted);white-space:nowrap;padding:3px 0">${l}</dt><dd style="padding:3px 0;word-break:break-word">${v}</dd>`).join('')}
        </dl>
        ${batches.length || batchesUnavailable ? `
        <div style="padding:0 16px">
          <div style="font-size:12px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Batches</div>
          <table style="width:100%;font-size:12px;border-collapse:collapse">
            <thead><tr style="color:var(--color-text-muted);border-bottom:1px solid var(--color-border)">
              <th style="padding:4px 8px;text-align:left;font-weight:500">Received</th>
              <th style="padding:4px 8px;text-align:left;font-weight:500">Expiry</th>
              <th style="padding:4px 8px;text-align:right;font-weight:500">Qty</th>
            </tr></thead>
            <tbody>${batchRows}</tbody>
          </table>
        </div>` : ''}
        <div style="padding:12px 16px 0;display:flex;gap:8px;justify-content:flex-end">
          <button class="btn btn-secondary" id="map-item-modal-close2">Close</button>
          ${window.IGSAuth?.hasPermission?.('items.edit')?'<button class="btn btn-primary" id="map-item-modal-edit">Edit Item</button>':''}
        </div>
      </div>
    </div>`;

  document.body.appendChild(overlay);

  const close = () => {if(serial===_mapDetailSerial)_mapDetailSerial++;overlay.remove();};
  document.getElementById('map-item-modal-close')?.addEventListener('click', close);
  document.getElementById('map-item-modal-close2')?.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  document.getElementById('map-item-modal-edit')?.addEventListener('click', () => {
    close();
    // Store the item id so inventory page can pick it up after init
    window._mapPendingEditItemId = item.id;
    window.location.hash = '#inventory';
  });
}

// ---------------------------------------------------------------------------
// Add / Edit / Delete modals
// ---------------------------------------------------------------------------
function _mapOpenAddModal(prefill) {
  if (!_mapCanManage()) return;
  const existing = document.getElementById('map-add-modal');
  if (existing) existing.remove();

  const pf    = prefill || {};
  const zones = [...new Set(_mapAllLocations.map(l => l.zone).filter(Boolean))].sort();
  const zoneOpts = zones.map(z =>
    `<option value="${_esc(z)}" ${pf.zone === z ? 'selected' : ''}>${_esc(z)}</option>`
  ).join('');

  const overlay = document.createElement('div');
  overlay.className  = 'map-modal-overlay';
  overlay.id         = 'map-add-modal';
  overlay.innerHTML  = `
    <div class="map-modal" role="dialog" aria-modal="true" aria-labelledby="map-modal-title">
      <div class="map-modal-header">
        <h3 id="map-modal-title">Add Shelf</h3>
        <button class="map-drawer-close" id="map-modal-close" aria-label="Close">×</button>
      </div>
      <div class="map-modal-body">
        <div class="form-group">
          <label for="map-modal-label">Label</label>
          <input id="map-modal-label" class="form-control" type="text" value="${_esc(pf.label || '')}" placeholder="e.g. A1" maxlength="20" />
        </div>
        <div class="form-group">
          <label for="map-modal-zone">Zone</label>
          <select id="map-modal-zone" class="form-control">
            <option value="">— select or type below —</option>
            ${zoneOpts}
          </select>
          <input id="map-modal-zone-new" class="form-control" type="text" placeholder="Or type new zone…" style="margin-top:6px" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="map-modal-levels">Levels</label>
            <input id="map-modal-levels" type="number" class="form-control" value="${pf.levels ?? 4}" min="1" max="20" />
          </div>
          <div class="form-group">
            <label for="map-modal-color">Color</label>
            <input id="map-modal-color" type="color" class="form-control" value="${pf.color || '#a5b4fc'}" style="height:38px;padding:2px 4px" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="map-modal-x">X</label>
            <input id="map-modal-x" type="number" class="form-control" value="${pf.x ?? 20}" min="0" max="${MAP_SVG_W}" />
          </div>
          <div class="form-group">
            <label for="map-modal-y">Y</label>
            <input id="map-modal-y" type="number" class="form-control" value="${pf.y ?? 20}" min="0" max="${MAP_SVG_H}" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="map-modal-w">Width</label>
            <input id="map-modal-w" type="number" class="form-control" value="${pf.w ?? 80}" min="${MAP_MIN_W}" />
          </div>
          <div class="form-group">
            <label for="map-modal-h">Height</label>
            <input id="map-modal-h" type="number" class="form-control" value="${pf.h ?? 50}" min="${MAP_MIN_H}" />
          </div>
        </div>
        <div class="form-group">
          <label for="map-modal-barcode">Barcode / Tag</label>
          <input id="map-modal-barcode" class="form-control" type="text" value="${_esc(pf.barcode || '')}" placeholder="e.g. LOC-A1" />
        </div>
        <div class="form-group">
          <label for="map-modal-notes">Notes</label>
          <input id="map-modal-notes" class="form-control" type="text" value="${_esc(pf.notes || '')}" placeholder="Optional notes" />
        </div>
      </div>
      <div class="map-modal-footer">
        <button class="btn btn-outline btn-sm" id="map-modal-cancel">Cancel</button>
        <button class="btn btn-primary btn-sm" id="map-modal-save">Add Shelf</button>
      </div>
    </div>`;

  document.body.appendChild(overlay);
  document.getElementById('map-modal-label')?.focus();

  const close = () => overlay.remove();
  document.getElementById('map-modal-close')?.addEventListener('click', close);
  document.getElementById('map-modal-cancel')?.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  document.getElementById('map-modal-save')?.addEventListener('click', async () => {
    const zoneEl    = document.getElementById('map-modal-zone');
    const zoneNewEl = document.getElementById('map-modal-zone-new');
    const zone      = zoneNewEl.value.trim() || zoneEl.value || 'Unassigned';
    const label     = document.getElementById('map-modal-label').value.trim();
    if (!label) { alert('Please enter a label.'); return; }

    const shelf = {
      label,
      zone,
      x:       +document.getElementById('map-modal-x').value,
      y:       +document.getElementById('map-modal-y').value,
      w:       Math.max(MAP_MIN_W, +document.getElementById('map-modal-w').value),
      h:       Math.max(MAP_MIN_H, +document.getElementById('map-modal-h').value),
      levels:  +document.getElementById('map-modal-levels').value || 4,
      color:   document.getElementById('map-modal-color').value,
      barcode: document.getElementById('map-modal-barcode').value.trim(),
      notes:   document.getElementById('map-modal-notes').value.trim(),
    };

    await _mapCommit({action:'create',shelf},document.getElementById('map-modal-save'),async(_saved,lifecycle)=>{
      close();const refreshed=await _mapLoad();if(!lifecycle.signal.aborted)showToast(refreshed?`Shelf "${label}" added.`:'Shelf added. Refresh Map to reload.','success');
    });
  });
}

function _mapOpenEditModal(loc) {
  if (!_mapCanManage()) return;
  const existing = document.getElementById('map-edit-modal');
  if (existing) existing.remove();

  const zones    = [...new Set(_mapAllLocations.map(l => l.zone).filter(Boolean))].sort();
  const zoneOpts = zones.map(z =>
    `<option value="${_esc(z)}" ${loc.zone === z ? 'selected' : ''}>${_esc(z)}</option>`
  ).join('');

  const overlay = document.createElement('div');
  overlay.className = 'map-modal-overlay';
  overlay.id        = 'map-edit-modal';
  overlay.innerHTML = `
    <div class="map-modal" role="dialog" aria-modal="true" aria-labelledby="map-edit-h">
      <div class="map-modal-header">
        <h3 id="map-edit-h">Edit Shelf — ${_esc(loc.label)}</h3>
        <button class="map-drawer-close" id="map-edit-close" aria-label="Close">×</button>
      </div>
      <div class="map-modal-body">
        <div class="form-group">
          <label for="mpe-label">Label</label>
          <input id="mpe-label" class="form-control" type="text" value="${_esc(loc.label)}" maxlength="20" />
        </div>
        <div class="form-group">
          <label for="mpe-zone">Zone</label>
          <select id="mpe-zone" class="form-control">${zoneOpts}</select>
          <input id="mpe-zone-new" class="form-control" type="text" placeholder="Or type new zone…" style="margin-top:6px" />
        </div>
        <div class="form-row">
          <div class="form-group"><label for="mpe-levels">Levels</label>
            <input id="mpe-levels" type="number" class="form-control" value="${loc.levels || 4}" min="1" max="20" /></div>
          <div class="form-group"><label for="mpe-color">Color</label>
            <input id="mpe-color" type="color" class="form-control" value="${loc.color || '#a5b4fc'}" style="height:38px;padding:2px 4px" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label for="mpe-x">X</label>
            <input id="mpe-x" type="number" class="form-control" value="${loc.x}" min="0" /></div>
          <div class="form-group"><label for="mpe-y">Y</label>
            <input id="mpe-y" type="number" class="form-control" value="${loc.y}" min="0" /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label for="mpe-w">Width</label>
            <input id="mpe-w" type="number" class="form-control" value="${loc.w}" min="${MAP_MIN_W}" /></div>
          <div class="form-group"><label for="mpe-h">Height</label>
            <input id="mpe-h" type="number" class="form-control" value="${loc.h}" min="${MAP_MIN_H}" /></div>
        </div>
        <div class="form-group">
          <label for="mpe-barcode">Barcode / Tag</label>
          <input id="mpe-barcode" class="form-control" type="text" value="${_esc(loc.barcode || '')}" />
        </div>
        <div class="form-group">
          <label for="mpe-notes">Notes</label>
          <input id="mpe-notes" class="form-control" type="text" value="${_esc(loc.notes || '')}" />
        </div>
      </div>
      <div class="map-modal-footer">
        <button class="btn btn-danger btn-sm" id="mpe-delete">🗑 Delete</button>
        <button class="btn btn-outline btn-sm" id="mpe-cancel">Cancel</button>
        <button class="btn btn-primary btn-sm" id="mpe-save">Save</button>
      </div>
    </div>`;

  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  document.getElementById('map-edit-close')?.addEventListener('click', close);
  document.getElementById('mpe-cancel')?.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });

  document.getElementById('mpe-delete')?.addEventListener('click', () => {
    close();
    _mapConfirmDelete(loc);
  });

  document.getElementById('mpe-save')?.addEventListener('click', async () => {
    const zoneEl    = document.getElementById('mpe-zone');
    const zoneNewEl = document.getElementById('mpe-zone-new');
    const zone      = zoneNewEl.value.trim() || zoneEl.value || 'Unassigned';
    const label     = document.getElementById('mpe-label').value.trim();
    if (!label) { alert('Please enter a label.'); return; }

    const updated = {
      ...loc,
      label,
      zone,
      x:       +document.getElementById('mpe-x').value,
      y:       +document.getElementById('mpe-y').value,
      w:       Math.max(MAP_MIN_W, +document.getElementById('mpe-w').value),
      h:       Math.max(MAP_MIN_H, +document.getElementById('mpe-h').value),
      levels:  +document.getElementById('mpe-levels').value || 4,
      color:   document.getElementById('mpe-color').value,
      barcode: document.getElementById('mpe-barcode').value.trim(),
      notes:   document.getElementById('mpe-notes').value.trim(),
    };

    await _mapCommit({action:'update',locationId:loc.id,expectedVersion:loc.version,shelf:updated},document.getElementById('mpe-save'),async(_saved,lifecycle)=>{
      close();_mapCloseDrawer();const refreshed=await _mapLoad();if(!lifecycle.signal.aborted)showToast(refreshed?`Shelf "${label}" updated.`:'Shelf updated. Refresh Map to reload.','success');
    });
  });
}

async function _mapConfirmDelete(loc) {
  if(!_mapCanManage())return;
  const lifecycle=_mapLifecycle;if(lifecycle.pending||lifecycle.confirming)return;
  lifecycle.confirming=true;
  try {
    const answer=confirmModalAsync('Delete Shelf',`Delete shelf "${_esc(loc.label)}"? This also removes all item assignments for this shelf.`);
    const modal=document.querySelector?.('.modal-overlay:last-child');if(modal){modal.id='map-delete-confirm';modal.style.zIndex='400';}
    if(!await answer||lifecycle.signal.aborted)return;
    await _mapCommit({action:'delete',locationId:loc.id,expectedVersion:loc.version},null,async()=>{
      _mapCloseDrawer();const refreshed=await _mapLoad();if(!lifecycle.signal.aborted)showToast(refreshed?`Shelf "${loc.label}" deleted.`:'Shelf deleted. Refresh Map to reload.','success');
    });
  }finally{lifecycle.confirming=false;}
}

// ---------------------------------------------------------------------------
// Edit mode: drag-to-move + resize
// ---------------------------------------------------------------------------
function _mapStartDrag(type, loc, e) {
  if (!_mapCanManage() || _mapLifecycle?.pending) return;
  const svg = document.getElementById('map-svg');
  if (!svg) return;
  const pt  = _mapSVGCoords(svg, e);
  _mapDragState = {
    type,
    id:  loc.id,
    ox:  loc.x,
    oy:  loc.y,
    ow:  loc.w,
    oh:  loc.h,
    sx:  pt.x,
    sy:  pt.y,
  };
}

async function _mapEndDrag() {
  if (!_mapCanManage()) return;
  const lifecycle=_mapLifecycle;
  if (!_mapDragState) return;
  const ds  = _mapDragState;
  _mapDragState = null;
  const loc = _mapAllLocations.find(l => l.id === ds.id);
  if (!loc) return;
  const result=await _mapCommit({action:'update',locationId:loc.id,expectedVersion:loc.version,shelf:{x:loc.x,y:loc.y,w:loc.w,h:loc.h}},null,async saved=>{
    Object.assign(loc,saved.location);showToast('Shelf position saved.','success');
  });
  if(!result&&!lifecycle?.signal.aborted){loc.x=ds.ox;loc.y=ds.oy;loc.w=ds.ow;loc.h=ds.oh;_mapRenderShelves();}
}

// ---------------------------------------------------------------------------
// Event bindings
// ---------------------------------------------------------------------------
function _mapBindShellEvents() {
  const svg      = document.getElementById('map-svg');
  const zoneSel  = document.getElementById('map-zone-filter');
  const fitBtn   = document.getElementById('map-zoom-fit');
  const editBtn  = document.getElementById('map-edit-toggle');
  const addBtn   = document.getElementById('map-add-btn');
  const seedBtn  = document.getElementById('map-seed-btn');
  const closeBtn = document.getElementById('map-drawer-close');
  const drawer   = document.getElementById('map-drawer');

  // Search
  const searchInput = document.getElementById('map-search');
  const resultPanel = document.getElementById('map-search-results');

  searchInput?.addEventListener('input', () => {
    if(_mapSelectedId!=null)_mapCloseDrawer();
    _mapSearchQuery = searchInput.value;_mapSearchSerial++;clearTimeout(_mapSearchTimer);_mapSearchResults=[];
    _mapSearchTimer=setTimeout(_mapApplySearch,180);
  });
  searchInput?.addEventListener('search', () => {
    // fired when user clears via ✕ button
    _mapSearchQuery = '';
    _mapApplySearch();
  });
  searchInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && _mapSearchResults.length > 0) {
      e.preventDefault();
      _mapJumpToResult(_mapSearchResults[0]);
      if (resultPanel) resultPanel.style.display = 'none';
    }
    if (e.key === 'Escape') {
      searchInput.value = '';
      _mapSearchQuery = '';
      _mapApplySearch();
      searchInput.blur();
    }
  });
  // Close dropdown when clicking outside
  document.addEventListener('click', e => {
    if (resultPanel && !searchInput?.contains(e.target) && !resultPanel.contains(e.target)) {
      resultPanel.style.display = 'none';
    }
  }, { signal: _mapLifecycle.signal });

  // Zone filter
  zoneSel?.addEventListener('change', () => {
    _mapCurrentZone = zoneSel.value;
    _mapApplyFilter();
    _mapRenderShelves();
    _mapPaintSearch();
  });

  // Fit button
  fitBtn?.addEventListener('click', _mapFitView);

  // Edit toggle
  editBtn?.addEventListener('click', () => {
    if (!_mapCanManage()) return;
    _mapEditMode = !_mapEditMode;
    editBtn.classList.toggle('btn-primary',  _mapEditMode);
    editBtn.classList.toggle('btn-outline',  !_mapEditMode);
    editBtn.textContent = _mapEditMode ? '✅ Editing' : '✏️ Edit';
    if (addBtn) addBtn.style.display = _mapEditMode ? '' : 'none';
    _mapRenderShelves();
    if (_mapSelectedId) _mapOpenDrawer(_mapSelectedId); // refresh drawer buttons
  });

  // Add shelf button
  addBtn?.addEventListener('click', () => _mapOpenAddModal());

  // Seed button
  seedBtn?.addEventListener('click', async () => {
    if (!_mapCanManage()) return;
    await _mapCommit({action:'seed'},seedBtn,async()=>{const refreshed=await _mapLoad();if(refreshed)showToast('Sample shelves added.','success');});
  });

  // Drawer close
  closeBtn?.addEventListener('click', _mapCloseDrawer);
  drawer?.addEventListener('click', e => {
    if (e.target === drawer) _mapCloseDrawer();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drawer?.classList.contains('map-drawer--open')) _mapCloseDrawer();
  }, { signal: _mapLifecycle.signal });

  // Shelf-tag item click — open self-contained item detail modal
  document.getElementById('map-drawer-body')?.addEventListener('click', e => {
    const btn = e.target.closest('.shelf-tag[data-item-id]');
    if (!btn) return;
    const itemId = btn.dataset.itemId;
    if (itemId) _mapOpenItemDetail(itemId);
  });

  if (!svg) return;

  // ---- SVG mouse events ----

  svg.addEventListener('mousedown', e => {
    const target  = e.target;
    const grp     = target.closest('.map-shelf-group');
    const resizeId = target.dataset?.resize || null;

    // 1. Resize handle (edit mode)
    if (_mapEditMode && resizeId) {
      e.preventDefault();
      const loc = _mapAllLocations.find(l => l.id === resizeId);
      if (loc) _mapStartDrag('resize', loc, e);
      return;
    }

    // 2. Shelf drag (edit mode)
    if (_mapEditMode && grp) {
      e.preventDefault();
      const id  = grp.dataset.id;
      const loc = _mapAllLocations.find(l => l.id === id);
      if (loc) _mapStartDrag('move', loc, e);
      return;
    }

    // 3. Draw-to-create (edit mode, background click)
    if (_mapEditMode && !grp) {
      e.preventDefault();
      _mapDrawing   = true;
      _mapDrawStart = _mapSVGCoords(svg, e);
      return;
    }

    // 4. Pan (view mode, background)
    if (!grp) {
      _mapPanState = {
        startX: e.clientX, startY: e.clientY,
        vbx: _mapVB.x, vby: _mapVB.y,
      };
    }
  });

  svg.addEventListener('mousemove', e => {
    // Drag-to-move
    if (_mapDragState) {
      const pt   = _mapSVGCoords(svg, e);
      const dx   = pt.x - _mapDragState.sx;
      const dy   = pt.y - _mapDragState.sy;
      const loc  = _mapAllLocations.find(l => l.id === _mapDragState.id);
      if (!loc) return;

      if (_mapDragState.type === 'move') {
        loc.x = Math.min(MAP_SVG_W-loc.w,Math.max(0, _mapDragState.ox + dx));
        loc.y = Math.min(MAP_SVG_H-loc.h,Math.max(0, _mapDragState.oy + dy));
      } else {
        loc.w = Math.min(MAP_SVG_W-loc.x,Math.max(MAP_MIN_W, _mapDragState.ow + dx));
        loc.h = Math.min(MAP_SVG_H-loc.y,Math.max(MAP_MIN_H, _mapDragState.oh + dy));
      }
      _mapRenderShelves();
      return;
    }

    // Draw ghost
    if (_mapDrawing && _mapDrawStart) {
      const pt    = _mapSVGCoords(svg, e);
      const ghost = document.getElementById('map-draw-ghost');
      if (!ghost) return;
      const x = Math.min(_mapDrawStart.x, pt.x);
      const y = Math.min(_mapDrawStart.y, pt.y);
      const w = Math.abs(pt.x - _mapDrawStart.x);
      const h = Math.abs(pt.y - _mapDrawStart.y);
      ghost.setAttribute('x', x);
      ghost.setAttribute('y', y);
      ghost.setAttribute('width',  w);
      ghost.setAttribute('height', h);
      return;
    }

    // Pan
    if (_mapPanState) {
      const scaleX = _mapVB.w / svg.clientWidth;
      const scaleY = _mapVB.h / svg.clientHeight;
      const dx     = (e.clientX - _mapPanState.startX) * scaleX;
      const dy     = (e.clientY - _mapPanState.startY) * scaleY;
      _mapSetViewBox({
        ..._mapVB,
        x: _mapPanState.vbx - dx,
        y: _mapPanState.vby - dy,
      });
    }
  });

  svg.addEventListener('mouseup', e => {
    // Finish drag
    if (_mapDragState) {
      _mapEndDrag();
      return;
    }

    // Finish draw-to-create
    if (_mapDrawing && _mapDrawStart) {
      _mapDrawing = false;
      const pt    = _mapSVGCoords(svg, e);
      const ghost = document.getElementById('map-draw-ghost');
      const x = Math.min(_mapDrawStart.x, pt.x);
      const y = Math.min(_mapDrawStart.y, pt.y);
      const w = Math.abs(pt.x - _mapDrawStart.x);
      const h = Math.abs(pt.y - _mapDrawStart.y);
      // Reset ghost
      if (ghost) { ghost.setAttribute('width', 0); ghost.setAttribute('height', 0); }
      _mapDrawStart = null;
      if (w > MAP_MIN_W && h > MAP_MIN_H) {
        _mapOpenAddModal({
          x: Math.round(x), y: Math.round(y),
          w: Math.round(w), h: Math.round(h),
        });
      }
      return;
    }

    _mapPanState = null;

    // Click on shelf (view mode)
    if (!_mapEditMode) {
      const grp = e.target.closest('.map-shelf-group');
      if (grp) {
        _mapOpenDrawer(grp.dataset.id);
      }
      // clicking blank canvas — keep panel visible, just deselect highlight
      else {
        _mapSelectedId = null;
        _mapRenderShelves();
      }
    }
  });

  // Keyboard: shelf click via Enter/Space, Escape deselects
  svg.addEventListener('keydown', e => {
    if (e.key === 'Escape') { _mapSelectedId = null; _mapRenderShelves(); return; }
    if (e.key === 'Enter' || e.key === ' ') {
      const grp = e.target.closest('.map-shelf-group');
      if (grp) { e.preventDefault(); _mapOpenDrawer(grp.dataset.id); }
    }
  });

  // Zoom via scroll wheel
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const factor  = e.deltaY > 0 ? 1.1 : 0.9;
    const newW    = Math.max(MAP_SVG_W / MAP_MAX_ZOOM, Math.min(MAP_SVG_W / MAP_MIN_ZOOM, _mapVB.w * factor));
    const newH    = newW * (MAP_SVG_H / MAP_SVG_W);
    // Zoom toward cursor
    const pt      = _mapSVGCoords(svg, e);
    const rx      = (pt.x - _mapVB.x) / _mapVB.w;
    const ry      = (pt.y - _mapVB.y) / _mapVB.h;
    _mapSetViewBox({
      x: pt.x - rx * newW,
      y: pt.y - ry * newH,
      w: newW,
      h: newH,
    });
  }, { passive: false });

  // Touch: single-finger pan, pinch-zoom
  let _touches = [];
  svg.addEventListener('touchstart', e => {
    _touches = Array.from(e.touches);
    _mapPanState = _touches.length === 1
      ? { startX: _touches[0].clientX, startY: _touches[0].clientY, vbx: _mapVB.x, vby: _mapVB.y }
      : null;
  }, { passive: true });

  svg.addEventListener('touchmove', e => {
    if (e.touches.length === 1 && _mapPanState) {
      const t      = e.touches[0];
      const scaleX = _mapVB.w / svg.clientWidth;
      const scaleY = _mapVB.h / svg.clientHeight;
      const dx     = (t.clientX - _mapPanState.startX) * scaleX;
      const dy     = (t.clientY - _mapPanState.startY) * scaleY;
      _mapSetViewBox({ ..._mapVB, x: _mapPanState.vbx - dx, y: _mapPanState.vby - dy });
    } else if (e.touches.length === 2) {
      const t1 = e.touches[0], t2 = e.touches[1];
      const prev = _touches;
      if (prev.length < 2) return;
      const prevDist = Math.hypot(prev[0].clientX - prev[1].clientX, prev[0].clientY - prev[1].clientY);
      const curDist  = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const factor   = prevDist / curDist;
      const newW     = Math.max(MAP_SVG_W / MAP_MAX_ZOOM, Math.min(MAP_SVG_W / MAP_MIN_ZOOM, _mapVB.w * factor));
      const newH     = newW * (MAP_SVG_H / MAP_SVG_W);
      _mapSetViewBox({ ..._mapVB, w: newW, h: newH });
      _touches = Array.from(e.touches);
    }
  }, { passive: true });

  svg.addEventListener('touchend', e => {
    _mapPanState = null;
    _touches     = Array.from(e.touches);
    // Tap on shelf
    if (e.changedTouches.length === 1 && !_mapEditMode) {
      const el  = document.elementFromPoint(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
      const grp = el?.closest('.map-shelf-group');
      if (grp) _mapOpenDrawer(grp.dataset.id);
    }
  }, { passive: true });
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------
var _esc = escHtml;
