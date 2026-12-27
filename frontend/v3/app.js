'use strict';
(() => {
const $=s=>document.querySelector(s);
let view,page;
const dialog=document.createElement('dialog');
dialog.className='modal stock-page';
dialog.setAttribute('aria-labelledby','edit-title');
dialog.innerHTML=`<form id="edit"><div class="modal-header"><h2 id="edit-title"></h2></div>
  <div class="modal-form"><div id="fields"></div><p role="alert"></p>
  <div class="modal-footer"><button type="button" class="btn btn-secondary" id="dismiss">Cancel</button>
  <button class="btn btn-primary" id="submit">Save</button></div></div></form>`;
document.body.append(dialog);
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const today=()=>new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
const state={code:'',cart:new Map(),orderPage:0,historyPage:0,orderQuery:'',limit:10,sort:'name|asc',department:'',filter:'',reviewPage:0,query:'',page:0,supplier:'',due:today(),selected:new Set(),session:null};
const unitScale=unit=>unit==='lb'?1000:1;
const quantity=(value,unit)=>unit==='lb'?(value/unitScale(unit)).toFixed(3)+' lb':value+' '+unit;
function amount(value,unit){
  if(!value.trim()) throw Error('Enter a quantity');
  const n=Number(value)*unitScale(unit);
  if(!Number.isSafeInteger(Math.round(n))||Math.abs(Math.round(n)-n)>1e-7) throw Error('Use whole units or up to three decimals for pounds');
  return Math.round(n);
}
function notice(message,error=false){
  if(message)window.showToast(message,error?'error':'success');
}
async function request(path,data){
  const retryable=path==='v3/actions';
  let response,json;
  try{
    const options=data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{};
    if(retryable)options.signal=AbortSignal.timeout(20000);
    response=await fetch('/api/'+path,options);
    if(response.status===401){
      location.replace('/login.html'+(location.pathname==='/phone.html'?'?phone=1':''));
      throw Error('Sign in again');
    }
    if([502,503,504].includes(response.status))throw Error('Server unavailable');
    json=await response.json();
  }catch(error){
    if(response?.status===401)throw error;
    if(retryable)throw Object.assign(Error('Save not confirmed. Check your connection, then retry this same change.'),{retryable:true});
    throw Error('Cannot reach inventory. Check your connection and try again.');
  }
  if(!response.ok) throw Error(json.error||'Request failed');
  return json;
}
const get=path=>request('v3/'+path);
const pending=new Map();
async function save(action,data){
  const key=JSON.stringify([action,data]);
  if(!pending.has(key)) pending.set(key,crypto.randomUUID());
  const result=await request('v3/actions',{action,...data,operationId:pending.get(key)});
  pending.delete(key);
  return result;
}
const button=(name,action,id='',style='plain')=>`<button class="btn btn-sm ${style?'btn-secondary':'btn-primary'}" data-act="${action}" data-id="${esc(id)}">${esc(name)}</button>`;
const field=(title,name,type='text',value='',attrs='required')=>`<div class="form-group"><label>${esc(title)}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label></div>`;
const select=(title,name,items,value)=>`<div class="form-group"><label>${title}<select name="${name}">${items.map(i=>`<option value="${esc(i.id)}" ${i.id===value?'selected':''}>${esc(i.name)}</option>`).join('')}</select></label></div>`;
const table=(headers,rows)=>rows.length?`<div class="table-wrapper"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`:'<p>No records yet.</p>';
const suppliers=()=>select('Supplier','supplier',[{id:'',name:'Choose supplier'},...state.data.suppliers],state.supplier);
function edit(title,fields,commit,label='Save'){
  $('#edit h2').textContent=title;
  $('#fields').innerHTML=fields;
  $('#submit').textContent=label;
  $('#submit').hidden=!commit;
  $('#edit p[role=alert]').textContent='';
  dialog.showModal();
  $('#edit').onsubmit=async e=>{
    e.preventDefault();
    if(!commit||$('#submit').disabled)return;
    $('#submit').disabled=true;
    try{
      await commit(Object.fromEntries(new FormData(e.target)));
      dialog.close();
      notice('Saved');
      await render();
    }catch(err){
      if(!dialog.open)return fail(err);
      $('#edit p[role=alert]').textContent=err.message;
      $('#submit').textContent=err.retryable?'Retry save':label;
    }
    finally{$('#submit').disabled=false;}
  };
}
$('#dismiss').onclick=()=>dialog.close();
const departments=value=>select('Department','department',[{id:'',name:'No department'},...state.data.departments],value);
const can=permission=>window.IGSAuth.hasPermission(permission);
async function maintenance(panel,tab){
  const data=await get('maintenance');
  const card=document.createElement('article');
  card.className='settings-card';
  card.innerHTML=tab==='system'?
    `<h3>Local inventory server</h3><p>SQLite v${data.version} · ${(data.size/1048576).toFixed(2)} MiB · Integrity check ${esc(data.checked)}</p>
      <p>Office and phone share one stock ledger. The phone interface is available on this computer.</p>
      <a class="btn btn-secondary" href="/phone.html">Open phone interface</a>`:
    `<h3>Encrypted backups</h3><p>Seven automatic daily snapshots are retained. Manual backups stay in the Docker backup volume.</p>
    <button class="btn btn-primary">Create verified backup</button><p role="status"></p>
    <ul>${data.archives.map(name=>'<li>'+esc(name)+'</li>').join('')}</ul>`;
  if(tab==='data')card.querySelector('button').onclick=async e=>{
    const btn=e.currentTarget;
    btn.disabled=true;
    try{
      const result=await request('v3/backup',{});
      card.querySelector('[role=status]').textContent='Verified '+result.name;
    }catch(err){fail(err);}finally{btn.disabled=false;}
  };
  panel.replaceChildren(card);
}
function mapPage(data){
  state.map=data;
  return `<div class="bar"><h2 class="page-title">Floor map</h2>${can('settings.manage')?button('Add shelf','shelf'):''}</div>
    <p>Place products from Inventory → Shelf. Each balance covers the whole store, even when a product has multiple shelves.</p>
    <div class="map-scroll"><div class="floor-grid">${data.shelves.map((s,index)=>
      `<button class="btn btn-secondary" style="grid-column:${s.x+1};grid-row:${s.y+1}" data-act="showShelf" data-id="${index}">${esc(s.zone)} · ${esc(s.name)} (${data.items.filter(i=>i.location_id===s.id).length})</button>`).join('')}</div></div>
    <div id="shelf-details"></div>`;
}
function showShelf(index){
  const shelf=state.map.shelves[index];
  const rows=state.map.items.filter(i=>i.location_id===shelf.id);
  $('#shelf-details').innerHTML=`<div class="bar"><h3>${esc(shelf.name)}</h3>
    ${can('settings.manage')?button('Edit shelf','shelf',index)+button('Remove empty shelf','removeShelf',index):''}</div>`+
    table(['Product','Store balance'],rows.map(i=>[esc(i.name),quantity(i.quantity,i.stock_unit)]));
}
function photo(item){
  return item.photo?`<img src="/api/v3/image/${item.id}?v=${esc(item.photo)}" alt="" loading="lazy" width="42" height="42" style="object-fit:contain;vertical-align:middle">`:'';
}
function reportTools(){
  return `<article><h3>Stock movement by posting date (UTC)</h3>
    <div class="bar">${field('From','from','date','','')}${field('Through','through','date',today())}
    ${field('Item or department','term','search','','')}
    ${select('Show','filter',[{id:'all',name:'All items'},{id:'negative',name:'Negative stock'},{id:'waste',name:'Waste'},{id:'expiry',name:'Current expiry dates'},{id:'sales',name:'Sales'}])}
    ${button('Run report','analysis')}</div><div id="analysis"></div></article>`;
}
const columns=['Item','Department','Unit','Opening','Receipts','Sold','Waste','Adjustments','Closing','Current expiry'];
function displayReport(){
  const rows=state.report;
  const offset=state.reportPage*50;
  $('#analysis').innerHTML=`<div class="bar">${rows.length} items ${offset?button('Previous','previousReport'):''}
    ${offset+50<rows.length?button('Next','nextReport'):''}${button('Export CSV','csv')}</div>`+
    table(columns,rows.slice(offset,offset+50).map(row=>row.map(esc)));
}
function downloadReport(){
  const csv=[columns,...state.report].map(row=>row.map(value=>{
    let text=String(value??'');
    if(typeof value==='string'&&/^\s*[=+@-]/.test(text))text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
  const link=document.createElement('a');
  link.download='stock-movements.csv';
  link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function captureOrder(){
  for(const o of state.orderData.offers){
    const cases=Number($('#cases'+o.id).value);
    const loose=amount($('#units'+o.id).value||'0',o.stock_unit);
    if(!Number.isSafeInteger(cases)||cases<0||loose<0)throw Error('Enter non-negative quantities and whole cases');
    if(!cases&&!loose){state.cart.delete(o.id);continue;}
    const old=state.cart.get(o.id);
    if(old&&(old.revision!==o.revision||old.pack!==o.units_per_case||old.incoming!==o.incoming))
      throw Error('Stock changed. Clear the draft and review quantities.');
    state.cart.set(o.id,{offer:o.id,incoming:o.incoming,revision:o.revision,pack:o.units_per_case,cases,loose});
  }
}

function inventory(d){
  const root=document.createElement('div');
  root.innerHTML=renderInventoryView(false,false);
  const find=selector=>root.querySelector(selector);
  // Reuse the office toolbar and grid. V3 has its own item and stock dialogs.
  const title=find('.page-title'),tools=find('.toolbar'),grid=find('.table-wrapper');
  root.replaceChildren(title,tools,find('#inv-pagination-info'),grid,find('#inv-pagination'));

  tools.querySelectorAll('#filter-zone,#filter-subdepartment,#btn-scan-close,#btn-import,#btn-export').forEach(el=>el.remove());
  const search=find('#search-input');
  search.setAttribute('value',state.query);
  search.insertAdjacentHTML('afterend',button('Search','find'));
  for(const [id,rows,value] of [['filter-supplier',d.suppliers,state.filter],['filter-department',d.departments,state.department]]){
    const filter=find('#'+id);
    rows.forEach(row=>filter.add(new Option(row.name,row.id,row.id===value)));
  }
  for(const [id,value] of [['sort-select',state.sort],['per-page-select',state.limit]]){
    for(const option of find('#'+id).options)option.defaultSelected=option.value===String(value);
  }
  find('#btn-scan').dataset.act='scan';
  find('#btn-add-item').dataset.act='item';
  find('#btn-import-trigger').replaceWith(Object.assign(document.createElement('a'),{
    href:'#import',className:'btn btn-secondary',textContent:'⬆ Import invoice'}));
  tools.insertAdjacentHTML('beforeend',button('Add supplier','supplier'));
  const info=find('#inv-pagination-info');
  info.style.display='block';
  info.textContent=d.total?('Showing '+(1+state.page*state.limit)+'–'+(state.page*state.limit+d.items.length)+' of '+d.total):'0 items';
  find('thead tr').innerHTML=['Name','SKU / Barcode','Supplier','Department','Qty','Nearest Expiry','Actions'].map(h=>'<th>'+h+'</th>').join('');
  find('tbody').innerHTML=d.items.map(i=>`<tr>
    <td><label><input type="checkbox" aria-label="Select ${esc(i.name)}" data-item="${i.id}" ${state.selected.has(i.id)?'checked':''}> ${photo(i)} <strong>${esc(i.name)}</strong><small>${esc(i.shelves)}</small></label></td>
    <td>${esc(i.sku)}<br>${esc(i.codes)}</td><td>${esc(i.supplier||'—')}</td><td>${esc(i.department||'—')}</td>
    <td>${quantity(i.quantity,i.stock_unit)}</td><td>${esc(i.expiry||'—')}</td>
    <td>${button('Edit','details',i.id)+button('Adjust','adjust',i.id)+button('Manage','manage',i.id)+button('History','history',i.id)+button('Label','label',i.id)+button('Photo','photo',i.id)+button('Shelf','placement',i.id)}</td></tr>`).join('')||
      '<tr><td class="empty-row" colspan="7">No items found.</td></tr>';
  const pager=find('#inv-pagination');
  pager.style.display='flex';
  pager.innerHTML=`${state.page?button('Previous','prev'):''} Page ${state.page+1} ${d.more?button('Next','next'):''}
    ${button('Count selected ('+state.selected.size+')','start')+button('Save selection as template','template')+button('Group POS code','group')}`;

  return root.innerHTML;
}

function activity(rows){
  return '<h2 class="page-title">Activity</h2><p>Latest 100 stock movements</p>'+
    table(['Posted UTC','Item','Change','Source'],rows.map(x=>[esc(x.posted_at),esc(x.name),quantity(x.quantity_change,x.stock_unit),
      esc(x.reason||(x.receipt_line_id?'Receipt':x.count_entry_id?'Count':'POS sale'))]));
}
function printSheet(content){
  const area=document.createElement('div');
  area.id='pq-print-area';
  area.append(content);
  document.body.append(area);
  try{window.print();}finally{area.remove();}
}

function importScreen(plu){
  const controls=plu?
    '<p>Choose a PLU movement report (.ttx). The first report sets the baseline. Import later reports in printed date order.</p>'+
    field('PLU report','file','file','','required accept=".ttx"'):
    suppliers()+field('Invoice CSV','file','file','','required accept=".csv"')+
    `<label><input type="checkbox" name="receive"> Goods arrived with this invoice. Receive unmatched lines now.</label>
    <label><input type="checkbox" name="cartons" checked> Hold 10 PK lines for carton review</label>
    ${field('Optional invoice line and receipt ID pairs, e.g. 1=42,2=51','matches','text','','')}`;
  return `<article><h2>${plu?'Import PLU movement':'Import supplier invoice'}</h2>
    <form id="upload">${controls}<button class="btn btn-primary">Preview</button></form></article>`;
}
async function preview(e){
  e.preventDefault();
  const form=new FormData(e.target),file=form.get('file');
  const plu=page==='pos-import';
  if(plu&&!/\.ttx$/i.test(file.name))throw Error('Choose a .ttx PLU report');
  if(!plu&&!/\.csv$/i.test(file.name))throw Error('Choose an invoice CSV');
  if(!plu&&!form.get('supplier'))throw Error('Choose an invoice supplier');
  if(file.size>12*1024*1024) throw Error('Maximum file size is 12 MiB');
  const content=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(Error('File read failed'));
    reader.readAsDataURL(file);
  });
  const matches={};
  if(!plu&&form.get('matches').trim()) for(const pair of form.get('matches').split(',')){
    const m=pair.trim().match(/^(\d+)=(\d+)$/);
    if(!m)throw Error('Use invoice line=receipt line');
    matches[m[1]]=Number(m[2]);
  }
  const data=plu?{name:file.name,content}:{name:file.name,content,supplier:form.get('supplier'),cartons:form.has('cartons'),receive:form.has('receive'),matches};
  const result=await request('v3/imports',data);
  if(!view?.contains(e.target))return;
  if(result.duplicate)return notice('Already imported. No stock changed.');
  edit('Confirm import',`<p>${esc(file.name)} · ${esc(result.date)} · ${result.rows} rows</p>`+
    (result.summary.length?table(['Status','Lines'],result.summary.map(r=>[esc(r.status),r.lines])):'<p>No changes. Baseline or unchanged counters.</p>'),
    ()=>request('v3/imports',{...data,previewKey:result.previewKey}),'Import');
}
function counts(d){
  return `<h2 class="page-title">Counts</h2><p>Select products in Inventory or start a saved template. Count every location before finalizing.</p>
    <div class="bar">${button('Count selection ('+state.selected.size+')','start')}${d.templates.map(t=>button(t.name,'start',t.id)).join('')}</div>
    ${d.sessions.map(s=>button('Resume #'+s.id,'resume',s.id)).join(' ')}<div id="session"></div>`;
}
function sessionContent({entries,groups}){
  return `<article><div class="bar"><h2>Session #${state.session}</h2>${button('Review count','finish','','')}</div>
    <p>${entries.filter(e=>e.counted_at).length} of ${entries.length} counted. Blank items stay unchanged.</p></article>
    <div class="grid">${entries.map(e=>`<article><h3>${esc(e.name)}</h3>
    ${e.previous?`<p>Last count ${quantity(e.previous.observed_quantity,e.stock_unit)} · ${esc(e.previous.counted_at.slice(0,10))}</p>`:''}
    <p>Expected ${quantity(e.expected_quantity,e.stock_unit)}<br>Counted ${e.counted_at?quantity(e.observed_quantity,e.stock_unit):'—'}</p>
    <p>${esc(e.places)}</p>${button(e.baseline_revision!==e.revision?'Restart count':'Count location','observe',e.id,'')}</article>`).join('')}</div>`;
}
function orders({offers,orders,history,coverage,total}){
  return `<div class="bar">${button('Add supplier','supplier')}</div>
    <div class="bar">${suppliers()}${field('Due by','due','date',state.due)}${field('Product or SKU','orderQuery','search',state.orderQuery,'')}${button('Load sheet','load')}</div>
    <div class="bar">${total} offers · page ${state.orderPage+1} · ${state.cart.size} retained lines
    ${state.orderPage?button('Previous','orderPrev'):''}${total>(state.orderPage+1)*50?button('Next','orderNext'):''}${button('Clear draft inputs','orderClear')}</div>
    <p>Posted sales through ${esc(coverage.end_date||'no report')}. ${coverage.start_date?'Since '+esc(coverage.start_date):'No complete interval within seven days.'} ${coverage.complete?'':'Incomplete week.'} Pending changes excluded.</p>
    <p>Suggestions use target minus on hand and incoming stock due by this date. Enter quantities explicitly.</p>
    ${table(['Item','On hand','Last count','Estimated use¹','Sold','Incoming','Case size','Target','Suggested cases','Order cases','Loose units'],offers.map(o=>[
      esc(o.name)+'<small>'+esc(o.supplier_sku)+'</small><small>'+esc(o.warnings.join(' · '))+'</small>'+
        o.pendingGroups.map(g=>'<small>PLU '+esc(g.pos_code)+' · '+g.qty+' shared</small>').join(''),quantity(o.quantity,o.stock_unit),
      o.count?quantity(o.count.observed_quantity,o.stock_unit)+' · '+esc(o.count.counted_at.slice(0,10)):'—',
      o.count?.previous_at?quantity(o.count.estimated_use,o.stock_unit)+'<small>since '+esc(o.count.previous_at.slice(0,10))+'</small>':'—',o.sold===null?"—":quantity(o.sold,o.stock_unit),quantity(o.incoming,o.stock_unit),quantity(o.units_per_case,o.stock_unit),o.target_quantity==null?'—':quantity(o.target_quantity,o.stock_unit),
      o.suggested??'Review',`<input type="number" min="0" aria-label="Cases" id="cases${o.id}" value="${state.cart.get(o.id)?.cases||''}">`,
      `<input type="number" min="0" aria-label="Loose units" id="units${o.id}" value="${(state.cart.get(o.id)?.loose||0)/unitScale(o.stock_unit)||''}" step="${o.stock_unit==='lb'?'0.001':'1'}">`]))}
    <p>¹ Between physical counts, including receipts and known adjustments. Unexplained losses can be included. Do not add this to posted sales.</p>
    ${field('Order notes or override reason','orderReason','text',state.reason||'','maxlength="180"')}
    ${offers.length||state.cart.size?button('Save draft','order','',''):''}
    ${history.openCount?'<h3>Open orders ('+history.openCount+')</h3>':''}
    ${orders.slice(0,history.openCount).map(orderCard).join('')}
    ${history.total?`<div class="bar" id="order-history">
      <h3>Closed orders (${history.total})</h3>
      ${history.page?button('Newer orders','historyPage',history.page-1):''}
      Page ${history.page+1} of ${history.pages}
      ${history.page+1<history.pages?button('Older orders','historyPage',history.page+1):''}
    </div>`:''}
    ${orders.slice(history.openCount).map(orderCard).join('')}`;
}
function orderCard(o){
  return `<article><div class="bar"><h3>Order #${o.id} · ${esc(o.status)} · ${esc(o.due_date)}</h3>
    ${o.status==='draft'?button('Mark placed','place',o.id):''}
    ${['placed','partial'].includes(o.status)?button('Receive','receive',o.id):''}
    ${!['received','cancelled'].includes(o.status)?button('Cancel order','cancel',o.id):''}${button('Print','print',o.id)}</div>
    <p>${esc(o.reason)}</p>
    ${table(['Product','Supplier SKU','Cases','Ordered','Outstanding'],o.lines.map(l=>[esc(l.item_name),esc(l.supplier_sku),l.cases_ordered,quantity(l.ordered_quantity,l.stock_unit),l.outstanding_quantity==null?'—':quantity(l.outstanding_quantity,l.stock_unit)]))}</article>`;
}
function review(r){
  state.reviews=r;
  return `<h2 class="page-title">Reconcile</h2><p>Pending changes do not affect stock. Review page ${state.reviewPage+1}.</p>
    <div class="bar">${state.reviewPage?button('Previous','backReview'):''}${r.held.length===100||r.pos.length===100?button('Next','moreReview'):''}</div>
    <h2>Unmatched deliveries</h2>${table(['Receipt line','Reference','Item','Available stock units'],r.receipts.map(x=>[x.id,esc(x.reference),esc(x.name),quantity(x.available,x.stock_unit)]))}
    <div class="bar"><h2>Held invoice lines</h2>${button('Review selected invoices','bulkInvoice')}</div>${table(['Line','Item','Cases','Pack','Reason','Action'],r.held.map(x=>[`<input type="checkbox" data-review="invoice" value="${x.id}"> ${x.id}`,esc(x.name),x.purchase_quantity,x.units_per_case,esc(x.review_reason),button('Review line','invoiceReview',x.id)]))}
    <div class="bar"><h2>Pending POS changes</h2><input type="search" id="review-code" placeholder="Exact PLU" value="${esc(state.code)}">${button('Filter','filterCode')}${button('Review selected sales','bulkPos')}</div>${table(['Report','Code','Status','Change','Action'],r.pos.map(x=>[`${x.status==='group'?'':'<input type="checkbox" data-review="pos" value="'+x.id+'">'} ${esc(x.report_date)}`,esc(x.pos_code),esc(x.status),quantity(x.measure==='lb'?x.weight_change_milli_lb:x.quantity_change,x.measure),x.status==='group'?'Allocate in Counts':button('Review sale','posReview',x.id)]))}
    <h2>Import history</h2>${table(['Date','Filename','Rows'],r.files.map(x=>[esc(x.business_date),esc(x.filename),x.source_rows]))}`;
}
let generation=0;
async function render(){
  if(!view)return;
  const ticket=++generation;
  const params=new URLSearchParams({q:state.query,page:state.page,limit:state.limit,sort:state.sort,department:state.department,supplier:state.filter});
  const d=await get('inventory?'+params);
  if(ticket!==generation)return;
  state.data=d;
  let html;
  if(page==='orders'){
    const data=await get('orders?'+new URLSearchParams({supplier:state.supplier,due:state.due,page:state.orderPage,historyPage:state.historyPage,q:state.orderQuery}));
    if(ticket!==generation)return;
    state.orderData=data;
    html=orders(data);
  }else if(page==='invoices'||page==='pos-import')html=importScreen(page==='pos-import');
  else if(page==='map')html=mapPage(await get('map'));
  else if(page==='activity')html=activity(await get('activity'));
  else if(page==='reports'||page==='reconciliation'){
    const data=await get('reports?page='+state.reviewPage+'&code='+encodeURIComponent(state.code));
    if(ticket!==generation)return;
    html=page==='reports'?'<h2 class="page-title">Reports</h2>'+reportTools()+'<h3>Import history</h3>'+
      table(['Date','Filename','Rows'],data.files.map(x=>[esc(x.business_date),esc(x.filename),x.source_rows]))+
      '<h3>Unmatched deliveries</h3>'+table(['Reference','Item','Available stock units'],data.receipts.map(x=>[esc(x.reference),esc(x.name),quantity(x.available,x.stock_unit)])):review(data);
  }
  else if(page==='counts'){
    html=counts(d);
    if(state.session){
      const data=await get('count?id='+state.session);
      if(ticket!==generation)return;
      state.count=data;
      html+=sessionContent(data);
    }
  }else html=inventory(d);
  if(ticket!==generation)return;
  view.innerHTML=html;
  const rights={supplier:'settings.manage',item:'items.create',details:'items.edit',photo:'items.edit',
    adjust:'inventory.write',placement:'settings.manage',group:'pos.manage',label:'print.manage',
    start:'stock.count',template:'stock.count',order:'orders.manage',place:'orders.manage',cancel:'orders.manage',
    receive:'stock.receive',posReview:'pos.manage',bulkPos:'pos.manage',invoiceReview:'invoices.import',bulkInvoice:'invoices.import'};
  for(const btn of view.querySelectorAll('[data-act]')){
    const right=rights[btn.dataset.act];
    if(right&&!can(right))btn.remove();
  }
  if(!can('stock.count'))view.querySelectorAll('[data-item]').forEach(el=>el.remove());
  const upload=view.querySelector('#upload');
  if(upload)upload.onsubmit=e=>preview(e).catch(fail);
}
const fail=e=>notice(e.message,true);
function startCount(template){
  return save('count',template?{template}:{items:[...state.selected]}).then(r=>{
    state.session=r.id;
    state.selected.clear();
    if(page==='counts')return render();
    location.hash='counts';
  });
}
async function act(btn){
  const id=Number(btn.dataset.id), action=btn.dataset.act;
  const item=state.data.items.find(i=>i.id===id);
  switch(action){
    case 'showShelf':return showShelf(id);
    case 'shelf':{
      const s=btn.dataset.id?state.map.shelves[id]:{};
      return edit('Shelf',field('Name','name','text',s.name)+field('Zone','zone','text',s.zone)+
        field('Column (1–8)','x','number',(s.x??0)+1,'min="1" max="8" required')+
        field('Row (1–8)','y','number',(s.y??0)+1,'min="1" max="8" required'),
        f=>save('shelf',{id:s.id,...f,x:Number(f.x)-1,y:Number(f.y)-1}));
    }
    case 'removeShelf':return edit('Remove shelf?',esc(state.map.shelves[id].name),()=>save('removeShelf',{id:state.map.shelves[id].id}),'Remove');
    case 'placement':{
      const {shelves}=await get('map');
      if(!shelves.length)throw Error('Add a shelf in Map first');
      return edit(item.name,select('Shelf','shelf',shelves.map(s=>({...s,name:s.zone+' · '+s.name})))+
        '<label><input type="checkbox" name="remove"> Remove this placement</label>',
        f=>save('placement',{item:id,shelf:f.shelf,remove:!!f.remove}));
    }
    case 'photo':return edit(item.name,photo(item)+field('Choose photo','image','file','','accept="image/*"')+
      '<label><input type="checkbox" name="remove"> Remove photo</label>',async f=>{
        let content=null;
        if(!f.remove){
          if(!f.image.size||f.image.size>5*1024*1024)throw Error('Choose an image under 5 MiB');
          content=await new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result.split(',')[1]);
            reader.onerror=()=>reject(Error('Image read failed'));
            reader.readAsDataURL(f.image);
          });
        }
        return request('v3/image/'+id,{content,revision:item.photo});
      });
    case 'analysis':{
      const read=name=>view.querySelector('[name='+name+']').value;
      const term=read('term').toLowerCase(),filter=read('filter'),host=view;
      const rows=await get('analysis?'+new URLSearchParams({start:read('from'),end:read('through')}));
      if(host!==view)return;
      state.report=rows.filter(r=>(r.name+' '+(r.department||'')).toLowerCase().includes(term)&&
        ({all:true,negative:r.closing<0,waste:r.wasted>0,expiry:r.expiry,sales:r.sold>0})[filter])
        .map(r=>[r.name,r.department,r.stock_unit,...['opening','received','sold','wasted','adjusted','closing'].map(k=>r[k]/unitScale(r.stock_unit)),r.expiry]);
      state.reportPage=0;
      return displayReport();
    }
    case 'previousReport':state.reportPage--;return displayReport();
    case 'nextReport':state.reportPage++;return displayReport();
    case 'csv':return downloadReport();
    case 'filterCode':state.code=$('#review-code').value.trim();state.reviewPage=0;break;
    case 'bulkInvoice':case 'bulkPos':{
      const kind=action==='bulkInvoice'?'invoice':'pos';
      const ids=Array.from(view.querySelectorAll('[data-review='+kind+']:checked'),el=>Number(el.value));
      if(!ids.length)throw Error('Select lines first');
      const outcomes=[{id:'',name:'Choose a decision'},{id:'acknowledge',name:'Already accounted for · leave stock unchanged'}];
      if(kind==='pos')outcomes.push({id:'group',name:'Queue mapped group for allocation'});
      return edit('Review '+ids.length+' selected lines',select('Resolution','outcome',outcomes)+field('Reason','reason'),
        f=>{if(!f.outcome)throw Error('Choose a resolution');return save('bulkReview',{kind,ids,...f});},'Confirm decisions');
    }

    case 'moreReview':state.reviewPage++;break;
    case 'backReview':state.reviewPage--;break;
    case 'invoiceReview':case 'posReview':{
      const invoice=action==='invoiceReview';
      const row=(invoice?state.reviews.held:state.reviews.pos).find(x=>x.id===id);
      const unit=invoice?row.stock_unit:row.measure;
      const summary=invoice?row.name+' · '+row.barcode+' · '+row.purchase_quantity+' × '+row.units_per_case:row.pos_code+' · '+row.report_date;
      const choices=[{id:'acknowledge',name:'Already accounted for · no stock change'},
        {id:'post',name:invoice?'Post actual delivery or return':'Post mapped sale'},
        invoice?{id:'match',name:'Match existing receipt'}:{id:'group',name:'Queue for group allocation'}];
      return edit('Review #'+id,'<p>'+esc(summary)+'</p><p>Confirm only after checking prior counts and deliveries. Map register codes in Inventory first.</p>'+
        select('Resolution','outcome',[{id:'',name:'Choose action'},...choices])+
        field('Actual stock quantity ('+unit+')','quantity','number','','min="0" step="any"')+
        (invoice?field('Receipt line for matching','receipt','number','',''):'')+field('Reason','reason'),f=>{
          if(!f.outcome)throw Error('Choose a resolution');
          return save('resolve',{id,kind:invoice?'invoice':'pos',outcome:f.outcome,reason:f.reason,
            quantity:amount(f.quantity||'0',unit),receipt:Number(f.receipt||0)});
        },'Confirm decision');
    }
    case 'scan':{
      edit('Scan barcode','<div id="scanPanel"></div><p>Allow camera access or type the code into search.</p>');
      const scanner=window.openInlineScanner($('#scanPanel'),raw=>{
        if(!dialog.open)return;
        dialog.close();
        state.query=String(raw);state.page=0;render().catch(fail);
      },{rawMode:true});
      dialog.addEventListener('close',()=>scanner.stop(),{once:true});
      return;
    }
    case 'find':state.query=$('#search-input').value;state.page=0;break;
    case 'prev':state.page--;break;
    case 'next':state.page++;break;
    case 'supplier':return edit('New supplier',field('Name','name'),async f=>{const saved=await save('supplier',f);if(!state.cart.size){state.supplier=String(saved.id);state.orderPage=0;state.historyPage=0;state.orderQuery='';}});
    case 'item':return newItem();

    case 'details':return edit('Edit Item',field('Name','name','text',item.name)+departments(item.department_id),
      f=>save('details',{...f,item:id,previousName:item.name,previousDepartment:item.department_id}));
    case 'label':{
      const barcode=item.codes?.split(', ')[0];
      if(!barcode)throw Error('Add a barcode in Inventory before printing');
      return window.queueLabel({...item,barcode});
    }
    case 'adjust':return edit('Adjust '+item.name,field('Signed change in '+item.stock_unit,'delta','number','','step="any" required')+
      field('Reason','reason'),f=>save('adjust',{item:id,change:amount(f.delta,item.stock_unit),reason:f.reason,revision:item.revision}));
    case 'manage':return edit(item.name,select('Action','mode',[
      {id:'target',name:'Set order target'},{id:'barcode',name:'Add barcode'},{id:'map',name:'Map register code or carton'},
      {id:'offer',name:'Link supplier'}])+field('Target, barcode, POS code or SKU','value')+
      field('Package size in '+item.stock_unit,'pack','number',1,'step="any"')+field('Package name','packageName','text','Carton','')+suppliers(),f=>{
        const data={item:id};
        if(f.mode==='target')data.target=amount(f.value,item.stock_unit);
        if(f.mode==='barcode')data.barcode=f.value;
        if(f.mode==='map')Object.assign(data,{code:f.value,multiplier:Number(f.pack),packageName:f.packageName});
        if(f.mode==='offer')Object.assign(data,{sku:f.value,pack:amount(f.pack,item.stock_unit),supplier:f.supplier});
        return save(f.mode,data);
      });
    case 'history':{
      const rows=await get('history?item='+id);
      return edit(item.name,table(['Posted UTC','Change','Source'],rows.map(x=>[esc(x.posted_at),quantity(x.quantity_change,item.stock_unit),
        esc(x.reason||['receipt_line','count_entry','allocation','pos_change'].find(k=>x[k+'_id']))])));
    }
    case 'template':return edit('New counting template',field('Name','name'),f=>save('template',{...f,items:[...state.selected]}));
    case 'group':return edit('Group selected items',field('Register code','code')+field('Group name','group'),f=>save('map',{...f,items:[...state.selected]}));
    case 'start':return startCount(id);
    case 'resume':state.session=id;break;
    case 'observe':{
      const row=state.count.entries.find(x=>x.id===id);
      const restart=row.revision!==row.baseline_revision;
      const packages=(row.packages||[]).map(p=>field(p.name+' × '+p.stock_units,'pack'+p.id,'number',0,'min="0"')).join('');
      return edit(row.name,(restart?'<p>Stock changed. Saving replaces all locations for this item. Recount each location.</p>':'')+
        '<p>Reusing a location replaces its previous quantity.</p>'+field('Location','location','text','Floor')+
        packages+field('Loose quantity in '+row.stock_unit,'quantity','number','','required min="0" step="any"'),
        f=>save('observe',{entry:id,version:row.counted_at,revision:row.revision,location:f.location,quantity:amount(f.quantity,row.stock_unit)+(row.packages||[]).reduce((n,p)=>n+Number(f['pack'+p.id])*p.stock_units,0),restart}));
    }
    case 'finish':{
      const counted=state.count.entries.filter(e=>e.counted_at);
      const versions=Object.fromEntries(counted.map(e=>[e.id,e.counted_at]));
      const groups=state.count.groups.map(g=>({...g,lines:counted.filter(e=>g.members.split(',').includes(String(e.item_id)))})).filter(g=>g.lines.length);
      return edit('Confirm all locations counted',table(['Item','Expected','Observed'],counted.map(e=>[esc(e.name),quantity(e.expected_quantity,e.stock_unit),quantity(e.observed_quantity,e.stock_unit)]))+
        '<p>Skipped items stay unchanged. Only allocate sales that belong to this count period. Leave others blank.</p>'+
        groups.map(g=>`<details><summary>${esc(g.name)} · ${g.quantity_change} sales · ${g.report_date}</summary>${g.lines.map(e=>field(e.name,'a'+g.id+'-'+e.id,'number','','min="0"')).join('')}</details>`).join(''),
        async f=>{
          const allocations=groups.map(g=>({change:g.id,lines:g.lines.map(e=>({item:e.item_id,quantity:Number(f['a'+g.id+'-'+e.id])})).filter(l=>l.quantity)})).filter(a=>a.lines.length);
          await save('finalize',{session:state.session,versions,allocations});
          state.session=null;
        },'Finalize');
    }
    case 'orderClear':state.cart.clear();state.reason='';break;
    case 'load':case 'orderPrev':case 'orderNext':case 'historyPage':case 'order':{
      const supplier=view.querySelector('[name=supplier]').value,due=view.querySelector('[name=due]').value;
      captureOrder();
      state.reason=view.querySelector('[name=orderReason]').value.trim();
      if(supplier!==state.supplier||due!==state.due){
        if(state.cart.size||action!=='load')throw Error('Clear draft inputs before changing supplier or date, then load the sheet');
        state.historyPage=0;
        state.supplier=supplier;state.due=due;
      }
      if(action==='historyPage'){
        state.historyPage=id;
        await render();
        view.querySelector('#order-history')?.scrollIntoView({block:'center'});
        return;
      }
      if(action==='load'){
        state.orderQuery=view.querySelector('[name=orderQuery]').value;
        state.orderPage=0;
      }else if(action==='order'){
        await save('order',{supplier,due,reason:state.reason,lines:[...state.cart.values()]});
        state.cart.clear();state.reason='';
      }else state.orderPage+=action==='orderPrev'?-1:1;
      break;
    }
    case 'receive':{
      const lines=state.orderData.orders.find(o=>o.id===id).lines.filter(l=>l.outstanding_quantity);
      return edit('Receive order #'+id,field('Delivery reference','reference')+field('Date','date','date',today())+
        lines.map(l=>field(l.item_name+' · due '+quantity(l.outstanding_quantity,l.stock_unit),'q'+l.id,'number','','step="any" min="0"')+field('Expiry (optional)','e'+l.id,'date','','')).join(''),
        f=>save('receive',{order:id,reference:f.reference,date:f.date,lines:lines.map(l=>({id:l.id,expiry:f['e'+l.id],quantity:amount(f['q'+l.id]||'0',l.stock_unit)})).filter(l=>l.quantity)}));
    }
    case 'place':case 'cancel':return edit(action==='place'?'Mark order placed?':'Cancel remaining quantities?','<p>This records your decision locally. No message is sent to the supplier.</p>',()=>save(action,{order:id}),'Confirm');
    case 'print':{
      printSheet(btn.closest('article').cloneNode(true));
      return;
    }
  }
  await render();
}
function bind(view,signal){
view.addEventListener('change',e=>{
  const key={'sort-select':'sort','filter-department':'department','filter-supplier':'filter','per-page-select':'limit'}[e.target.id];
  if(key){
    state[key]=key==='limit'?Number(e.target.value):e.target.value;
    state.page=0;
    render().catch(fail);
    return;
  }
  if(!e.target.matches('[data-item]'))return;
  const id=Number(e.target.dataset.item);
  if(e.target.checked)state.selected.add(id);else state.selected.delete(id);
  $('[data-act=start]').textContent='Count selected ('+state.selected.size+')';
},{signal});
view.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-act]');
  if(!btn)return;
  btn.disabled=true;
  notice('');
  try{await act(btn);}catch(err){fail(err);}finally{btn.disabled=false;}
},{signal});
view.addEventListener('keydown',e=>{if(e.target.id==='search-input'&&e.key==='Enter')$('[data-act=find]').click();},{signal});
}
function phoneItem(panel,item,mode,done){
  panel.className='phone-panel';
  const count=mode==='count';
  const title=count?'Confirm Count':'Confirm Discard';
  const stock=quantity(item.quantity,item.stock_unit);
  const packages=item.packages||[];
  const packFields=packages.map(pack=>field(pack.name+' × '+quantity(pack.stock_units,item.stock_unit),
    'pack'+pack.id,'number','','min="0" step="1" placeholder="0"')).join('');
  const looseLabel=packages.length?'Loose quantity':count?'Total across all locations':'Discard quantity';
  panel.innerHTML=`<div class="phone-item-heading"><div class="phone-item-title">
    ${photo(item)}<h2>${esc(item.name)}</h2><p class="phone-muted">${esc(item.shelves)} ${esc(item.sku)} ${esc(item.codes)}</p></div></div>
    <p>On hand <strong>${stock}</strong></p><p>Nearest expiry ${esc(item.expiry||'—')}</p>`+
    (mode==='search'?'<button class="phone-action" data-action="count">Count</button> <button class="phone-action" data-action="discard">Discard</button>':
      `<form class="phone-form">${packFields}
       ${field(looseLabel+' ('+item.stock_unit+')','quantity','number','','min="0" step="any" '+(packages.length?'placeholder="0"':'required'))}
       ${packages.length?'<output aria-live="polite"></output>':''}
       ${count?'':field('Reason','reason')}<button>Review ${count?'count':'discard'}</button></form>`);
  const form=panel.querySelector('form');
  if(!form)return;
  function total(){
    const fields=packages.map(pack=>form.elements['pack'+pack.id].value);
    const loose=form.elements.quantity.value;
    if(!loose&&!fields.some(Boolean))throw Error('Enter a quantity, including zero for empty stock.');
    const qty=packages.reduce((sum,pack,i)=>sum+amount(fields[i]||'0','each')*pack.stock_units,
      amount(loose||'0',item.stock_unit));
    if(!Number.isSafeInteger(qty)||qty<0)throw Error('Check the quantities');
    return qty;
  }
  if(packages.length)form.oninput=()=>{
    const output=form.querySelector('output');
    try{output.value='Total '+quantity(total(),item.stock_unit);}
    catch{output.value='';}
  };
  form.onsubmit=e=>{
    e.preventDefault();
    try{
      const qty=total();
      if(!count && (!qty||qty>item.quantity)) throw Error('Enter a positive quantity within available stock');
      const reason=form.elements.reason?.value;
      const data={item:item.id,revision:item.revision};
      edit(title,`<p>${esc(item.name)} · On hand ${stock}</p>`+
        (packages.length?'<p>'+(count?'Counted ':'Discarding ')+quantity(qty,item.stock_unit)+'</p>':'')+
        `<p>New balance ${quantity(count?qty:item.quantity-qty,item.stock_unit)}</p>`+
        (count?'<p>Confirm the total includes every location.</p>':'<p>'+esc(reason)+' · Earliest expiry first.</p>'),async()=>{
          if(count)await save('countItem',{...data,quantity:qty});
          else await save('discard',{...data,change:-qty,reason});
          done();
        },title);
    }catch(error){fail(error);}
  };
}
async function addPhoneItem(value){
  try{
    state.data=await get('inventory');
    newItem(value);
  }catch(error){fail(error);}
}
function newItem(value=''){
  const code=/^\d+$/.test(value);
  return edit('Add Item',field('Name','name','text',code?'':value)+departments('')+
    select('Stock unit','unit',['each','pack','lb'].map(id=>({id,name:id})))+
    field('Barcode (optional)','barcode','text',code?value:'','')+field('POS code (optional)','code','text','','')+suppliers()+
    field('Supplier SKU','sku','text','','')+field('Units per case','pack','number',1,'step="0.001"'),f=>
      save('item',{...f,offer:f.supplier?{...f,pack:amount(f.pack,f.unit)}:null}));
}

function mount(main,key){
  main._pageCleanup?.();
  view=main;
  page=key;
  main.classList.add('stock-page');
  const controller=new AbortController();
  main._pageCleanup=()=>{
    controller.abort();
    main._pageCleanup=null;
    if(view!==main)return;
    ++generation;
    view=null;
    dialog.close();
  };
  bind(main,controller.signal);
  return render();
}
const routes={counts:'counts',count:'counts',imports:'invoices',scan:'inventory',receive:'orders'};
window.IGSStock={maintenance,routes,phoneItem,addPhoneItem,mount};
if(!document.body.classList.contains('phone-shell')){
  for(const key of ['inventory','counts','reports','map','activity']){
    window.IGS_PAGES[key]={init:main=>mount(main,key)};
  }
  window.IGS_PAGES.import={init:main=>mount(main,'invoices')};
  window.IGS_PAGES['pos-import']={init:main=>mount(main,'pos-import')};
}
})();
