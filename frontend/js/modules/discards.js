/** Legacy Discard History route backed by a bounded, site-scoped ledger page. */
'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES.discards = {
  async init(container) {
    const limit = 25;
    let page = 1;
    let rows = [];
    let total = 0;
    let serial = 0;
    const canDelete = !window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission('stock.count');
    const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
    const money = value => typeof fmtCurrency === 'function' ? fmtCurrency(value) : Number(value || 0).toFixed(2);

    container.innerHTML = `
      <h2 class="page-title">Discard History</h2>
      <div class="cards-grid">
        <div class="card"><div class="card-label">Units Discarded</div><div class="card-value" id="discard-stat-units">0</div></div>
        <div class="card"><div class="card-label">Value Lost</div><div class="card-value" id="discard-stat-value">0</div></div>
        <div class="card"><div class="card-label">Top Reason</div><div class="card-value" id="discard-stat-reason" style="font-size:16px">—</div></div>
        <div class="card"><div class="card-label">Records</div><div class="card-value" id="discard-stat-records">0</div></div>
      </div>
      <div class="toolbar">
        <label>From <input type="date" id="discard-from" class="input-select"></label>
        <label>To <input type="date" id="discard-to" class="input-select"></label>
        <select id="discard-department" class="input-select" aria-label="Department"><option value="">All Departments</option></select>
        <select id="discard-reason" class="input-select" aria-label="Reason"><option value="">All Reasons</option></select>
        <button id="discard-clear" class="btn btn-secondary">Clear Filters</button>
        <button id="discard-export" class="btn btn-secondary">Export Page CSV</button>
      </div>
      <div class="table-wrapper"><table>
        <thead><tr><th>Date</th><th>Item</th><th>SKU</th><th>Department</th><th>Supplier</th><th>Quantity</th><th>Reason</th><th>Expiry</th><th>Value</th>${canDelete?'<th>Actions</th>':''}</tr></thead>
        <tbody id="discard-history-body"></tbody>
      </table></div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;gap:8px">
        <span id="discard-page-info" style="font-size:12px;color:var(--color-text-muted)"></span>
        <div id="discard-pages" class="inv-pagination"></div>
      </div>`;

    const lifecycle = new AbortController();
    container._pageCleanup = () => { serial++; lifecycle.abort(); };
    const byId = id => container.querySelector('#' + id);
    const departmentLabel = row => [[row.department_code,row.department_name].filter(Boolean).join(' '),[row.subdepartment_code,row.subdepartment_name].filter(Boolean).join(' ')].filter(Boolean).join(' / ');
    const normalize = row => ({ ...row, itemName:row.item_name||'Unknown item', sku:row.item_sku||'', supplier:row.item_supplier||'', department:departmentLabel(row),
      discardedAt:row.created_at, qty:Math.abs(Number(row.quantity||0)), estimatedValue:Math.abs(Number(row.quantity||0))*Number(row.cost_price??row.retail_price??0) });

    async function loadOptions() {
      const [departments,reasons] = await Promise.all([window.DB.getAllDepartments(),window.DB.getSetting('discardReasons')]);
      if (lifecycle.signal.aborted) return;
      for (const department of (departments||[]).filter(row=>!row.parentId)) {
        const option=document.createElement('option');option.value=department.id;option.textContent=[department.code,department.name].filter(Boolean).join(' ');byId('discard-department').append(option);
      }
      for (const reason of reasons||['Expired','Damaged','Recalled','Spoiled','In-house consumption','Other']) {
        const option=document.createElement('option');option.value=reason;option.textContent=reason;byId('discard-reason').append(option);
      }
    }

    function render(summary={}) {
      byId('discard-stat-units').textContent=Number(summary.units||0);
      byId('discard-stat-value').textContent=money(Number(summary.value||0));
      byId('discard-stat-reason').textContent=summary.top_reason||'—';
      byId('discard-stat-records').textContent=total;
      const body=byId('discard-history-body');
      body.innerHTML=rows.length?rows.map(row=>`<tr>
        <td>${fmtDate(row.discardedAt,true)}</td><td><strong>${esc(row.itemName)}</strong></td><td><code>${esc(row.sku||'—')}</code></td>
        <td>${esc(row.department||'—')}</td><td>${esc(row.supplier||'—')}</td><td>${esc(row.qty)}</td>
        <td><span class="settings-tag" style="font-size:12px;padding:2px 8px">${esc(row.reason||'—')}</span></td>
        <td>${row.expiry_date?fmtDate(row.expiry_date):'—'}</td><td>${money(row.estimatedValue)}</td>
        ${canDelete?`<td><button class="btn-delete" data-discard-id="${esc(row.id)}" style="font-size:11px">Hide</button></td>`:''}</tr>`).join('')
        :`<tr><td colspan="${canDelete?10:9}" class="empty-row">No discard records found.</td></tr>`;
      const pages=Math.max(1,Math.ceil(total/limit));
      byId('discard-page-info').textContent=total?`Showing ${(page-1)*limit+1}–${Math.min(page*limit,total)} of ${total} records`:'';
      byId('discard-pages').innerHTML=pages>1?`<button class="btn btn-secondary" data-page="${page-1}" ${page===1?'disabled':''}>‹ Prev</button><span style="padding:0 8px">Page ${page} of ${pages}</span><button class="btn btn-secondary" data-page="${page+1}" ${page===pages?'disabled':''}>Next ›</button>`:'';
    }

    async function load() {
      const request=++serial;
      const params=new URLSearchParams({limit:String(limit),offset:String((page-1)*limit)});
      for(const [key,id] of [['from','discard-from'],['to','discard-to'],['departmentId','discard-department'],['reason','discard-reason']]){const value=byId(id).value;if(value)params.set(key,value);}
      const response=await fetch(`/api/discards?${params}`,{credentials:'include',cache:'no-store'});const payload=await response.json();
      if(!response.ok||payload.ok===false)throw new Error(payload.error||'Unable to load discard history');
      if(request!==serial||lifecycle.signal.aborted)return;
      rows=(payload.data||[]).map(normalize);total=Number(payload.summary?.total||0);render(payload.summary);
    }

    function exportPage() {
      if(!rows.length)return showToast('No records to export.','warning');
      const headers=['discardedAt','itemName','sku','department','supplier','qty','reason','expiryDate','estimatedValue'];
      const safe=value=>{const text=String(value??'');const guarded=/^[=+\-@]/.test(text)?"'"+text:text;return '"'+guarded.replace(/"/g,'""')+'"';};
      downloadCSV(`IGS-discard-page-${new Date().toISOString().slice(0,10)}.csv`,[headers.join(','),...rows.map(row=>headers.map(key=>safe(key==='expiryDate'?row.expiry_date:row[key])).join(','))].join('\r\n'));
      showToast('Page exported.','success');
    }

    await loadOptions();
    await load();
    for(const id of ['discard-from','discard-to','discard-department','discard-reason'])byId(id).addEventListener('change',()=>{page=1;load().catch(error=>window.IGSDiagnostics.capture('discards:load',error,{message:'Could not load discard history.'}));},{signal:lifecycle.signal});
    byId('discard-clear').addEventListener('click',()=>{for(const id of ['discard-from','discard-to','discard-department','discard-reason'])byId(id).value='';page=1;load();},{signal:lifecycle.signal});
    byId('discard-export').addEventListener('click',exportPage,{signal:lifecycle.signal});
    byId('discard-pages').addEventListener('click',event=>{const next=Number(event.target.closest('[data-page]')?.dataset.page);if(next>0){page=next;load();}},{signal:lifecycle.signal});
    if(canDelete)byId('discard-history-body').addEventListener('click',event=>{const id=event.target.closest('[data-discard-id]')?.dataset.discardId;if(!id)return;showConfirm({title:'Hide Record?',message:'This keeps the ledger row in SQLite history and hides it from normal reports.',onConfirm:async()=>{await window.LogsDB.deleteDiscard(id);closeConfirm();await load();}});},{signal:lifecycle.signal});
  },
};
