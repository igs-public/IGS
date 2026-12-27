/**
 * settings-suppliers.js — Suppliers section for Settings page
 * IGS Inventory App
 */

window.IGSSettingsSuppliers = (function () {


  function createApi({ container, esc, showToast, confirmDialog, isActive=()=>true, onCleanup=()=>{} }) {
    let _suppliersData=[],page=1,total=0,serial=0,timer,saving=false,draftId=null;
    onCleanup(()=>{serial++;clearTimeout(timer);});
    async function loadSuppliersTable() {
      if(!isActive())return;
      const version=++serial;
      try {
        const result=window.DB.getSettingsSuppliers?await window.DB.getSettingsSuppliers({page,perPage:25,q:container.querySelector('#settings-supplier-search')?.value||''}):{rows:await window.DB.getAllSuppliers(),page:1};
        if(!isActive()||version!==serial)return;
        _suppliersData=result.rows;page=result.page;total=result.total??result.rows.length;
        const info=container.querySelector('#settings-supplier-page');if(info)info.textContent=total?`${(page-1)*25+1}–${Math.min(page*25,total)} of ${total}`:'0 suppliers';
        const prev=container.querySelector('#settings-supplier-prev'),next=container.querySelector('#settings-supplier-next');if(prev)prev.disabled=page<=1;if(next)next.disabled=page*25>=total;
      } catch (err) {
        if(!isActive()||version!==serial)return;
        throw err;
      }
      renderSuppliersTable();
    }

    function renderSuppliersTable() {
      const tbody   = container.querySelector('#suppliers-tbody');
      const countEl = container.querySelector('#count-suppliers');
      const empty   = container.querySelector('#suppliers-empty');
      const table   = container.querySelector('#suppliers-table');
      if (!tbody) return;
      if (countEl) countEl.textContent = total;
      if (!_suppliersData.length) {
        tbody.innerHTML = '';
        if (table) table.style.display = 'none';
        if (empty) empty.style.display = 'block';
        return;
      }
      if (table) table.style.display = '';
      if (empty) empty.style.display = 'none';
      tbody.innerHTML = _suppliersData.map(s => `
        <tr style="border-top:1px solid var(--color-border)" data-sup-id="${esc(s.id)}">
          <td style="padding:9px 10px;font-weight:600">${esc(s.name || '')}</td>
          <td style="padding:9px 10px;color:var(--color-text-muted)">${esc(s.contactName || '—')}</td>
          <td style="padding:9px 10px;color:var(--color-text-muted)">${esc(s.phone || '—')}</td>
          <td style="padding:9px 10px;color:var(--color-text-muted)">${esc(s.email || '—')}</td>
          <td style="padding:9px 10px;color:var(--color-text-muted);font-size:12px;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(s.notes || '')}</td>
          <td style="padding:9px 10px;white-space:nowrap;text-align:right">
            <button class="btn btn-sm btn-outline sup-edit-btn" data-id="${esc(s.id)}" style="font-size:11px;padding:3px 9px">Edit</button>
            <button class="btn btn-sm sup-delete-btn" data-id="${esc(s.id)}" style="font-size:11px;padding:3px 9px;color:var(--color-error);border-color:var(--color-error)">Delete</button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.sup-edit-btn').forEach(btn => {
        btn.addEventListener('click', () => openSupplierForm(btn.dataset.id));
      });
      tbody.querySelectorAll('.sup-delete-btn').forEach(btn => {
        btn.addEventListener('click', () => deleteSupplier(btn.dataset.id));
      });
    }

    function bindSuppliersCard() {
      const load=()=>loadSuppliersTable().catch(err=>{showToast(err.message,'error');window.IGSDiagnostics.capture('settings:suppliers-load',err,{toast:false});});
      container.querySelector('#settings-supplier-prev')?.addEventListener('click',()=>{if(page>1){page--;load();}});
      container.querySelector('#settings-supplier-next')?.addEventListener('click',()=>{if(page*25<total){page++;load();}});
      container.querySelector('#settings-supplier-search')?.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>{page=1;load();},200);});
      const addBtn    = container.querySelector('#btn-add-supplier');
      const saveBtn   = container.querySelector('#supplier-form-save');
      const cancelBtn = container.querySelector('#supplier-form-cancel');
      addBtn?.addEventListener('click', () => openSupplierForm(null));
      saveBtn?.addEventListener('click', saveSupplierForm);
      cancelBtn?.addEventListener('click', closeSupplierForm);
    }

    function openSupplierForm(id) {
      if(saving||!isActive())return;
      draftId=id||(window.crypto?.randomUUID?.()||`supplier-${Date.now()}`);
      const panel   = container.querySelector('#supplier-form-panel');
      const idInput = container.querySelector('#supplier-form-id');
      if (!panel) return;
      if (id) {
        const s = _suppliersData.find(x => x.id === id);
        if (!s) return;
        idInput.value = s.id;
        container.querySelector('#supplier-form-name').value    = s.name || '';
        container.querySelector('#supplier-form-contact').value = s.contactName || '';
        container.querySelector('#supplier-form-phone').value   = s.phone || '';
        container.querySelector('#supplier-form-email').value   = s.email || '';
        container.querySelector('#supplier-form-notes').value   = s.notes || '';
      } else {
        idInput.value = '';
        ['name','contact','phone','email','notes'].forEach(f => {
          container.querySelector(`#supplier-form-${f}`).value = '';
        });
      }
      panel.style.display = '';
      container.querySelector('#supplier-form-name').focus();
    }

    function closeSupplierForm() {
      const panel = container.querySelector('#supplier-form-panel');
      if (panel) panel.style.display = 'none';
    }

    async function saveSupplierForm() {
      if(saving||!isActive())return;
      const name = (container.querySelector('#supplier-form-name')?.value || '').trim();
      if (!name) {
        showToast('Supplier name is required.', 'error');
        return;
      }

      const payload = {
        name,
        contactName: (container.querySelector('#supplier-form-contact')?.value || '').trim() || null,
        phone:       (container.querySelector('#supplier-form-phone')?.value || '').trim() || null,
        email:       (container.querySelector('#supplier-form-email')?.value || '').trim() || null,
        notes:       (container.querySelector('#supplier-form-notes')?.value || '').trim() || null,
      };

      const idVal = container.querySelector('#supplier-form-id')?.value;
      saving=true;const button=container.querySelector('#supplier-form-save');if(button)button.disabled=true;
      try {
        if (idVal) {
          await window.DB.updateSupplier({ ...payload, id: idVal });
          showToast(`“${name}” updated.`, 'success');
        } else {
          await window.DB.addSupplier({...payload,id:draftId});
          showToast(`“${name}” added.`, 'success');
        }
        if(!isActive())return;
        closeSupplierForm();
        await loadSuppliersTable();
      } catch (err) {
        window.IGSDiagnostics.capture("settings-suppliers:action", err, { toast: false });
        showToast('Could not confirm supplier save: '+err.message, 'error');
      }finally{saving=false;if(button&&isActive())button.disabled=false;}
    }

    async function deleteSupplier(id) {
      if(saving||!isActive())return;
      const s = _suppliersData.find(x => x.id === id);
      if (!s) return;
      const confirmed = await confirmDialog(
        'Remove Supplier?',
        `Hide supplier “${s.name}” from active lists? Existing invoices and history stay in SQLite.`
      );
      if (!confirmed||!isActive()) return;
      saving=true;
      try {
        await window.DB.deleteSupplier(id);
        showToast(`Removed “${s.name}”.`, 'success');
        await loadSuppliersTable();
      } catch (err) {
        window.IGSDiagnostics.capture("settings-suppliers:action", err, { toast: false });
        showToast('Could not remove supplier: '+err.message, 'error');
      }finally{saving=false;}
    }

    return {
      loadSuppliersTable,
      bindSuppliersCard,
    };
  }

  return { createApi };
})();
