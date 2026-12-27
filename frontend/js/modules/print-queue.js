/** Print Queue: bounded reads, reserved print attempts and explicit completion. */
'use strict';
(function () {
  const esc=escHtml;
  let printing=false;
  const defaults={name:true,sku:true,price:true,barcode:true,qr:true,location:true,caseQty:true};
  async function buildLabelEl(job,wMm,hMm,barcodeFormat='CODE128',fields=defaults) {
    const wrap=document.createElement('div');wrap.className='pq-label-cell';wrap.dataset.jobId=job.id;
    wrap.style.cssText=`width:${wMm}mm;height:${hMm}mm;`;
    const lf={...defaults,...fields};
    function text(cls,value,parent=wrap){const el=document.createElement('div');el.className=cls;el.textContent=value;parent.appendChild(el);return el;}
    if(lf.name)text('pq-label-name',job.itemName||'—');
    if(lf.sku||lf.price){const row=text('pq-label-row2','');if(lf.sku)text('pq-label-sku',job.sku?`SKU: ${job.sku}`:'',row);if(lf.price)text('pq-label-price',job.price!=null&&Number.isFinite(Number(job.price))?fmtCurrency(Number(job.price)):'',row);}
    function barcode(parent,code,cls,height){
      const box=text('pq-barcode-container','',parent),svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('class',cls);box.style.cssText='min-width:0;overflow:hidden;flex:1';svg.style.cssText='width:100%;height:auto;max-height:'+ (height===16?'5':'12')+'mm';box.appendChild(svg);
      let rendered=false;for(const format of [...new Set([barcodeFormat,'CODE128'])]){try{JsBarcode(svg,String(code),{format,width:1.4,height,displayValue:false,margin:2,background:'#ffffff',lineColor:'#000000'});rendered=true;break;}catch{}}
      if(!rendered)throw new Error(`Cannot render barcode for ${job.itemName||job.id}. Check the label data.`);
      text('pq-barcode-text',formatBarcode(String(code)),box);
    }
    if(lf.barcode||lf.qr){const row=text('pq-label-barcode-row','');if(lf.barcode)barcode(row,job.barcode||job.sku||String(job.id),'pq-label-barcode',24);
      if(lf.qr){const qr=text('pq-label-qr','',row),canvas=document.createElement('canvas');
        await new Promise((resolve,reject)=>{if(typeof QRCode==='undefined'||typeof QRCode.toCanvas!=='function')return reject(new Error('QR renderer unavailable'));QRCode.toCanvas(canvas,String(job.qrData||job.barcode||job.sku||job.id),{width:96,margin:1,errorCorrectionLevel:'M'},err=>err?reject(err):resolve());});
        const img=document.createElement('img');img.src=canvas.toDataURL('image/png');img.style.cssText='width:10mm;height:10mm;image-rendering:pixelated;display:block';qr.appendChild(img);
      }
    }
    if(lf.location||lf.caseQty){const row=text('pq-label-loc','');if(lf.location)text('pq-label-location',[job.zone,job.shelf].filter(Boolean).join(' › '),row);if(lf.caseQty)text('pq-label-caseqty',Number(job.caseQty)>0?`${Number(job.caseQty)}/case`:'',row);}
    if(lf.barcode&&job.caseBarcode)barcode(wrap,job.caseBarcode,'pq-case-barcode',16);
    return wrap;
  }
  /* ─── page init ─────────────────────────────────────────────────────── */
  async function init(container) {
    const state={disposed:false,serial:0,page:1,tab:'pending',data:null,pending:false,attempt:null,frame:null,invoked:false,finished:false};
    const selectedIds=new Set();let timer;
    container._pageCleanup=()=>{state.disposed=true;state.serial++;clearTimeout(timer);window.removeEventListener('igs-broadcast',broadcast);if(!state.invoked||state.finished)state.frame?.remove();};
    const active=()=>!state.disposed;
    container.innerHTML=`<div class="section pq-root"><div class="pq-header"><div><h2 class="pq-title">🖨️ Print Queue</h2><p class="pq-subtitle">Queue labels, print them, then confirm completion. If printing is cancelled, release the jobs.</p></div><div class="pq-header-actions">
      <button id="pq-btn-print-selected" class="btn btn-primary" disabled>🖨️ Print Selected</button><button id="pq-btn-print-all" class="btn btn-primary">🖨️ Print All Pending</button><button id="pq-btn-export-csv" class="btn btn-secondary">⬇️ Export CSV</button><button id="pq-btn-export-xlsx" class="btn btn-secondary">⬇️ Export XLSX</button><button id="pq-btn-clear-printed" class="btn btn-secondary">🗑️ Clear Printed</button><button id="pq-btn-refresh" class="btn btn-secondary">↺ Refresh</button></div></div>
      <p id="pq-message" role="status" aria-live="polite"></p><div id="pq-attempt"></div>
      <div class="pq-tabs" role="tablist">${['pending','printed','all'].map((tab,i)=>`<button class="pq-tab ${i===0?'active':''}" data-tab="${tab}" role="tab" aria-selected="${i===0}">${tab[0].toUpperCase()+tab.slice(1)} <span class="pq-tab-badge" id="badge-${tab}">0</span></button>`).join('')}</div>
      <p id="pq-claim-note"></p><div id="pq-list" class="pq-list"></div><div style="display:flex;align-items:center;gap:12px;margin-top:16px"><button id="pq-prev" class="btn btn-secondary">Previous</button><span id="pq-page-info"></span><button id="pq-next" class="btn btn-secondary">Next</button></div></div>`;
    const $=s=>container.querySelector(s);
    function message(text){if(active())$('#pq-message').textContent=text;}
    function updateSelectBtn(){if(!active())return;const eligible=[...selectedIds].filter(id=>state.data?.jobs.some(j=>j.id===id&&j.status==='pending'));$('#pq-btn-print-selected').disabled=state.pending||printing||!eligible.length;$('#pq-btn-print-selected').textContent=eligible.length?`🖨️ Print Selected (${eligible.length})`:'🖨️ Print Selected';}
    function controls(){if(!active())return;container.querySelectorAll('button').forEach(b=>b.disabled=state.pending);updateSelectBtn();if(state.data){$('#pq-prev').disabled=state.pending||state.data.page<=1;$('#pq-next').disabled=state.pending||state.data.page*state.data.perPage>=state.data.total;$('#pq-btn-print-all').disabled=state.pending||printing||!state.data.counts.pending;}}
    async function run(work){if(state.pending||!active())return;state.pending=true;controls();message('');try{await work();}catch(err){if(active()){message(err.message||'Could not confirm the action. Refresh or retry.');window.IGSDiagnostics?.capture?.('print-queue:action',err,{toast:false});}}finally{state.pending=false;controls();}}
    async function renderList(data,serial){
      const fragment=document.createDocumentFragment();
      for(const job of data.jobs){
        const card=document.createElement('div');card.className=`pq-card ${job.status==='printed'?'pq-card--printed':''}`;card.dataset.jobId=job.id;
        const button=(action,label)=>`<button class="btn btn-secondary btn-sm" data-action="${action}" data-id="${esc(job.id)}">${label}</button>`;
        card.innerHTML=`<label class="pq-card-check-wrap" title="Select for printing"><input type="checkbox" class="pq-check" data-id="${esc(job.id)}" ${job.status==='pending'?'':'disabled'}></label><div class="pq-card-preview"></div><div class="pq-card-info"><div class="pq-card-name">${esc(job.itemName||'—')}</div><div class="pq-card-meta"><span>SKU: ${esc(job.sku||'')}</span><span>${esc([job.zone,job.shelf].filter(Boolean).join(' › '))}</span><span>Copies: ${esc(job.copies)}</span><span class="pq-status pq-status--${['pending','printed','claimed','failed'].includes(job.status)?job.status:'pending'}">${esc(job.status)}</span></div><div class="pq-card-date">Queued: ${esc(fmtDate(job.queuedAt,true))}</div>${job.errorMsg?`<p>${esc(job.errorMsg)}</p>`:''}</div><div class="pq-card-actions">${job.status==='pending'?button('print','🖨️ Print'):job.status==='claimed'?(job.canResolve?button('complete','Confirm printed')+button('release','Release'):'<span>Reserved by another user</span>'):button('requeue','↩ Re-queue')}${job.status==='claimed'?'':button('delete','🗑️')}</div>`;
        try{const label=await buildLabelEl(job,data.config.width,data.config.height,data.config.barcodeFormat,data.config.fields);label.classList.add('pq-label-preview-scale');label.style.transform=`scale(${Math.min(72/(data.config.width*96/25.4),38/(data.config.height*96/25.4),1)})`;label.style.top='3px';label.style.left='3px';card.querySelector('.pq-card-preview').appendChild(label);}catch(err){card.querySelector('.pq-card-preview').textContent=err.message;}
        if(!active()||serial!==state.serial)return;fragment.appendChild(card);
      }
      if(!data.jobs.length){const empty=document.createElement('div');empty.className='pq-empty';empty.textContent=state.tab==='pending'?'No pending labels. Queue a label from Inventory.':'No labels here yet.';fragment.appendChild(empty);}
      $('#pq-list').replaceChildren(fragment);
    }
    async function refresh(){const serial=++state.serial,tab=state.tab,page=state.page;let data;try{data=await getPrintPage({status:tab,page,perPage:25});}catch(err){if(active()&&serial===state.serial){state.tab=state.loadedTab||'pending';state.page=state.data?.page||1;container.querySelectorAll('.pq-tab').forEach(b=>{b.classList.toggle('active',b.dataset.tab===state.tab);b.setAttribute('aria-selected',String(b.dataset.tab===state.tab));});}throw err;}if(!active()||serial!==state.serial)return;await renderList(data,serial);if(!active()||serial!==state.serial)return;state.data=data;state.loadedTab=tab;state.page=data.page;selectedIds.clear();
      for(const key of ['pending','printed','all'])$('#badge-'+key).textContent=data.counts[key];
      $('#pq-claim-note').textContent=data.counts.claimed||data.counts.failed?`${data.counts.claimed} reserved · ${data.counts.failed} failed. Open All to review these jobs.`:'';
      $('#pq-page-info').textContent=data.total?`${(data.page-1)*data.perPage+1}–${Math.min(data.page*data.perPage,data.total)} of ${data.total}`:'0 jobs';controls();
    }
    async function savedRefresh(text){if(!active())return;message(text);try{await refresh();}catch(err){message(text+' Refresh failed: '+err.message);}}
    function attemptPanel(){if(!active())return;const el=$('#pq-attempt');el.replaceChildren();if(!state.attempt)return;const p=document.createElement('p');p.textContent=`${state.attempt.total} labels reserved. Confirm only after the labels have printed. If cancelled, release them before trying again.`;el.appendChild(p);
      for(const [action,label]of [['complete','Confirm printed'],['release','Release jobs']]){const b=document.createElement('button');b.className='btn btn-secondary';b.dataset.attemptAction=action;b.textContent=label;el.appendChild(b);}
    }
    async function resolveClaim(action,job){const attempt=job&&state.attempt?.claimToken!==job.claimToken?{claimToken:job.claimToken,jobs:[job]}:state.attempt;if(!attempt)return;
      const yes=await confirmModalAsync(action==='complete'?'Confirm labels printed':'Release print jobs',action==='complete'?'Mark these jobs as printed only if printing completed.':'Release only after the previous print was cancelled or stopped. They will become available to print again.');if(!yes||!active())return;
      await printQueueAction({action,claimToken:attempt.claimToken,ids:attempt.jobs.map(j=>j.id)});if(attempt===state.attempt){state.attempt=null;state.frame?.remove();state.frame=null;attemptPanel();}
      await savedRefresh(action==='complete'?'Jobs marked as printed.':'Jobs released.');
    }
    async function printJobs(ids,all=false){if(printing)return;printing=true;let reservation;
      try{reservation=await printQueueAction(all?{action:'reserve',allPending:true,asOf:state.data.asOf}:{action:'reserve',jobs:ids.map(id=>{const j=state.data.jobs.find(j=>j.id===id);return{id,version:j.version};})});
        state.attempt=reservation;if(!active())return;attemptPanel();
        const sheet=document.createElement('div');sheet.className='pq-print-sheet';const config=state.data.config;
        for(const job of reservation.jobs){const label=await buildLabelEl(job,config.width,config.height,config.barcodeFormat,config.fields);for(let n=0;n<job.copies;n++)sheet.appendChild(label.cloneNode(true));if(!active())return;}
        const old=document.getElementById('igs-print-iframe');if(old)old.remove();const frame=document.createElement('iframe');frame.id='igs-print-iframe';frame.title='Print labels';frame.style.cssText='position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;border:0;';document.body.appendChild(frame);state.frame=frame;state.invoked=false;state.finished=false;
        frame.contentDocument.open();frame.contentDocument.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>IGS Labels</title><style>${printCSS}</style></head><body>${sheet.outerHTML}</body></html>`);frame.contentDocument.close();
        await Promise.all([...frame.contentDocument.images].map(img=>img.decode()));await frame.contentDocument.fonts.ready;
        if(!active())return;frame.contentWindow.addEventListener('afterprint',()=>{state.finished=true;if(state.disposed)frame.remove();},{once:true});state.invoked=true;frame.contentWindow.focus();frame.contentWindow.print();
        state.tab='all';state.page=1;container.querySelectorAll('.pq-tab').forEach(b=>{b.classList.toggle('active',b.dataset.tab==='all');b.setAttribute('aria-selected',String(b.dataset.tab==='all'));});await savedRefresh('Print dialog opened. Confirm completion or release the jobs below.');
      }catch(err){if(active()&&reservation){attemptPanel();message('Jobs remain reserved. Release them if printing did not complete.');}throw err;}finally{printing=false;controls();}
    }
    async function exportJobs(format){const jobs=await getPrintExport(state.tab);if(!active())return;if(!jobs.length){message('No labels to export.');return;}if(format==='xlsx')await exportQueueXLSX(jobs);else exportQueueCSV(jobs);}
    $('#pq-list').addEventListener('change',e=>{if(e.target.matches('.pq-check')){e.target.checked?selectedIds.add(e.target.dataset.id):selectedIds.delete(e.target.dataset.id);updateSelectBtn();}});
    $('#pq-list').addEventListener('click',e=>{const btn=e.target.closest('[data-action]');if(!btn)return;run(async()=>{const job=state.data.jobs.find(j=>j.id===btn.dataset.id);if(!job)return;const action=btn.dataset.action;if(action==='print')return printJobs([job.id]);if(action==='complete'||action==='release')return resolveClaim(action,job);if(action==='delete'&&!await confirmModalAsync('Remove Job','Remove this job from the queue?'))return;if(!active())return;await printQueueAction({action,jobs:[{id:job.id,version:job.version}]});await savedRefresh(action==='delete'?'Job removed.':'Job re-queued.');});});
    $('#pq-attempt').addEventListener('click',e=>{const btn=e.target.closest('[data-attempt-action]');if(btn)run(()=>resolveClaim(btn.dataset.attemptAction));});
    $('#pq-btn-refresh').onclick=()=>run(refresh);
    $('#pq-btn-print-selected').onclick=()=>run(()=>printJobs([...selectedIds]));
    $('#pq-btn-print-all').onclick=()=>run(()=>printJobs([],true));
    $('#pq-btn-export-csv').onclick=()=>run(()=>exportJobs('csv'));
    $('#pq-btn-export-xlsx').onclick=()=>run(()=>exportJobs('xlsx'));
    $('#pq-btn-clear-printed').onclick=()=>run(async()=>{if(!state.data?.counts.printed)return;const asOf=state.data.asOf;if(!await confirmModalAsync('Clear Printed Jobs',`Remove printed jobs from this queue snapshot?` )||!active())return;const r=await printQueueAction({action:'clearPrinted',asOf});await savedRefresh(`Cleared ${r.count} printed jobs.`);});
    $('#pq-prev').onclick=()=>run(async()=>{state.page--;await refresh();});$('#pq-next').onclick=()=>run(async()=>{state.page++;await refresh();});
    container.querySelectorAll('.pq-tab').forEach(tab=>tab.onclick=()=>run(async()=>{state.tab=tab.dataset.tab;state.page=1;container.querySelectorAll('.pq-tab').forEach(b=>{b.classList.toggle('active',b===tab);b.setAttribute('aria-selected',String(b===tab));});await refresh();}));
    function broadcast(e){if(e.detail?.store!=='printQueue'||state.pending||!active())return;clearTimeout(timer);timer=setTimeout(()=>run(refresh),150);}
    window.addEventListener('igs-broadcast',broadcast);
    await run(refresh);
  }
  const printCSS=`*{box-sizing:border-box;margin:0;padding:0}body{background:white;font-family:Arial,Helvetica,sans-serif}.pq-print-sheet{display:flex;flex-wrap:wrap;gap:0}.pq-label-cell{background:white;border:0.3mm solid #aaa;padding:1.5mm;overflow:hidden;display:flex;flex-direction:column;gap:0.5mm;break-inside:avoid;page-break-inside:avoid}.pq-label-name{font-size:7pt;font-weight:700;line-height:1.2;word-break:break-word}.pq-label-row2{display:flex;justify-content:space-between;align-items:center}.pq-label-sku{font-size:5.5pt}.pq-label-price{font-size:11pt;font-weight:900}.pq-label-barcode-row{display:flex;align-items:center;gap:1.5mm;flex:1;overflow:hidden}.pq-barcode-container{min-width:0;overflow:hidden;flex:1}.pq-label-barcode{width:100%;height:auto;max-height:12mm;display:block}.pq-case-barcode{width:100%;max-height:5mm}.pq-barcode-text{font-size:5pt;text-align:center;font-family:monospace;line-height:1;white-space:nowrap;overflow:hidden}.pq-label-loc{font-size:5pt;display:flex;justify-content:space-between;border-top:0.3mm solid #ddd;padding-top:0.5mm}@media print{@page{margin:3mm;size:auto}body{margin:0}}`;
  async function exportQueueXLSX(jobs) {
    const XLSX = await window.IGSExcel.load();
    const COLS = [
      'id','itemName','sku','barcode','caseBarcode',
      'price','caseQty','zone','shelf',
    ];
    const ws = XLSX.utils.json_to_sheet(
      jobs.map(j => Object.fromEntries(COLS.map(k => [k, j[k] ?? ''])))
    );
    // Set column widths
    ws['!cols'] = [8,24,12,18,18,10,10,14,14].map(w => ({ wch: w }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Print Queue');
    XLSX.writeFile(wb, `igs-print-queue-${new Date().toISOString().slice(0,10)}.xlsx`);
    showToast(`Exported ${jobs.length} label${jobs.length !== 1 ? 's' : ''} as XLSX.`, 'success');
  }

  function exportQueueCSV(jobs) {
    const COLS = [
      'id','itemName','sku','barcode','caseBarcode',
      'price','caseQty','zone','shelf',
    ];
    const escape = v => {
      if (v == null) return '';
      const raw = String(v);
      const s = /^[\s\u0000-\u001f]*[=+@-]/.test(raw) ? "'" + raw : raw;
      return s.includes(',') || s.includes('"') || /[\r\n]/.test(s)
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const rows = [COLS.join(',')];
    for (const j of jobs) {
      rows.push(COLS.map(k => escape(j[k])).join(','));
    }
    downloadCSV(`igs-print-queue-${new Date().toISOString().slice(0,10)}.csv`, rows.join('\n'));
    showToast(`Exported ${jobs.length} label${jobs.length !== 1 ? 's' : ''} as CSV.`, 'success');
  }

  window.IGSLabels={buildLabelEl};
  window.IGS_PAGES=window.IGS_PAGES||{};
  window.IGS_PAGES.print={init};
})();
