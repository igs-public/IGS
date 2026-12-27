(function(){
/**
 * settings.js — Settings page controller
 * IGS Inventory App
 */

var { getAllDiscards, getAllConsumption, getAllStockLog, addDiscard, addConsumption, addStockLog } = window.LogsDB || {};

const SETTING_KEYS = ['zones', 'discardReasons', 'shelves'];
// Note: 'suppliers' removed from SETTING_KEYS — now managed via the suppliers DB store (v16)

const RETENTION_STORES = [
  { id: 'ret-stockLog',    key: 'retentionStockLog',    store: 'stockLog' },
  { id: 'ret-discards',    key: 'retentionDiscards',    store: 'discards' },
  { id: 'ret-consumption', key: 'retentionConsumption', store: 'consumption' },
  { id: 'ret-syncLog',     key: 'retentionSyncLog',     store: 'syncLog' },
];

const DEFAULT_LABEL_W = 57;
const DEFAULT_LABEL_H = 32;



// showConfirmModal / confirmModalAsync — use globals from ui.js

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['settings'] = {
  async init(host) {
    const container=document.createElement('div');host.replaceChildren(container);
    const lifecycle={disposed:false,cleanups:[],loaded:new Set(),bound:new Set(),loading:new Map()};
    const settingsCache={zones:[],discardReasons:[],shelves:[]};
    const isActive=()=>!lifecycle.disposed;
    const onCleanup=fn=>lifecycle.cleanups.push(fn);
    host._pageCleanup=()=>{lifecycle.disposed=true;for(const fn of lifecycle.cleanups)fn();};
    const showToast=(...args)=>{if(isActive())window.showToast(...args);};
    let snapshot=null,snapshotPromise=null;
    async function readSnapshot(){if(!snapshotPromise)snapshotPromise=window.DB.getSettingsPage().then(value=>(snapshot=value)).catch(err=>{snapshotPromise=null;throw err;});return snapshotPromise;}
    async function getSetting(key){await readSnapshot();return snapshot.values[key]??null;}
    async function saveGroup(changes){await readSnapshot();const expected=Object.fromEntries(Object.keys(changes).map(key=>[key,snapshot.versions[key]??null]));const saved=await window.DB.saveSettingsBatch(changes,expected);Object.assign(snapshot.values,saved.values);Object.assign(snapshot.versions,saved.versions);return saved;}
    const saveSetting=async(key,value)=>{await saveGroup({[key]:value});return value;};
    await window.IGSAuth?.ready;
    if(!isActive())return;
    const can = permission => window.IGSAuth?.hasPermission?.(permission) !== false;
    const canAny = permissions => window.IGSAuth?.hasAnyPermission?.(permissions) !== false;

    // Initialise the UI sub-module now that container is available
    var _settingsUI = (window.IGSSettingsUI && window.IGSSettingsUI.createApi({ container, showToast, getSetting, saveSetting, saveGroup, settingsCache, isActive, onCleanup })) || _settingsUI;

    // Init suppliers sub-module
    var _suppliersApi = (window.IGSSettingsSuppliers && window.IGSSettingsSuppliers.createApi({
      container,
      isActive, onCleanup,
      showToast,
      esc: window.escHtml || ((v) => String(v ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[ch]))),
      confirmDialog: window.confirmDialog || function(msg){ return Promise.resolve(confirm(msg)); },
    })) || { loadSuppliersTable: async () => {}, bindSuppliersCard: () => {} };
    var loadSuppliersTable = (...args) => _suppliersApi.loadSuppliersTable(...args);
    var bindSuppliersCard  = (...args) => _suppliersApi.bindSuppliersCard(...args);

    var _usersApi = (window.IGSSettingsUsers && window.IGSSettingsUsers.createApi({
      container,
      isActive, onCleanup,
      showToast,
      esc: window.escHtml || ((v) => String(v ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[ch]))),
    })) || { loadUsers: async () => {}, bindUsersCard: () => {} };
    var loadUsers = (...args) => _usersApi.loadUsers(...args);
    var bindUsersCard = (...args) => _usersApi.bindUsersCard(...args);

    // Init system sub-module
    var _systemApi = (window.IGSSettingsSystem && window.IGSSettingsSystem.createApi({
      container,
      isActive, onCleanup,
      showToast,
    })) || {};
    var loadSyncStatus    = (...args) => _systemApi.loadSyncStatus?.(...args)    || Promise.resolve();
    var loadSecurityStatus = (...args) => _systemApi.loadSecurityStatus?.(...args) || Promise.resolve();
    var bindDiagButtons   = (...args) => _systemApi.bindDiagButtons?.(...args);
    var renderDiagnostics = (...args) => _systemApi.renderDiagnostics?.(...args) || Promise.resolve();
    var renderPhoneAccess = (...args) => _systemApi.renderPhoneAccess?.(...args) || Promise.resolve();

    // Init data sub-module
    var _dataApi = (window.IGSSettingsData && window.IGSSettingsData.createApi({
      container,
      isActive, onCleanup,
      showToast,
      confirmDialog: window.confirmDialog || function(msg){ return Promise.resolve(confirm(msg)); },
    })) || {};
    var bindExportImport     = (...args) => _dataApi.bindExportImport?.(...args);

    // Stubs for functions not yet in any sub-module

    var captureSettingsError = (action, err, extra = {}) => {
      if (window.IGSDiagnostics?.capture) {
        window.IGSDiagnostics.capture(action, err, { toast: false, extra });
      } else if (typeof window.logError === 'function') {
        window.logError(err?.message || String(err), action, err?.stack || '', extra);
      }
    };

container.innerHTML = renderSettingsView();
if(window.IGSStock)container.querySelector('#btn-add-site').hidden=true;

function applyPermissionUi() {
  const tabs = [
    ['users', can('users.manage')],
    ['system', can('settings.manage')],
    ['data', can('settings.manage')],
    ['setup', can('settings.manage')],
    ['branding', can('settings.manage')],
    ['departments', can('settings.manage')],
    ['preferences', can('settings.manage')],
    ['printing', can('settings.manage') || can('print.manage')],
    ['updates', can('settings.manage')],
  ];
  tabs.forEach(([tab, allowed]) => {
    if(window.IGSStock && ['data','system'].includes(tab))allowed=can('settings.manage');
    const btn = container.querySelector(`.settings-tab[data-tab="${tab}"]`);
    const panel = container.querySelector(`#tab-${tab}`);
    if (btn) btn.style.display = allowed ? '' : 'none';
    if (panel && !allowed) panel.style.display = 'none';
  });
  if (!canAny(['settings.manage', 'users.manage', 'print.manage'])) {
    container.querySelector('main.section')?.insertAdjacentHTML('beforeend',
      '<div class="settings-card"><p style="margin:0;color:var(--color-text-muted)">No settings panels are available for this user.</p></div>');
  }
}

applyPermissionUi();

// Load only the selected section. Each failed section can be retried independently.
const sectionKeys={setup:['discardReasons'],preferences:['expiryWarningDays','idleTimeoutMinutes'],printing:['labelWidth','labelHeight','barcodeFormat','labelFields'],updates:RETENTION_STORES.map(r=>r.key)};
const loaders={
 setup:async()=>{await readSnapshot();if(!isActive())return;await Promise.all([loadAllSettings(),loadOrganization(),loadSuppliersTable()]);},
 branding:loadBrandingSettings,
 departments:()=>bindDepartmentManager(),
 preferences:async()=>{await readSnapshot();await Promise.all([loadDarkModeSetting(),loadExpiryWarningDays(),loadIdleTimeoutMinutes()]);},
 printing:async()=>{await readSnapshot();await Promise.all([loadLabelSizeSettings(),loadBarcodeFormatSetting(),loadLabelFieldsSettings()]);},
 updates:loadRetentionSettings,
 data:()=>_dataApi.renderSystemLogs?.(),
 users:loadUsers,
 system:()=>Promise.all([renderDiagnostics(),loadSyncStatus(),loadSecurityStatus(),renderPhoneAccess()]),
};
const binders={setup:()=>{bindOrganization();bindEnterKeys();bindSuppliersCard();},branding:bindBrandingSettings,
 preferences:()=>{bindDarkModeToggle();bindPrefsButton();},printing:()=>{bindLabelSizeButtons();bindBarcodeFormatButton();bindLabelFieldsButtons();},
 updates:bindRetentionButton,data:bindExportImport,users:bindUsersCard,system:bindDiagButtons};
let currentTab='setup';
async function loadTab(tab,reload=false){
 if(!isActive())return;
 if(lifecycle.loading.has(tab))return lifecycle.loading.get(tab);
 if(lifecycle.loaded.has(tab)&&!reload)return;
 const panel=container.querySelector('#tab-'+tab);let status=panel.querySelector('.settings-section-status');
 if(!status){status=document.createElement('p');status.className='settings-section-status';status.setAttribute('role','status');panel.prepend(status);}status.textContent='Loading…';
 const task=(async()=>{try{
   if(reload&&snapshot){const next=await window.DB.getSettingsPage();for(const key of sectionKeys[tab]||[]){snapshot.values[key]=next.values[key];snapshot.versions[key]=next.versions[key];}}
   if(!isActive())return;
   if(window.IGSStock && ['data','system'].includes(tab)){
     await window.IGSStock.maintenance(panel,tab);
     lifecycle.loaded.add(tab);status.textContent='';return;
   }
   if(!lifecycle.bound.has(tab)){binders[tab]?.();lifecycle.bound.add(tab);}
   await loaders[tab]?.();if(!isActive())return;lifecycle.loaded.add(tab);panel.dataset.loaded='true';status.textContent='';
   if(tab==='printing'&&!can('settings.manage')){panel.querySelectorAll('button,input').forEach(el=>el.disabled=true);status.textContent='Printing preferences are read-only. Manage Settings permission is required to change them.';}
 }catch(err){if(!isActive())return;status.textContent='Could not load this section: '+err.message+' ';const retry=document.createElement('button');retry.className='btn btn-secondary btn-sm';retry.textContent='Retry';retry.onclick=()=>loadTab(tab,true);status.appendChild(retry);captureSettingsError('settings:section-load',err,{tab});}
 finally{lifecycle.loading.delete(tab);}})();lifecycle.loading.set(tab,task);return task;
}
const nav=container.querySelector('#settings-tab-nav');
const tabKey='igs.settings.tab.'+(window.IGSAuth?.user?.id||'local');
function activateTab(tab){const buttons=[...nav.querySelectorAll('.settings-tab')].filter(b=>b.style.display!=='none');const next=buttons.find(b=>b.dataset.tab===tab)||buttons[0];if(!next)return;currentTab=next.dataset.tab;
 for(const b of nav.querySelectorAll('.settings-tab')){b.classList.toggle('active',b===next);b.setAttribute('aria-selected',String(b===next));}
 for(const panel of container.querySelectorAll('.settings-tab-panel'))panel.style.display=panel.id==='tab-'+currentTab?'':'none';
 try{localStorage.setItem(tabKey,currentTab);}catch{}return loadTab(currentTab);
}
nav.addEventListener('click',e=>{const b=e.target.closest('.settings-tab');if(b&&b.style.display!=='none')activateTab(b.dataset.tab);});
container.querySelector('#settings-reload-tab').onclick=()=>loadTab(currentTab,true);
let savedTab='setup';try{savedTab=localStorage.getItem(tabKey)||'setup';}catch{}


// ─── INVENTORY SETUP ───────────────────────────────────────────────────────────────────
async function loadAllSettings() {
  for (const key of SETTING_KEYS) {
    const val = await getSetting(key);
    settingsCache[key] = Array.isArray(val)?val.filter(item=>typeof item==='string'):[];
    renderTags(key);
  }
}

let brandingSettings = { displayName: 'IGS Inventory', logoUrl: null, logoUpdatedAt: null };
let brandingPreviewUrl = '';
onCleanup(()=>{if(brandingPreviewUrl)URL.revokeObjectURL(brandingPreviewUrl);});

function brandingImageUrl(branding) {
  if (!branding?.logoUrl) return '/icons/icon-192.png';
  return window.IGSApi?.apiUrl ? window.IGSApi.apiUrl(branding.logoUrl) : branding.logoUrl;
}

async function brandingRequest(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...options });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok === false) {
    const error = new Error(payload?.error || 'Branding request failed');
    error.status = response.status;
    error.requestId = payload?.requestId;
    error.errorCode = payload?.errorCode;
    throw error;
  }
  return payload?.data || payload;
}

function renderBrandingSettings(branding = brandingSettings) {
  const input = container.querySelector('#branding-display-name');
  const previewName = container.querySelector('#branding-name-preview');
  const previewLogo = container.querySelector('#branding-logo-preview');
  const removeButton = container.querySelector('#btn-remove-branding-logo');
  if (input && document.activeElement !== input) input.value = branding.displayName || 'IGS Inventory';
  if (previewName) previewName.textContent = branding.displayName || 'IGS Inventory';
  if (previewLogo) {
    previewLogo.src = brandingPreviewUrl || brandingImageUrl(branding);
    previewLogo.alt = `${branding.displayName || 'IGS Inventory'} preview`;
  }
  if (removeButton) removeButton.disabled = !branding.logoUrl;
}

async function loadBrandingSettings() {
  brandingSettings = await brandingRequest('/api/branding');
  renderBrandingSettings();
}

function bindBrandingSettings() {
  const input = container.querySelector('#branding-display-name');
  const fileInput = container.querySelector('#branding-logo-file');
  const saveButton = container.querySelector('#btn-save-branding');
  const removeButton = container.querySelector('#btn-remove-branding-logo');
  if (!input || !fileInput || !saveButton || !removeButton) return;

  input.addEventListener('input', () => {
    const previewName = container.querySelector('#branding-name-preview');
    if (previewName) previewName.textContent = input.value.trim() || 'IGS Inventory';
  });
  fileInput.addEventListener('change', () => {
    if (brandingPreviewUrl) URL.revokeObjectURL(brandingPreviewUrl);
    const file = fileInput.files?.[0];
    brandingPreviewUrl = file ? URL.createObjectURL(file) : '';
    renderBrandingSettings();
  });
  saveButton.addEventListener('click', async () => {
    const displayName = input.value.trim();
    if (!displayName) return showToast('Enter a display name.', 'warning');
    if(saveButton.disabled)return;
    const file=fileInput.files?.[0];
    const originalText = saveButton.textContent;
    input.disabled=true;fileInput.disabled=true;removeButton.disabled=true;
    let displayNameSaved = false;
    saveButton.disabled = true;
    try {
      let saved = await brandingRequest('/api/branding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName }),
      });
      displayNameSaved = true;
      brandingSettings = saved;
      window.IGSBranding?.set?.(saved);
      renderBrandingSettings();
      if (file) {
        const form = new FormData();
        form.append('logo', file, file.name);
        saved = await brandingRequest('/api/branding/logo', { method: 'POST', body: form });
      }
      brandingSettings = saved;
      if (brandingPreviewUrl) URL.revokeObjectURL(brandingPreviewUrl);
      brandingPreviewUrl = '';
      fileInput.value = '';
      window.IGSBranding?.set?.(saved);
      renderBrandingSettings();
      showToast('Branding saved.', 'success');
    } catch (err) {
      window.IGSDiagnostics?.capture?.('settings:branding-save', err, { toast: false });
      const message = err.message || 'Branding was not saved.';
      showToast(displayNameSaved ? `Display name saved, but logo upload failed: ${message}` : message, 'error');
    } finally {
      saveButton.disabled = false;input.disabled=false;fileInput.disabled=false;removeButton.disabled=!brandingSettings.logoUrl;
      saveButton.textContent = originalText;
    }
  });
  removeButton.addEventListener('click', async () => {
    if (!brandingSettings.logoUrl || !window.confirm('Remove the custom logo?')) return;
    removeButton.disabled = true;
    try {
      const saved = await brandingRequest('/api/branding/logo', { method: 'DELETE' });
      brandingSettings = saved;
      if (brandingPreviewUrl) URL.revokeObjectURL(brandingPreviewUrl);
      brandingPreviewUrl = '';
      fileInput.value = '';
      window.IGSBranding?.set?.(saved);
      renderBrandingSettings();
      showToast('Custom logo removed.', 'success');
    } catch (err) {
      window.IGSDiagnostics?.capture?.('settings:branding-remove-logo', err, { toast: false });
      showToast(err.message || 'Logo was not removed.', 'error');
      renderBrandingSettings();
    }
  });
}

const departmentSettingsState = { rows: [], selectedId: '' };

let departmentRender=null;
function bindDepartmentManager() {
  if(departmentRender)return departmentRender();
  let busy=false,readSerial=0;
  const byId = id => departmentSettingsState.rows.find(row => row.id === id);
  const resetForm = kind => {
    container.querySelector(`#${kind}-form-panel`).style.display = 'none';
    container.querySelector(`#${kind}-form-id`).value = '';
    container.querySelector(`#${kind}-form-code`).value = '';
    container.querySelector(`#${kind}-form-name`).value = '';
  };
  const openForm = (kind, row = null) => {
    if(busy||!isActive())return;
    const panel = container.querySelector(`#${kind}-form-panel`);
    panel.style.display = '';
    container.querySelector(`#${kind}-form-id`).value = row?.id || '';
    container.querySelector(`#${kind}-form-code`).value = row?.code || '';
    container.querySelector(`#${kind}-form-name`).value = row?.name || '';
    container.querySelector(`#${kind}-form-code`).focus();
  };
  const render = async () => {
    const esc = window.escHtml || (value => String(value ?? ''));
    const serial=++readSerial,rows=await window.DB.getSettingsDepartments();
    if(!isActive()||serial!==readSerial)return;departmentSettingsState.rows=rows;
    const roots = departmentSettingsState.rows.filter(row => !(row.parentId ?? row.parent_id));
    if (!roots.some(row => row.id === departmentSettingsState.selectedId)) {
      departmentSettingsState.selectedId = roots[0]?.id || '';
    }
    const selected = byId(departmentSettingsState.selectedId);
    const children = departmentSettingsState.rows.filter(row => (row.parentId ?? row.parent_id) === departmentSettingsState.selectedId);
    container.querySelector('#departments-tbody').innerHTML = roots.map(row => `<tr${row.id === departmentSettingsState.selectedId ? ' class="settings-department-selected"' : ''}><td><code>${esc(row.code)}</code></td><td>${esc(row.name)}</td><td><button class="btn btn-secondary btn-sm" data-select-department="${esc(row.id)}">Select</button> <button class="btn btn-secondary btn-sm" data-edit-department="${esc(row.id)}">Edit</button> <button class="btn btn-secondary btn-sm" data-remove-department="${esc(row.id)}">Remove</button></td></tr>`).join('') || '<tr><td colspan="3" class="empty-row">No departments yet.</td></tr>';
    container.querySelector('#subdepartment-parent-label').textContent = selected ? `Managing Subdepartments for ${selected.code} - ${selected.name}` : 'Select a Department above.';
    container.querySelector('#btn-new-subdepartment').disabled = !selected;
    container.querySelector('#subdepartments-tbody').innerHTML = children.map(row => `<tr><td><code>${esc(row.code)}</code></td><td>${esc(row.name)}</td><td><button class="btn btn-secondary btn-sm" data-edit-subdepartment="${esc(row.id)}">Edit</button> <button class="btn btn-secondary btn-sm" data-remove-subdepartment="${esc(row.id)}">Remove</button></td></tr>`).join('') || `<tr><td colspan="3" class="empty-row">${selected ? 'No subdepartments yet.' : 'Select a Department first.'}</td></tr>`;
  };
  const save = async kind => {
    if(busy||!isActive())return;
    const id = container.querySelector(`#${kind}-form-id`).value;
    const code = container.querySelector(`#${kind}-form-code`).value.trim();
    const name = container.querySelector(`#${kind}-form-name`).value.trim();
    if (!code || !name) return showToast('Code and name are required.', 'warning');
    const record = { id, code, name, parentId: kind === 'subdepartment' ? departmentSettingsState.selectedId : null };
    busy=true;
    try {
      const saved = id ? await window.DB.updateDepartment(record) : await window.DB.addDepartment(record);
      if (kind === 'department' && !id) departmentSettingsState.selectedId = saved?.id || departmentSettingsState.selectedId;
      if(!isActive())return;resetForm(kind);
      showToast(`${kind === 'department' ? 'Department' : 'Subdepartment'} saved.`, 'success');
      try{await render();}catch(err){showToast('Saved. Refresh failed: '+err.message,'warning');}
    } catch (err) {
      window.IGSDiagnostics.capture('settings:departments-save', err, { toast: false });
      showToast(err?.message || 'Department was not saved.', 'error');
    }finally{busy=false;}
  };
  const remove = async (id, kind) => {
    if(busy||!isActive())return;
    const row = byId(id);
    if (!row || !window.confirm(`Remove ${kind} ${row.code} - ${row.name}?`)) return;
    busy=true;
    try {
      await window.DB.deleteDepartment(id);
      if (departmentSettingsState.selectedId === id) departmentSettingsState.selectedId = '';
      resetForm(kind);
      await render();
      showToast(`${kind === 'department' ? 'Department' : 'Subdepartment'} removed.`, 'success');
    } catch (err) {
      if(!isActive())return;
      if (err?.errorCode === 'DEPARTMENT_HAS_ITEMS') {
        const confirmed = window.confirm(`${err.message}. Remove it anyway? Its assigned items will become unassigned and must be allocated to a Department again.`);
        if (!confirmed) return;
        try {
          await window.DB.deleteDepartment(id, { unassignItems: true });
          if (departmentSettingsState.selectedId === id) departmentSettingsState.selectedId = '';
          resetForm(kind);
          await render();
          showToast(`${kind === 'department' ? 'Department' : 'Subdepartment'} removed. Reallocate the affected items.`, 'success');
          return;
        } catch (forcedErr) {
          window.IGSDiagnostics.capture('settings:departments-remove', forcedErr, { toast: false });
          showToast(forcedErr?.message || `Could not remove ${kind}.`, 'error');
          return;
        }
      }
      window.IGSDiagnostics.capture('settings:departments-remove', err, { toast: false });
      showToast(err?.message || `Could not remove ${kind}.`, 'error');
    }finally{busy=false;}
  };
  container.querySelector('#btn-new-department').addEventListener('click', () => openForm('department'));
  container.querySelector('#btn-new-subdepartment').addEventListener('click', () => openForm('subdepartment'));
  container.querySelector('#btn-cancel-department').addEventListener('click', () => resetForm('department'));
  container.querySelector('#btn-cancel-subdepartment').addEventListener('click', () => resetForm('subdepartment'));
  container.querySelector('#btn-save-department').addEventListener('click', () => save('department'));
  container.querySelector('#btn-save-subdepartment').addEventListener('click', () => save('subdepartment'));
  container.querySelector('#departments-tbody').addEventListener('click', event => {
    const select = event.target.closest('[data-select-department]');
    const edit = event.target.closest('[data-edit-department]');
    const removeButton = event.target.closest('[data-remove-department]');
    if (select && !busy) { departmentSettingsState.selectedId = select.dataset.selectDepartment; resetForm('subdepartment'); render(); }
    if (edit) openForm('department', byId(edit.dataset.editDepartment));
    if (removeButton) remove(removeButton.dataset.removeDepartment, 'department');
  });
  container.querySelector('#subdepartments-tbody').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-subdepartment]');
    const removeButton = event.target.closest('[data-remove-subdepartment]');
    if (edit) openForm('subdepartment', byId(edit.dataset.editSubdepartment));
    if (removeButton) remove(removeButton.dataset.removeSubdepartment, 'subdepartment');
  });
  departmentRender=render;
  return render();
}

let organizationSites = [];

async function loadOrganization() {
  const {company,sites}=await window.DB.getSettingsOrganization();
  if(!isActive())return;
  const companyInput = container.querySelector('#company-name');
  if (companyInput) companyInput.value = company?.name || '';
  organizationSites = sites;
  renderSites();
}

function renderSites() {
  const list = container.querySelector('#sites-list');
  if (!list) return;
  const escape = window.escHtml || (value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]));
  if (!organizationSites.length) {
    list.innerHTML = '<p style="margin:4px 0;color:var(--color-text-muted);font-size:13px">No stock sites yet.</p>';
    return;
  }
  list.innerHTML = organizationSites.map(site => `
    <div style="display:flex;gap:10px;align-items:center;padding:9px 10px;border:1px solid var(--color-border);border-radius:6px">
      <div style="min-width:0;flex:1"><strong>${escape(site.name)}</strong>${site.is_default ? ' <span style="color:var(--color-text-muted);font-size:12px">Default</span>' : ''}<div style="font-size:12px;color:var(--color-text-muted)">${escape([site.code, site.address].filter(Boolean).join(' | '))}</div></div>
      <button class="btn btn-outline btn-sm" data-edit-site="${escape(site.id)}">Edit</button>
      ${site.is_default ? '' : `<button class="btn btn-outline btn-sm" data-delete-site="${escape(site.id)}">Remove</button>`}
    </div>`).join('');
}

function openSiteForm(site = {}) {
  container.querySelector('#site-form-panel').style.display = '';
  container.querySelector('#site-form-id').value = site.id || '';
  container.querySelector('#site-form-name').value = site.name || '';
  container.querySelector('#site-form-code').value = site.code || '';
  container.querySelector('#site-form-address').value = site.address || '';
  container.querySelector('#site-form-name').focus();
}

function closeSiteForm() {
  const panel = container.querySelector('#site-form-panel');
  if (panel) panel.style.display = 'none';
}

let organizationBusy=false,siteDraftId=null;
async function organizationAction(work){if(organizationBusy||!isActive())return;organizationBusy=true;const inputs=[...container.querySelectorAll('#organization-card input,#organization-card button')];const disabled=inputs.map(el=>el.disabled);inputs.forEach(el=>el.disabled=true);try{await work();}catch(err){showToast('Could not confirm the change: '+err.message,'error');captureSettingsError('settings:organization-save',err);}finally{organizationBusy=false;inputs.forEach((el,i)=>el.disabled=disabled[i]);}}
function bindOrganization(){
 container.querySelector('#btn-save-company').onclick=()=>organizationAction(async()=>{const name=container.querySelector('#company-name').value.trim();if(!name)throw new Error('Enter a company name.');await window.DB.updateCompany({name});showToast('Company saved.','success');});
 container.querySelector('#btn-add-site').onclick=()=>{if(organizationBusy)return;siteDraftId=window.crypto.randomUUID();openSiteForm();};
 container.querySelector('#btn-cancel-site').onclick=closeSiteForm;
 container.querySelector('#btn-save-site').onclick=()=>organizationAction(async()=>{
  const id=container.querySelector('#site-form-id').value,site={id:id||siteDraftId,name:container.querySelector('#site-form-name').value.trim(),code:container.querySelector('#site-form-code').value.trim(),address:container.querySelector('#site-form-address').value.trim()};if(!site.name)throw new Error('Enter a site name.');
  if(id)await window.DB.updateSite(site);else await window.DB.addSite(site);if(!isActive())return;closeSiteForm();showToast(id?'Site saved.':'Site added.','success');
  try{await loadOrganization();if(can('inventory.read'))await window.IGSSite?.refresh?.();}catch(err){showToast('Site saved. Refresh failed: '+err.message,'warning');}
 });
 container.querySelector('#sites-list').addEventListener('click',event=>{if(organizationBusy)return;const edit=event.target.closest('[data-edit-site]');if(edit)return openSiteForm(organizationSites.find(s=>s.id===edit.dataset.editSite));const remove=event.target.closest('[data-delete-site]');if(!remove)return;const site=organizationSites.find(s=>s.id===remove.dataset.deleteSite);if(!site||!window.confirm(`Remove ${site.name}?`))return;
  organizationAction(async()=>{await window.DB.deleteSite(site.id);showToast('Site removed.','success');await loadOrganization();if(can('inventory.read'))await window.IGSSite?.refresh?.();});
 });
}

// ─── PREFERENCES ───────────────────────────────────────────────────────────────────
async function loadExpiryWarningDays() {
  const days  = await getSetting('expiryWarningDays');
  const input = container.querySelector('#pref-expiry-threshold');
  if (input) input.value = days ?? 7;
}
async function loadIdleTimeoutMinutes() {
  const minutes = await getSetting('idleTimeoutMinutes');
  const input = container.querySelector('#pref-idle-timeout');
  if (input) input.value = minutes ?? 5;
}
function bindPrefsButton() {
  const btn = container.querySelector('#btn-save-prefs');
  if (btn) btn.addEventListener('click',event=>window.IGSDiagnostics.action('settings:preferences-save',event.currentTarget,saveExpiryWarningDays,{message:'Could not save preferences.'}));
}
async function saveExpiryWarningDays() {
  const input = container.querySelector('#pref-expiry-threshold');
  const days  = Number(input?.value);
  if (!Number.isInteger(days) || days < 1 || days > 365) { showToast('Enter a number between 1 and 365.', 'warning'); return; }
  const idleInput = container.querySelector('#pref-idle-timeout');
  const idleMinutes = Number(idleInput?.value);
  if (!Number.isInteger(idleMinutes) || idleMinutes < 1 || idleMinutes > 120) { showToast('Enter an idle timeout between 1 and 120 minutes.', 'warning'); return; }
  await saveGroup({expiryWarningDays:days,idleTimeoutMinutes:idleMinutes});
  window.IGSSessionActivity?.record();
  showToast('Timer preferences saved.', 'success');
}

async function loadRetentionSettings(){for(const row of RETENTION_STORES){const input=container.querySelector('#'+row.id);if(input)input.value=(await getSetting(row.key))??'';}}
function bindRetentionButton(){container.querySelector('#btn-save-retention').onclick=event=>window.IGSDiagnostics.action('settings:retention-save',event.currentTarget,async()=>{
 const changes={};for(const row of RETENTION_STORES){const text=container.querySelector('#'+row.id).value.trim(),value=text===''?null:Number(text);if(value!==null&&(!Number.isInteger(value)||value<7||value>3650))throw new Error('Use whole days from 7 to 3650, or leave blank.');changes[row.key]=value;}
 await saveGroup(changes);showToast('Age thresholds saved. History remains in SQLite.','success');
});}

// ─── UI / PREFERENCES / UPDATES ───────────────────────────────────────────────────
// UI delegates belong to this Settings instance and its lifecycle.
var loadLabelSizeSettings    = (...args) => _settingsUI.loadLabelSizeSettings(...args);
var bindLabelSizeButtons     = (...args) => _settingsUI.bindLabelSizeButtons(...args);
var loadLabelFieldsSettings  = (...args) => _settingsUI.loadLabelFieldsSettings(...args);
var bindLabelFieldsButtons   = (...args) => _settingsUI.bindLabelFieldsButtons(...args);
var loadBarcodeFormatSetting = (...args) => _settingsUI.loadBarcodeFormatSetting(...args);
var bindBarcodeFormatButton  = (...args) => _settingsUI.bindBarcodeFormatButton(...args);
var renderTags               = (...args) => _settingsUI.renderTags(...args);
var bindEnterKeys            = (...args) => _settingsUI.bindEnterKeys(...args);
var loadDarkModeSetting      = (...args) => _settingsUI.loadDarkModeSetting(...args);
var bindDarkModeToggle       = (...args) => _settingsUI.bindDarkModeToggle(...args);
var _applyDarkMode           = (...args) => _settingsUI._applyDarkMode(...args);

await activateTab(savedTab);

  }
};

})();
