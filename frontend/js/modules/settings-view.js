'use strict';

function renderSettingsView() {
  return `
  <section class="section">
    <h2 class="settings-title">Settings</h2><button id="settings-reload-tab" class="btn btn-secondary btn-sm">Reload section</button><p id="settings-status" role="status" aria-live="polite"></p>

    <!-- \u2500\u2500 TAB NAV \u2500\u2500 -->
    <div class="settings-tabs" id="settings-tab-nav">
      <button class="settings-tab active" data-tab="setup">\ud83d\udccb Setup</button>
      <button class="settings-tab" data-tab="branding">Branding</button>
      <button class="settings-tab" data-tab="departments">Departments</button>
      <button class="settings-tab" data-tab="preferences">\u2699\ufe0f Preferences</button>
      <button class="settings-tab" data-tab="printing">\ud83d\udda8\ufe0f Printing</button>
      <button class="settings-tab" data-tab="updates">\ud83d\udce6 Retention</button>
      <button class="settings-tab" data-tab="data">\ud83d\udcbe Data</button>
      <button class="settings-tab" data-tab="users">\ud83d\udc64 Users</button>
      <button class="settings-tab" data-tab="system">\ud83d\udee0\ufe0f System</button>
    </div>

    <!-- ───────────────────────────────────────────────
         TAB 1: Inventory Setup
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-setup">

    <div class="settings-card" id="organization-card">
      <div class="settings-card-header"><span>Organization</span><h2>Company and Sites</h2></div>
      <div style="display:grid;grid-template-columns:minmax(220px,1fr) auto;gap:10px;align-items:end;margin-bottom:16px">
        <div class="form-group" style="margin:0">
          <label for="company-name" style="font-size:12px;font-weight:600">Company name</label>
          <input id="company-name" class="settings-input" maxlength="120" />
        </div>
        <button class="btn btn-primary" id="btn-save-company">Save Company</button>
      </div>
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:8px">
        <strong style="font-size:13px">Stock sites</strong>
        <button class="btn btn-outline btn-sm" id="btn-add-site">Add Site</button>
      </div>
      <div id="site-form-panel" style="display:none;background:var(--color-surface-2);border:1px solid var(--color-border);border-radius:6px;padding:12px;margin-bottom:12px">
        <input id="site-form-id" type="hidden" />
        <div style="display:grid;grid-template-columns:1fr 120px;gap:10px">
          <div class="form-group" style="margin:0"><label for="site-form-name">Site name</label><input id="site-form-name" class="settings-input" maxlength="120" /></div>
          <div class="form-group" style="margin:0"><label for="site-form-code">Code</label><input id="site-form-code" class="settings-input" maxlength="30" /></div>
        </div>
        <div class="form-group" style="margin:10px 0 0"><label for="site-form-address">Address</label><input id="site-form-address" class="settings-input" maxlength="300" /></div>
        <div style="display:flex;gap:8px;margin-top:12px"><button class="btn btn-primary btn-sm" id="btn-save-site">Save Site</button><button class="btn btn-secondary btn-sm" id="btn-cancel-site">Cancel</button></div>
      </div>
      <div id="sites-list" style="display:grid;gap:6px"></div>
    </div>

    <!-- \u2500\u2500 Suppliers (rich table, DB store v16) \u2500\u2500 -->
    <div class="settings-card" id="suppliers-card">
      <div class="settings-card-header">
        <span>\ud83d\ude9a</span><h2>Suppliers</h2>
        <span class="settings-count" id="count-suppliers">0</span>
        <button class="btn btn-primary btn-sm" id="btn-add-supplier" style="margin-left:auto">+ Add Supplier</button>
      </div>

      <!-- Add / Edit inline form -->
      <div id="supplier-form-panel" style="display:none;background:var(--color-surface-2);border:1px solid var(--color-border);border-radius:8px;padding:14px 16px;margin-bottom:14px">
        <input type="hidden" id="supplier-form-id" />
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 14px">
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Supplier Name *</label>
            <input id="supplier-form-name" class="settings-input" placeholder="e.g. DC Sysco" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Contact Name</label>
            <input id="supplier-form-contact" class="settings-input" placeholder="Sales rep name" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Phone</label>
            <input id="supplier-form-phone" class="settings-input" type="tel" placeholder="(555) 000-0000" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Email</label>
            <input id="supplier-form-email" class="settings-input" type="email" placeholder="orders@supplier.com" />
          </div>
          <div class="form-group" style="grid-column:1/-1">
            <label style="font-size:12px;font-weight:600">Notes</label>
            <input id="supplier-form-notes" class="settings-input" placeholder="Account #, delivery days, etc." />
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn btn-primary" id="supplier-form-save">\ud83d\udcbe Save</button>
          <button class="btn btn-secondary" id="supplier-form-cancel">Cancel</button>
        </div>
      </div>

      <!-- Supplier table -->
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:12px"><input id="settings-supplier-search" class="settings-input" placeholder="Search suppliers" aria-label="Search suppliers"><button id="settings-supplier-prev" class="btn btn-secondary btn-sm">Previous</button><span id="settings-supplier-page"></span><button id="settings-supplier-next" class="btn btn-secondary btn-sm">Next</button></div><div id="suppliers-table-wrap" style="overflow-x:auto">
        <table id="suppliers-table" style="width:100%;font-size:13px;border-collapse:collapse">
          <thead>
            <tr style="background:var(--color-surface-offset);text-align:left">
              <th style="padding:8px 10px">Name</th>
              <th style="padding:8px 10px">Contact</th>
              <th style="padding:8px 10px">Phone</th>
              <th style="padding:8px 10px">Email</th>
              <th style="padding:8px 10px">Notes</th>
              <th style="padding:8px 10px;width:90px"></th>
            </tr>
          </thead>
          <tbody id="suppliers-tbody"></tbody>
        </table>
        <p id="suppliers-empty" style="text-align:center;color:var(--color-text-muted);font-size:13px;padding:20px;display:none">No suppliers yet \u2014 click <strong>+ Add Supplier</strong> to get started.</p>
      </div>
    </div>

    <!-- Zones removed — map shelves are now the source of truth for locations -->

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\uddd1\ufe0f</span><h2>Discard Reasons</h2><span class="settings-count" id="count-discardReasons">0</span></div>
      <div class="settings-tags" id="tags-discardReasons"></div>
      <div class="settings-add-row">
        <input type="text" id="input-discardReasons" class="settings-input" placeholder="Add reason\u2026" />
        <button class="btn btn-primary" data-add="discardReasons">Add</button>
      </div>
    </div>

    </div><!-- /tab-setup -->

    <div class="settings-tab-panel" id="tab-branding" style="display:none">
      <div class="settings-card" id="branding-card">
        <div class="settings-card-header"><span>Branding</span><h2>App Identity</h2></div>
        <p class="settings-subtitle">Use one name and logo across the office app, phone view and sign-in screen.</p>
        <div class="branding-layout">
          <div class="branding-preview" aria-live="polite">
            <img id="branding-logo-preview" src="/icons/icon-192.png" alt="IGS Inventory preview" />
            <div>
              <strong id="branding-name-preview">IGS Inventory</strong>
              <span>Runtime app branding</span>
            </div>
          </div>
          <div class="branding-fields">
            <div class="form-group" style="margin:0">
              <label for="branding-display-name">Display name</label>
              <input id="branding-display-name" class="settings-input" maxlength="80" autocomplete="organization" />
            </div>
            <div class="form-group" style="margin:0">
              <label for="branding-logo-file">Logo</label>
              <input id="branding-logo-file" type="file" accept="image/png,image/jpeg,image/webp" />
              <span class="branding-help">PNG, JPEG, or WebP. The app stores a sanitized copy up to 512 px.</span>
            </div>
          </div>
        </div>
        <div class="branding-actions">
          <button class="btn btn-primary" id="btn-save-branding">Save Branding</button>
          <button class="btn btn-secondary" id="btn-remove-branding-logo">Remove Logo</button>
        </div>
      </div>
    </div><!-- /tab-branding -->

    <div class="settings-tab-panel" id="tab-departments" style="display:none">
      <div class="settings-card">
        <div class="settings-card-header"><span>Departments</span><h2>Departments</h2><button class="btn btn-primary btn-sm" id="btn-new-department" style="margin-left:auto">Add Department</button></div>
        <p class="settings-subtitle">Each Department has a globally unique code. Select one to manage its Subdepartments below.</p>
        <div id="department-form-panel" class="settings-editor-panel" style="display:none">
          <input type="hidden" id="department-form-id" />
          <div class="settings-editor-fields">
            <div class="form-group" style="margin:0"><label for="department-form-code">Code</label><input id="department-form-code" class="settings-input" maxlength="32" placeholder="900" /></div>
            <div class="form-group" style="margin:0"><label for="department-form-name">Name</label><input id="department-form-name" class="settings-input" maxlength="120" placeholder="Seasonal" /></div>
          </div>
          <div class="settings-editor-actions"><button class="btn btn-primary btn-sm" id="btn-save-department">Save Department</button><button class="btn btn-secondary btn-sm" id="btn-cancel-department">Cancel</button></div>
        </div>
        <div class="table-wrapper"><table><thead><tr><th>Code</th><th>Name</th><th class="settings-actions-col">Actions</th></tr></thead><tbody id="departments-tbody"></tbody></table></div>
      </div>
      <div class="settings-card">
        <div class="settings-card-header"><span>Subdepartments</span><h2>Subdepartments</h2><button class="btn btn-primary btn-sm" id="btn-new-subdepartment" style="margin-left:auto" disabled>Add Subdepartment</button></div>
        <p id="subdepartment-parent-label" class="settings-subtitle">Select a Department above.</p>
        <div id="subdepartment-form-panel" class="settings-editor-panel" style="display:none">
          <input type="hidden" id="subdepartment-form-id" />
          <div class="settings-editor-fields">
            <div class="form-group" style="margin:0"><label for="subdepartment-form-code">Code</label><input id="subdepartment-form-code" class="settings-input" maxlength="32" placeholder="901" /></div>
            <div class="form-group" style="margin:0"><label for="subdepartment-form-name">Name</label><input id="subdepartment-form-name" class="settings-input" maxlength="120" placeholder="Holiday" /></div>
          </div>
          <div class="settings-editor-actions"><button class="btn btn-primary btn-sm" id="btn-save-subdepartment">Save Subdepartment</button><button class="btn btn-secondary btn-sm" id="btn-cancel-subdepartment">Cancel</button></div>
        </div>
        <div class="table-wrapper"><table><thead><tr><th>Code</th><th>Name</th><th class="settings-actions-col">Actions</th></tr></thead><tbody id="subdepartments-tbody"></tbody></table></div>
      </div>
    </div><!-- /tab-departments -->

    <!-- ───────────────────────────────────────────────
         TAB 2: Preferences
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-preferences" style="display:none">

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83c\udf19</span><h2>Appearance</h2></div>
      <div class="theme-toggle">
        <label class="theme-toggle__label" for="pref-dark-mode">Appearance</label>
        <select id="pref-dark-mode"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-header"><span>\u23f0</span><h2>Timers</h2></div>
      <div class="form-group" style="max-width:280px">
        <label for="pref-expiry-threshold">Warn when items expire within (days)</label>
        <input type="number" id="pref-expiry-threshold" min="1" max="365" placeholder="7" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
      </div>
      <div class="form-group" style="max-width:280px;margin-top:12px">
        <label for="pref-idle-timeout">Sign out after inactivity (minutes)</label>
        <input type="number" id="pref-idle-timeout" min="1" max="120" placeholder="5" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
      </div>
      <div style="margin-top:12px">
        <button id="btn-save-prefs" class="btn btn-primary">Save Preferences</button>
      </div>
    </div>


    </div><!-- /tab-preferences -->

    <!-- ───────────────────────────────────────────────
         TAB 3: Printing
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-printing" style="display:none">

    <!-- \u2500\u2500 Label Size \u2500\u2500 -->
    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udda8\ufe0f</span><h2>Label Size</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">Set the physical dimensions of printed labels in millimetres. These match the label stock loaded in your printer. The preview in the Queue Label modal updates immediately.</p>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px">
        <div class="form-group">
          <label for="pref-label-width">Width (mm)</label>
          <input type="number" id="pref-label-width" min="10" max="200" step="0.5" placeholder="57"
            style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Default: 57 mm</small>
        </div>
        <div class="form-group">
          <label for="pref-label-height">Height (mm)</label>
          <input type="number" id="pref-label-height" min="10" max="200" step="0.5" placeholder="32"
            style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Default: 32 mm</small>
        </div>
      </div>

      <!-- Live size preview tile -->
      <div style="margin-bottom:16px">
        <div style="font-size:11px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Preview</div>
        <div style="display:flex;align-items:flex-end;gap:12px">
          <div id="label-size-preview" style="
            background:#fff;
            border:1px solid var(--color-border);
            border-radius:4px;
            transition:width .2s,height .2s;
            flex-shrink:0;
          "></div>
          <div id="label-size-dims" style="font-size:13px;color:var(--color-text-muted)">57 mm \u00d7 32 mm</div>
        </div>
      </div>

      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button id="btn-save-label-size" class="btn btn-primary">\ud83d\udcbe Save Label Size</button>
        <button id="btn-reset-label-size" class="btn btn-secondary" style="font-size:12px">Reset to 57 \u00d7 32 mm</button>
      </div>
    </div>

    <!-- \u2500\u2500 Barcode Format \u2500\u2500 -->
    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udcca</span><h2>Barcode Format</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">
        Choose the barcode symbology used when printing labels. This affects both the label preview and the print queue.
        CODE128 works for any alphanumeric value and is the safest default.
        EAN/UPC formats require exact digit lengths (EAN-13 = 13 digits, EAN-8 = 8, UPC-A = 12, UPC-E = 6\u20137).
        If a barcode value doesn't match the selected format, the label will fall back to CODE128 automatically.
      </p>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:16px" id="barcode-format-options">

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="CODE128" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">CODE128</div>
            <div style="font-size:12px;color:var(--color-text-muted)">Any alphanumeric string. Best for internal SKUs and IGS item codes. <strong>Recommended default.</strong></div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="EAN13" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">EAN-13</div>
            <div style="font-size:12px;color:var(--color-text-muted)">13-digit retail barcodes. Standard for most European and international products.</div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="EAN8" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">EAN-8</div>
            <div style="font-size:12px;color:var(--color-text-muted)">8-digit compact retail barcode. Used on small packaging where space is limited.</div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="UPC" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">UPC-A</div>
            <div style="font-size:12px;color:var(--color-text-muted)">12-digit barcodes. Standard for North American retail products.</div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="UPC_E" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">UPC-E</div>
            <div style="font-size:12px;color:var(--color-text-muted)">Compressed 6\u20137 digit UPC. Used on small packages in North America.</div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="ITF14" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">ITF-14</div>
            <div style="font-size:12px;color:var(--color-text-muted)">14-digit shipping / case barcode. Used on outer cartons and pallets (GS1-128 compatible).</div>
          </div>
        </label>

        <label class="bc-format-option" style="display:flex;align-items:flex-start;gap:10px;padding:12px 14px;border:1.5px solid var(--color-border);border-radius:8px;cursor:pointer;transition:border-color .15s">
          <input type="radio" name="barcodeFormat" value="CODE39" style="margin-top:2px;accent-color:var(--color-primary)" />
          <div>
            <div style="font-weight:600;font-size:13px">CODE39</div>
            <div style="font-size:12px;color:var(--color-text-muted)">Uppercase letters, digits, and a few symbols. Common in logistics, automotive, and healthcare.</div>
          </div>
        </label>

      </div>

      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button id="btn-save-barcode-format" class="btn btn-primary">\ud83d\udcbe Save Barcode Format</button>
        <span id="barcode-format-status" style="font-size:13px;color:var(--color-text-muted)"></span>
      </div>
    </div>

    <!-- \u2500\u2500 Label Fields \u2500\u2500 -->
    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83c\udff7\ufe0f</span><h2>Label Fields</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">Choose which fields appear on printed labels. Changes take effect immediately in the label preview.</p>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:16px">
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-name"     class="label-field-toggle" data-field="name"     style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">Item Name</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-sku"      class="label-field-toggle" data-field="sku"      style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">SKU</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-price"    class="label-field-toggle" data-field="price"    style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">Price</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-barcode"  class="label-field-toggle" data-field="barcode"  style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">Barcode</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-qr"       class="label-field-toggle" data-field="qr"       style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">QR Code</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-location" class="label-field-toggle" data-field="location" style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">Location</span>
        </label>
        <label style="display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--color-bg);border-radius:8px;cursor:pointer">
          <input type="checkbox" id="lf-caseqty"  class="label-field-toggle" data-field="caseQty"  style="width:16px;height:16px;accent-color:var(--color-primary)" />
          <span style="font-size:13px;font-weight:500">Case Qty</span>
        </label>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <button id="btn-save-label-fields" class="btn btn-primary">\ud83d\udcbe Save Label Fields</button>
        <button id="btn-reset-label-fields" class="btn btn-secondary" style="font-size:12px">Reset to Defaults</button>
        <span id="label-fields-status" style="font-size:13px;color:var(--color-text-muted)"></span>
      </div>
    </div>

    </div><!-- /tab-printing -->

    <!-- ───────────────────────────────────────────────
         TAB 4: Retention
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-updates" style="display:none">

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udce6</span><h2>Log Retention</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 14px">Save age thresholds for reviewing older records. All history stays in SQLite; this review does not move or delete records.</p>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
        <div class="form-group">
          <label for="ret-stockLog">Stock Activity (days)</label>
          <input type="number" id="ret-stockLog" min="7" max="3650" placeholder="90" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Leave blank = no age threshold</small>
        </div>
        <div class="form-group">
          <label for="ret-discards">Discards (days)</label>
          <input type="number" id="ret-discards" min="7" max="3650" placeholder="365" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Leave blank = no age threshold</small>
        </div>
        <div class="form-group">
          <label for="ret-consumption">Usage / Consumption (days)</label>
          <input type="number" id="ret-consumption" min="7" max="3650" placeholder="180" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Leave blank = no age threshold</small>
        </div>
        <div class="form-group">
          <label for="ret-syncLog">Sync Log (days)</label>
          <input type="number" id="ret-syncLog" min="7" max="3650" placeholder="30" style="padding:7px 9px;border:1px solid var(--color-border);border-radius:6px;font-size:13px;background:var(--color-bg);width:100%" />
          <small style="color:var(--color-text-muted);font-size:11px">Leave blank = no age threshold</small>
        </div>
      </div>
      <div style="margin-top:14px">
        <button id="btn-save-retention" class="btn btn-primary">Save Retention Settings</button>
      </div>
    </div>

    </div><!-- /tab-updates -->

    <!-- ───────────────────────────────────────────────
         TAB 5: Data
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-data" style="display:none">

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udcbe</span><h2>Backup &amp; Restore</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">Import operational JSON to merge records by ID. Restoring a full recovery backup (JSON or encrypted .igsbackup) replaces inventory, history, settings and accounts.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button id="btn-export-data" class="btn btn-primary">\u2b07\ufe0f Export Data</button>
        <button id="btn-import-data" class="btn btn-secondary">\u2b06\ufe0f Import Data</button>
      </div>
      <input type="file" id="import-file-input" accept=".igsbackup,.json,application/json" style="display:none" />
      <div id="import-status" style="margin-top:10px;font-size:13px;color:var(--color-text-muted)"></div>
      <div id="import-progress-wrap" style="display:none;margin-top:10px">
        <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--color-text-muted);margin-bottom:4px">
          <span id="import-progress-label">Importing\u2026</span>
          <span id="import-progress-pct">0%</span>
        </div>
        <div style="background:var(--color-surface-offset);border-radius:var(--radius-full);height:6px;overflow:hidden">
          <div id="import-progress-bar" style="height:100%;width:0%;background:var(--color-primary);border-radius:var(--radius-full);transition:width 0.2s ease"></div>
        </div>
      </div>
      <div id="import-busy-overlay" hidden style="position:fixed;inset:0;z-index:10000;background:rgba(17,24,39,.42);display:none;align-items:center;justify-content:center;padding:24px">
        <div style="width:min(420px,100%);background:var(--color-surface);border:1px solid var(--color-border);border-radius:8px;box-shadow:0 24px 80px rgba(17,24,39,.28);padding:24px;text-align:center">
          <div style="width:42px;height:42px;margin:0 auto 16px;border:4px solid var(--color-surface-offset);border-top-color:var(--color-primary);border-radius:50%;animation:igsImportSpin .9s linear infinite"></div>
          <h3 style="margin:0 0 8px;font-size:18px;color:var(--color-text)">Importing backup</h3>
          <p id="import-busy-message" style="margin:0;color:var(--color-text-muted);font-size:14px;line-height:1.45">Preparing import...</p>
          <p style="margin:14px 0 0;color:var(--color-text-muted);font-size:12px">Keep this window open. Large backups can take a few minutes.</p>
        </div>
      </div>
      <style>@keyframes igsImportSpin{to{transform:rotate(360deg)}}</style>
    </div>

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udee0\ufe0f</span><h2>System &amp; Error Logs</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">Review and export internal diagnostic logs. Useful for debugging app errors, server events, phone activity, sync events, and slow operations.</p>
      <div id="system-log-summary" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:14px"></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end;margin-bottom:12px">
        <div style="min-width:180px">
          <label for="system-log-store" style="display:block;font-size:12px;font-weight:700;color:var(--color-text-muted);margin-bottom:4px">Log Type</label>
          <select id="system-log-store" class="input-select" style="width:100%">
            <option value="serverLogs">Server &amp; Phone</option>
            <option value="errorLog">Errors</option>
            <option value="syncEventLog">Sync Events</option>
            <option value="perfLog">Performance</option>
          </select>
        </div>
        <button id="btn-refresh-system-logs" class="btn btn-secondary">Refresh Logs</button>
        <button id="btn-export-system-logs" class="btn btn-secondary">\ud83d\udee0\ufe0f Export System Logs</button>
      </div>
      <div id="system-logs-status" style="margin-top:10px;font-size:13px;color:var(--color-text-muted)"></div>
      <div id="system-log-list" style="margin-top:12px;max-height:320px;overflow:auto;border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface)"></div>
    </div>

      <div class="settings-card" id="server-backups" hidden>
        <div class="settings-card-header"><h2>Server backups</h2></div>
        <p>Verify runs a trial restore with the current backup password. Live data stays unchanged.</p>
        <button class="btn btn-secondary" id="check-db">Check SQLite and optimize</button>
        <button class="btn btn-secondary" id="refresh-backups">Refresh backups</button>
        <p id="maintenance-result" role="status"></p>
        <div id="backup-list"></div>
      </div>
    </div><!-- /tab-data -->

    <!-- ───────────────────────────────────────────────
         TAB 6: Users
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-users" style="display:none">

    <div class="settings-card" id="users-card">
      <div class="settings-card-header">
        <span>\ud83d\udc64</span><h2>Users &amp; Permissions</h2>
        <span class="settings-count" id="count-users">0</span>
        <button class="btn btn-primary btn-sm" id="btn-add-user" style="margin-left:auto">+ Add User</button>
      </div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 14px">Create user accounts, assign roles, and fine tune permissions. Removing a user deactivates the account instead of erasing history.</p>

      <div id="user-form-panel" style="display:none;background:var(--color-surface-2);border:1px solid var(--color-border);border-radius:8px;padding:14px 16px;margin-bottom:14px">
        <input type="hidden" id="user-form-id" />
        <h3 id="user-form-title" style="margin:0 0 12px;font-size:15px">Add User</h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px 14px">
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Username *</label>
            <input id="user-form-username" class="settings-input" autocomplete="off" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Display Name</label>
            <input id="user-form-display" class="settings-input" autocomplete="off" />
          </div>
          <div class="form-group" id="user-form-password-wrap">
            <label style="font-size:12px;font-weight:600">Password *</label>
            <input id="user-form-password" class="settings-input" type="password" autocomplete="new-password" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Role</label>
            <select id="user-form-role" class="settings-input">
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
              <option value="worker">Worker</option>
              <option value="viewer">Viewer</option>
            </select>
          </div>
          <label style="display:flex;align-items:center;gap:8px;padding-top:22px">
            <input id="user-form-active" type="checkbox" checked />
            <span style="font-size:13px;font-weight:600">Active</span>
          </label>
        </div>
        <div style="margin-top:14px">
          <div style="font-size:11px;font-weight:700;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Permissions</div>
          <div id="user-form-permissions" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px"></div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn btn-primary" id="user-form-save">\ud83d\udcbe Save User</button>
          <button class="btn btn-secondary" id="user-form-cancel">Cancel</button>
        </div>
      </div>

      <div id="user-password-panel" style="display:none;background:var(--color-surface-2);border:1px solid var(--color-border);border-radius:8px;padding:14px 16px;margin-bottom:14px">
        <input type="hidden" id="user-password-id" />
        <h3 id="user-password-title" style="margin:0 0 12px;font-size:15px">Reset Password</h3>
        <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 12px">Set a new password for this user. The current password is not shown or required.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px 14px">
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">New Password *</label>
            <input id="user-password-new" class="settings-input" type="password" autocomplete="new-password" />
          </div>
          <div class="form-group">
            <label style="font-size:12px;font-weight:600">Confirm Password *</label>
            <input id="user-password-confirm" class="settings-input" type="password" autocomplete="new-password" />
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn btn-primary" id="user-password-save">Reset Password</button>
          <button class="btn btn-secondary" id="user-password-cancel">Cancel</button>
        </div>
      </div>

      <div id="users-table-wrap" style="overflow-x:auto">
        <table id="users-table" style="width:100%;font-size:13px;border-collapse:collapse">
          <thead>
            <tr style="background:var(--color-surface-offset);text-align:left">
              <th style="padding:8px 10px">User</th>
              <th style="padding:8px 10px">Role</th>
              <th style="padding:8px 10px">Status</th>
              <th style="padding:8px 10px">Custom Permissions</th>
              <th style="padding:8px 10px">Last Login</th>
              <th style="padding:8px 10px;width:220px"></th>
            </tr>
          </thead>
          <tbody id="users-tbody"></tbody>
        </table>
        <p id="users-empty" style="text-align:center;color:var(--color-text-muted);font-size:13px;padding:20px;display:none">No users yet.</p>
      </div>
    </div>

    </div><!-- /tab-users -->

    <!-- ───────────────────────────────────────────────
         TAB 7: System (Sync + Diagnostics)
    ─────────────────────────────────────────────── -->
    <div class="settings-tab-panel" id="tab-system" style="display:none">

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udcf1</span><h2>Phone Access</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">Scan this QR code from a phone on the same Wi-Fi network to open the mobile inventory page.</p>
      <div style="display:grid;grid-template-columns:190px minmax(0,1fr);gap:18px;align-items:start">
        <div style="background:#fff;border:1px solid var(--color-border);border-radius:8px;padding:12px;width:178px;min-height:178px;display:flex;align-items:center;justify-content:center">
          <canvas id="settings-phone-qr" width="154" height="154" aria-label="Phone access QR code"></canvas>
        </div>
        <div style="min-width:0">
          <div style="font-size:11px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px">Phone URL</div>
          <div id="settings-phone-url" style="font-size:13px;font-family:monospace;word-break:break-all;background:var(--color-bg);border:1px solid var(--color-border);border-radius:6px;padding:9px 10px;margin-bottom:10px">Loading...</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-secondary" id="btn-copy-phone-url">Copy URL</button>
            <button class="btn btn-secondary" id="btn-open-phone-url">Open</button>
            <button class="btn btn-secondary" id="btn-refresh-phone-qr">Refresh</button>
          </div>
          <div id="settings-phone-status" style="font-size:12px;color:var(--color-text-muted);margin-top:10px"></div>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-header"><span>Security</span><h2>Security Status</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 14px">Configuration checks only. Secret values are never shown here.</p>
      <div id="security-status" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px"></div>
      <div id="security-status-note" style="font-size:12px;color:var(--color-text-muted);margin-top:10px"></div>
    </div>

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udd04</span><h2>Server connection</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 16px">The office and phone apps share one inventory through the same API. Both need a connection to the server.</p>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px">
        <div style="background:var(--color-bg);border-radius:8px;padding:12px 14px">
          <div style="font-size:11px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">SQLite Source</div>
          <div style="font-size:13px;font-weight:600;color:var(--color-text)">Local server</div>
        </div>
        <div style="background:var(--color-bg);border-radius:8px;padding:12px 14px">
          <div style="font-size:11px;font-weight:600;color:var(--color-text-muted);text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">Status</div>
          <div id="sync-status" style="font-size:13px;font-weight:600;color:var(--color-text)">Checking\u2026</div>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="settings-card-header"><span>\ud83d\udd2c</span><h2>Diagnostics</h2></div>
      <p style="font-size:13px;color:var(--color-text-muted);margin:0 0 14px">Live record counts from the SQLite server.</p>
      <div id="diag-counts" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:16px">
        <div style="text-align:center;color:var(--color-text-muted);font-size:13px;padding:12px" id="diag-loading">Loading\u2026</div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-secondary" id="btn-run-archive">\ud83d\uddc3\ufe0f Review Older Records</button>
        <button class="btn btn-secondary" id="btn-refresh-diag">\ud83d\udd04 Refresh Counts</button>
      </div>
      <div id="diag-archive-result" style="margin-top:10px;font-size:13px;color:var(--color-text-muted)"></div>
    </div>

    </div><!-- /tab-system -->

  </section>
`;
}
