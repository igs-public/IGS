'use strict';

function renderMapView(canManage, MAP_SVG_W, MAP_SVG_H) {
  return `
    <div class="map-page" id="map-root">

      <div class="map-header">
        <h2 class="page-title" style="margin:0">🗺️ Shelf Map</h2>
        <div class="map-toolbar">
          <div style="position:relative;display:inline-block">
            <input type="search" id="map-search" placeholder="Search shelf, item, SKU, barcode…"
              style="padding:5px 10px;font-size:13px;border:1px solid var(--color-border);
                     border-radius:var(--radius);background:var(--color-surface);
                     color:var(--color-text);width:220px;outline:none" />
            <div id="map-search-results"
              style="display:none;position:absolute;top:calc(100% + 4px);left:0;min-width:280px;
                     background:var(--color-surface);border:1px solid var(--color-border);
                     border-radius:var(--radius);box-shadow:0 4px 16px rgba(0,0,0,.18);
                     z-index:999;max-height:260px;overflow-y:auto"></div>
          </div>
          <select class="map-zone-select" id="map-zone-filter" aria-label="Filter by zone">
            <option value="__all__">All zones</option>
          </select>
          <button class="btn btn-sm btn-outline" id="map-zoom-fit" title="Fit to screen">⊡ Fit</button>
          ${canManage ? `<button class="btn btn-sm btn-outline" id="map-edit-toggle" title="Toggle edit mode">✏️ Edit</button>
          <button class="btn btn-sm btn-primary" id="map-add-btn" title="Add shelf" style="display:none">+ Shelf</button>` : ''}
        </div>
      </div>

      <div class="map-workspace" id="map-workspace">
        <div class="map-canvas-wrap" id="map-canvas-wrap">
          <svg id="map-svg"
               class="map-svg"
               viewBox="0 0 ${MAP_SVG_W} ${MAP_SVG_H}"
               xmlns="http://www.w3.org/2000/svg"
               role="img"
               aria-label="Warehouse shelf map">
            <defs>
              <pattern id="map-grid" width="50" height="50" patternUnits="userSpaceOnUse">
                <path d="M 50 0 L 0 0 0 50" fill="none" stroke="var(--color-border)" stroke-width="0.5" opacity="0.5"/>
              </pattern>
            </defs>
            <!-- Grid background -->
            <rect width="${MAP_SVG_W}" height="${MAP_SVG_H}" fill="url(#map-grid)"/>
            <!-- Shelves group -->
            <g id="map-shelves"></g>
            <!-- Search pin/callout -->
            <g id="map-search-pin" style="display:none" pointer-events="none">
              <polygon id="map-pin-arrow" points="0,0" fill="#f59e0b" />
              <rect id="map-pin-rect" rx="5" fill="#f59e0b" />
              <text id="map-pin-line1" text-anchor="middle" dominant-baseline="middle"
                    font-size="11" font-weight="700" fill="#1a1a1a"></text>
              <text id="map-pin-line2" text-anchor="middle" dominant-baseline="middle"
                    font-size="9" fill="#4a3800"></text>
            </g>
            <!-- Draw ghost -->
            <rect id="map-draw-ghost" class="map-draw-ghost"
                  fill="var(--color-primary)" fill-opacity="0.15"
                  stroke="var(--color-primary)" stroke-width="1.5" stroke-dasharray="5,3"
                  x="0" y="0" width="0" height="0" rx="3"/>
          </svg>
          <!-- Empty state -->
          <div class="map-empty-hint" id="map-empty-hint" style="display:none">
            <div class="map-empty-icon">🗂️</div>
            <p style="font-size:14px;color:var(--color-text-muted);text-align:center;max-width:220px">
              No shelves yet.
            </p>
            ${canManage ? '<button class="btn btn-sm btn-outline" id="map-seed-btn">🌱 Seed sample shelves</button>' : ''}
          </div>
        </div>

      </div>

      <!-- Shelf modal -->
      <div class="map-drawer" id="map-drawer" role="dialog" aria-modal="true" aria-labelledby="map-drawer-title" aria-label="Shelf detail">
        <div class="map-drawer-panel">
          <div class="map-drawer-header">
            <h3 id="map-drawer-title">Select a shelf</h3>
            <button class="map-drawer-close" id="map-drawer-close" aria-label="Close shelf detail">×</button>
          </div>
          <div class="map-drawer-body" id="map-drawer-body">
            <p class="map-drawer-hint">Click a shelf on the map to inspect its contents.</p>
          </div>
        </div>
      </div>

    </div>
  `;
}
