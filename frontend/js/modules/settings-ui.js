/**
 * settings-ui.js — Setup / preferences / update / theme helpers for Settings page
 * IGS Inventory App
 */

window.IGSSettingsUI = (function () {
  function createApi({ container, showToast, getSetting, saveSetting, saveGroup, settingsCache, isActive=()=>true, onCleanup=()=>{} }) {
    let busy=false;
    async function act(button,work){if(busy||!isActive())return;busy=true;if(button)button.disabled=true;try{await work();}catch(err){showToast(err.message||'Could not save settings.','error');window.IGSDiagnostics?.capture?.('settings:save',err,{toast:false});}finally{busy=false;if(button&&isActive())button.disabled=false;}}
    async function loadLabelSizeSettings() {
      const width = Number((await getSetting('labelWidth')) ?? 57) || 57;
      const height = Number((await getSetting('labelHeight')) ?? 32) || 32;
      const widthInput = container.querySelector('#pref-label-width');
      const heightInput = container.querySelector('#pref-label-height');
      if (widthInput) widthInput.value = width;
      if (heightInput) heightInput.value = height;
      updateLabelSizePreview(width, height);
    }

    function bindLabelSizeButtons() {
      const btn = container.querySelector('#btn-save-label-size');
      const resetBtn = container.querySelector('#btn-reset-label-size');
      const updateFromInputs = () => {
        const width = Number(container.querySelector('#pref-label-width')?.value || 57);
        const height = Number(container.querySelector('#pref-label-height')?.value || 32);
        updateLabelSizePreview(width, height);
      };
      container.querySelector('#pref-label-width')?.addEventListener('input', updateFromInputs);
      container.querySelector('#pref-label-height')?.addEventListener('input', updateFromInputs);
      btn?.addEventListener('click', event => act(event.currentTarget,async () => {
        const width = Number(container.querySelector('#pref-label-width')?.value);
        const height = Number(container.querySelector('#pref-label-height')?.value);
        if (!width || width < 10 || width > 200 || !height || height < 10 || height > 200) {
          showToast('Enter label dimensions between 10 and 200 mm.', 'warning');
          return;
        }
        await saveGroup({labelWidth:width,labelHeight:height});
        updateLabelSizePreview(width, height);
        showToast('Label size saved.', 'success');
      }));
      resetBtn?.addEventListener('click', event => act(event.currentTarget,async () => {
        await saveGroup({labelWidth:57,labelHeight:32});
        await loadLabelSizeSettings();
        showToast('Label size reset.', 'success');
      }));
    }

    async function loadLabelFieldsSettings() {
      const saved = (await getSetting('labelFields')) || {};
      const defaults = defaultLabelFields();
      const fields = { ...defaults, ...saved };
      container.querySelectorAll('.label-field-toggle').forEach(input => {
        input.checked = fields[input.dataset.field] !== false;
      });
      const status = container.querySelector('#label-fields-status');
      if (status) status.textContent = 'Loaded';
    }

    function bindLabelFieldsButtons() {
      const btn = container.querySelector('#btn-save-label-fields');
      const resetBtn = container.querySelector('#btn-reset-label-fields');
      btn?.addEventListener('click', event => act(event.currentTarget,async () => {
        const fields = {};
        container.querySelectorAll('.label-field-toggle').forEach(input => {
          fields[input.dataset.field] = !!input.checked;
        });
        await saveSetting('labelFields', fields);
        const status = container.querySelector('#label-fields-status');
        if (status) status.textContent = 'Saved';
        showToast('Label fields saved.', 'success');
      }));
      resetBtn?.addEventListener('click', event => act(event.currentTarget,async () => {
        await saveSetting('labelFields', defaultLabelFields());
        await loadLabelFieldsSettings();
        showToast('Label fields reset.', 'success');
      }));
    }

    async function loadBarcodeFormatSetting() {
      const format = (await getSetting('barcodeFormat')) || 'CODE128';
      const input = [...container.querySelectorAll('input[name="barcodeFormat"]')].find(el=>el.value===format);
      if (input) input.checked = true;
      updateBarcodeFormatStatus(format);
    }

    function bindBarcodeFormatButton() {
      const btn = container.querySelector('#btn-save-barcode-format');
      container.querySelectorAll('input[name="barcodeFormat"]').forEach(input => {
        input.addEventListener('change', () => updateBarcodeFormatStatus(input.value));
      });
      btn?.addEventListener('click', event => act(event.currentTarget,async () => {
        const selected = container.querySelector('input[name="barcodeFormat"]:checked')?.value || 'CODE128';
        await saveSetting('barcodeFormat', selected);
        updateBarcodeFormatStatus(selected);
        showToast('Barcode format saved.', 'success');
      }));
    }

    function updateLabelSizePreview(width, height) {
      const preview = container.querySelector('#label-size-preview');
      const dims = container.querySelector('#label-size-dims');
      if (preview) {
        preview.style.width = `${Math.max(40, Math.min(180, width * 2))}px`;
        preview.style.height = `${Math.max(24, Math.min(120, height * 2))}px`;
      }
      if (dims) dims.textContent = `${width} mm x ${height} mm`;
    }

    function defaultLabelFields() {
      return {
        name: true,
        sku: true,
        price: true,
        barcode: true,
        qr: true,
        location: true,
        caseQty: true,
      };
    }

    function updateBarcodeFormatStatus(format) {
      const status = container.querySelector('#barcode-format-status');
      if (status) status.textContent = `Current: ${format || 'CODE128'}`;
    }

    function renderTags(key) {
      const tagsEl  = container.querySelector(`#tags-${key}`);
      const countEl = container.querySelector(`#count-${key}`);
      if (!tagsEl) return;
      const items = (settingsCache && settingsCache[key]) || [];
      if (countEl) countEl.textContent = items.length;
      tagsEl.innerHTML = items.map((item, i) => `
        <span class="settings-tag">
          ${escHtml(item)}
          <button class="settings-tag-delete" data-key="${key}" data-index="${i}" aria-label="Remove ${escHtml(item)}">&times;</button>
        </span>`).join('');
      tagsEl.querySelectorAll('.settings-tag-delete').forEach(btn => {
        btn.addEventListener('click', event => act(event.currentTarget,async () => {
          const k   = btn.dataset.key;
          const idx = parseInt(btn.dataset.index, 10);
          const next=settingsCache[k].filter((_,i)=>i!==idx);
          await saveSetting(k,next);
          settingsCache[k]=next;
          if(!isActive())return;
          renderTags(k);
          showToast('Removed.', 'success');
        }));
      });
    }

    async function addItem(key) {
      const input = container.querySelector(`#input-${key}`);
      if (!input) return;
      const val = input.value.trim();
      if (!val) { showToast('Please enter a value.', 'warning'); return; }
      if (!Array.isArray(settingsCache[key])) settingsCache[key] = [];
      if (settingsCache[key].includes(val)) { showToast(`"${val}" already exists.`, 'warning'); return; }
      const next=[...settingsCache[key],val];
      await saveSetting(key,next);
      settingsCache[key]=next;
      if(!isActive())return;
      input.value = '';
      renderTags(key);
      showToast(`"${val}" added.`, 'success');
    }

    function bindEnterKeys() {
      container.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        const row = e.target.closest('.settings-add-row');
        if (!row) return;
        const input = row.querySelector('input[id^="input-"]');
        if (!input) return;
        const key = input.id.replace('input-', '');
        if (settingsCache && settingsCache[key] !== undefined) act(row.querySelector('button'),()=>addItem(key));
      });
      container.addEventListener('click', e => {
        const btn = e.target.closest('[data-add]');
        if (!btn) return;
        act(btn,()=>addItem(btn.dataset.add));
      });
    }

    async function loadDarkModeSetting() {
      const input = container.querySelector('#pref-dark-mode');
      if (input) input.value = window.IGSTheme?.getMode() || 'system';
    }

    function bindDarkModeToggle() {
      const input = container.querySelector('#pref-dark-mode');
      input?.addEventListener('change', () => window.IGSTheme?.setMode(input.value));
      const change=()=>{if(isActive()&&input?.isConnected)input.value=window.IGSTheme.getMode();};
      window.addEventListener('igs-theme-change',change);onCleanup(()=>window.removeEventListener('igs-theme-change',change));
    }

    function _applyDarkMode(dark) {
      window.IGSTheme?.setMode(dark ? 'dark' : 'light');
    }

    return {
      loadLabelSizeSettings,
      bindLabelSizeButtons,
      loadLabelFieldsSettings,
      bindLabelFieldsButtons,
      loadBarcodeFormatSetting,
      bindBarcodeFormatButton,
      renderTags,
      bindEnterKeys,
      loadDarkModeSetting,
      bindDarkModeToggle,
      _applyDarkMode,
    };
  }

  return { createApi };
})();
