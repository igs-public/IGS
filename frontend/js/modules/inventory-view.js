'use strict';

function renderInventoryView(canViewSales, canManageSettings) {
  return `
      <h2 class="page-title">Inventory</h2>
      <div id="low-stock-banner" class="alert-banner" style="display:none">
        <span id="low-stock-banner-text"></span>
        <button id="low-stock-filter-btn" class="btn btn-sm btn-warning">Show low stock only</button>
      </div>
      <div class="toolbar">
        <input id="search-input" type="search" placeholder="Search name, SKU, barcode…" class="search-input" />
        <select id="filter-department"><option value="">All Departments</option></select>
        <select id="filter-subdepartment"><option value="">All Subdepartments</option></select>
        <select id="filter-zone"><option value="">All Zones</option></select>
        <select id="filter-supplier"><option value="">All Suppliers</option></select>
        <select id="sort-select" title="Sort by">
          <option value="name|asc">Name A→Z</option>
          <option value="name|desc">Name Z→A</option>
          <option value="_totalQty|asc">Stock Low→High</option>
          <option value="_totalQty|desc">Stock High→Low</option>
          <option value="_departmentLabel|asc">Department A→Z</option>
          <option value="sku|asc">SKU A→Z</option>
          <option value="_nearestExpiry|asc">Expiry Soonest</option>
        </select>
        <select id="per-page-select" title="Items per page">
          <option value="10" selected>10 / page</option>
          <option value="25">25 / page</option>
          <option value="50">50 / page</option>
          <option value="100">100 / page</option>
        </select>
        <button id="btn-scan" class="btn btn-secondary">📷 Scan</button>
        <button id="btn-scan-close" class="btn btn-secondary" style="display:none">⏹ Stop Scanner</button>
        <button id="btn-add-item" class="btn btn-primary">+ Add Item</button>
        <button id="btn-export" class="btn btn-secondary">⬇ Export CSV</button>
        <button id="btn-import-trigger" class="btn btn-secondary">⬆ Import CSV</button>
        <input id="btn-import" type="file" accept=".csv" style="display:none" />
      </div>

      <!-- inline scanner panel (hidden until btn-scan clicked) -->
      <div id="inv-scanner-panel" style="display:none;margin-bottom:12px"></div>

      <!-- pagination info bar (top) -->
      <div id="inv-pagination-info" class="inv-pagination-info" style="display:none"></div>

      <div class="table-wrapper">
        <table id="inventory-table" aria-label="Inventory items">
          <thead><tr>
            <th data-sort="name" tabindex="0">Name</th>
            <th data-sort="sku" tabindex="0">SKU / Barcode</th>
            <th>Supplier</th>
            <th data-sort="_departmentLabel" tabindex="0">Department</th>
            <th data-sort="_totalQty" tabindex="0">Qty</th>
            <th data-sort="_nearestExpiry" tabindex="0">Nearest Expiry</th>
            <th>Location</th>
            <th>Actions</th>
          </tr></thead>
          <tbody id="inventory-tbody"><tr><td colspan="8" class="empty-row">Loading…</td></tr></tbody>
        </table>
      </div>

      <!-- pagination bar (bottom) -->
      <div id="inv-pagination" class="inv-pagination" style="display:none"></div>

      <!-- Edit / Add modal -->
      <div id="modal-overlay" class="modal-overlay" style="display:none">
        <div class="modal modal--wide">
          <div class="modal-header"><h3 id="modal-title">Add Item</h3><button id="modal-close" class="modal-close">&times;</button></div>
          <form id="item-form" class="modal-form">
            <input type="hidden" id="field-id" />
            <div class="form-row">
              <div class="form-group"><label>Name *</label><input id="field-name" type="text" required /></div>
              <div class="form-group"><label>SKU *</label><input id="field-sku" type="text" required /></div>
              <div class="form-group">
                <label>Barcode</label>
                <div style="display:flex;gap:6px;align-items:center">
                  <input id="field-barcode" type="text" style="flex:1" />
                  <button type="button" id="btn-modal-scan" title="Scan barcode with camera" style="
                    padding:6px 10px;font-size:12px;border:1px solid #d1d5db;border-radius:6px;
                    background:#f9fafb;cursor:pointer;white-space:nowrap;color:#374151;
                    transition:background 0.15s
                  ">📷 Scan</button>
                </div>
                <div id="modal-scan-panel" style="display:none;margin-top:8px;border-radius:8px;overflow:hidden"></div>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label for="field-department">Department *</label>
                <select id="field-department" required></select>
                <small id="department-hint" hidden></small>
                ${canManageSettings ? `<button type="button" id="new-department" class="btn btn-sm btn-outline" aria-controls="department-editor" aria-expanded="false">+ Add Department</button>` : ''}
              </div>
              <div class="form-group"><label>Subdepartment</label><select id="field-subdepartment"><option value="">None</option></select></div>
              <div class="form-group"><label>Supplier</label><select id="field-supplier"></select></div>
              <div class="form-group"><label>Retail Price/Unit</label><input id="field-price" type="number" min="0" step="0.01" placeholder="0.00" /></div>
            </div>
            ${canManageSettings ? `<fieldset class="location-fieldset" id="department-editor" hidden>
              <legend>New Department</legend>
              <div class="form-row">
                <div class="form-group"><label for="new-department-code">Code</label><input id="new-department-code" maxlength="32"></div>
                <div class="form-group"><label for="new-department-name">Department name</label><input id="new-department-name" maxlength="120"></div>
              </div>
              <p role="alert" id="department-error" hidden></p>
              <button type="button" class="btn btn-primary btn-sm" id="save-department">Save &amp; Select</button>
              <button type="button" class="btn btn-secondary btn-sm" id="cancel-department">Cancel department</button>
            </fieldset>` : ''}
            <div class="form-row">
              <div class="form-group">
                <label>Initial Qty</label>
                <input id="field-quantity" type="number" min="0" />
                <small id="field-quantity-hint" style="color:#6b7280;font-size:11px;margin-top:2px;display:block">Creates an opening batch (no expiry). Edit-mode only updates the item record.</small>
              </div>
              <div class="form-group"><label>Low Stock Threshold</label><input id="field-threshold" type="number" min="0" value="10" /></div>
            </div>
            <div class="form-row">
              <div class="form-group"><label>Zone</label><div id="field-zone-display" style="padding:6px 8px;font-size:13px;color:var(--color-text-muted);border:1px solid var(--color-border);border-radius:var(--radius);background:var(--color-surface-offset)">— set by shelf —</div><input type="hidden" id="field-zone" /></div>
              <div class="form-group"><label>Shelf</label><select id="field-shelf-id"><option value="">— none —</option></select></div>
              <div class="form-group" id="field-level-group" style="display:none"><label>Level</label><select id="field-level-index"><option value="">— none —</option></select></div>
              <div class="form-group"><label>Case Barcode</label><input id="field-case-barcode" type="text" /></div>
            </div>
            <div class="form-row">
              <div class="form-group"><label>Units/Case</label><input id="field-case-qty" type="number" min="1" /></div>
              <div class="form-group"><label>Retail Price/Case</label><input id="field-price-case" type="number" min="0" step="0.01" placeholder="0.00" /></div>
              <div class="form-group"><label>Supplier Cost/Unit</label><input id="field-cost-price" type="number" min="0" step="0.01" placeholder="0.00" /></div>
              <div class="form-group"><label>Supplier Cost/Case</label><input id="field-cost-case" type="number" min="0" step="0.01" placeholder="0.00" /></div>
            </div>
            <!-- Pricing intelligence row -->
            <div class="form-row">
              <div class="form-group">
                <label>DC Suggested Retail</label>
                <input id="field-dc-suggested-retail" type="number" min="0" step="0.01" placeholder="0.00" />
                <small style="color:var(--color-text-muted);font-size:11px">From distributor invoice (Unit_Retail)</small>
              </div>
              <div class="form-group">
                <label>Gross Margin %</label>
                <input id="field-gross-margin" type="number" min="0" max="100" step="0.1" placeholder="0.0" />
                <small style="color:var(--color-text-muted);font-size:11px">DC suggested margin</small>
              </div>
              <div class="form-group">
                <label>Calc. Suggested Retail</label>
                <input id="field-calc-suggested-retail" type="number" min="0" step="0.01" placeholder="0.00" readonly
                  style="background:var(--color-surface-offset);color:var(--color-text-muted);cursor:default" />
                <small style="color:var(--color-text-muted);font-size:11px">Cost ÷ (1 − margin%) — auto-calculated</small>
              </div>
              <div class="form-group" style="justify-content:flex-end;align-items:flex-start;padding-top:22px">
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;font-weight:500">
                  <input type="checkbox" id="field-retail-price-override" style="width:15px;height:15px" />
                  Price manually set<br><span style="color:var(--color-text-muted);font-weight:400">(won't auto-update on import)</span>
                </label>
              </div>
            </div>
            <div class="form-group"><label>Notes</label><textarea id="field-notes" rows="2"></textarea></div>
            <div class="modal-footer"><button type="button" id="btn-cancel" class="btn btn-secondary">Cancel</button><button type="submit" class="btn btn-primary">Save</button></div>
          </form>
        </div>
      </div>

      <!-- Batch modal -->
      <div id="batch-modal-overlay" class="modal-overlay" style="display:none">
        <div class="modal modal--wide">
          <div class="modal-header"><h3 id="batch-modal-title">Batches</h3><button id="batch-modal-close" class="modal-close">&times;</button></div>
          <div class="modal-form">
            <div id="batch-list"></div>
            <details id="batch-history" style="margin:12px 0">
              <summary style="cursor:pointer;font-weight:600">History <span id="batch-history-count" style="color:var(--color-text-muted);font-weight:400"></span></summary>
              <div id="batch-history-list" style="margin-top:8px"></div>
            </details>
            <hr style="margin:12px 0" /><h4 style="margin-bottom:8px">Add Batch</h4>
            <div class="form-row">
              <div class="form-group"><label>Quantity *</label><input id="batch-qty" type="number" min="1" /></div>
              <div class="form-group"><label>Expiry Date</label><input id="batch-expiry" type="date" /></div>
              <div class="form-group"><label>Received Date</label><input id="batch-received" type="date" /></div>
            </div>
            <div class="form-group"><label>Note</label><input id="batch-note" type="text" /></div>
            <div class="modal-footer"><button id="btn-add-batch" class="btn btn-primary">Add Batch</button></div>
          </div>
        </div>
      </div>

      <!-- Item detail modal -->
      <div id="item-detail-overlay" class="modal-overlay" style="display:none">
        <div class="modal modal--wide" style="max-width:700px">
          <div class="modal-header">
            <h3 id="detail-title" style="font-size:17px"></h3>
            <button id="detail-close" class="modal-close">&times;</button>
          </div>
          <div class="item-detail-actions" id="detail-actions"></div>
          <div class="modal-form" id="detail-body" style="display:grid;grid-template-columns:1fr auto;gap:16px;align-items:start">
            <div id="detail-fields"></div>
            <div style="display:flex;flex-direction:column;align-items:center;gap:6px">
              <canvas id="detail-qr" width="100" height="100" style="border:1px solid #e5e7eb;border-radius:6px"></canvas>
              <span id="detail-qr-label" style="font-size:10px;color:#9ca3af;font-family:monospace"></span>
            </div>
          </div>
          ${canViewSales ? `<div style="padding:12px 20px 0;border-top:1px solid var(--color-border)">
            <div style="font-size:11px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Inventory Movement</div>
            <div id="detail-sales-trend"></div>
          </div>` : ''}
        </div>
      </div>

      <!-- Confirm dialog -->
      <div id="confirm-overlay" class="modal-overlay" style="display:none">
        <div class="modal modal--confirm">
          <div class="modal-header"><h3 id="confirm-title">Are you sure?</h3></div>
          <div class="modal-form" id="confirm-body" style="padding:12px 20px 4px"></div>
          <div class="modal-footer">
            <button id="confirm-cancel" class="btn btn-secondary">Cancel</button>
            <button id="confirm-ok"     class="btn btn-danger">Delete</button>
          </div>
        </div>
      </div>`;
}
