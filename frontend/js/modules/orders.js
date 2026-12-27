/** Weekly supplier order sheets. On-hand entries are planning snapshots, never stock writes. */
'use strict';
window.IGS_PAGES=window.IGS_PAGES||{};
window.IGS_PAGES.orders={async init(container){
  container.innerHTML=`<div style="max-width:1000px;margin:0 auto;padding:20px 16px">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:20px;flex-wrap:wrap">
      <h2 style="margin:0;font-size:20px">📋 Weekly Order Sheet</h2>
      <span style="font-size:12px;color:var(--color-text-muted)">Build and print your supplier orders</span>
    </div><div id="orders-body">Loading suppliers…</div></div>`;
  if (window.IGSStock) {
    const body=container.querySelector('#orders-body');
    container._pageCleanup=()=>body._pageCleanup?.();
    return window.IGSStock.mount(body,'orders');
  }
  await _ordersInit(container);
}};
var _esc=escHtml;
/** Convert total units to cases and loose units without losing signed or fractional stock. */
function _toCasesUnits(totalUnits,upc){
  const total=Number(totalUnits)||0,pack=Math.max(1,Number(upc)||1);
  const cases=total<0?0:Math.floor(total/pack),units=Number((total-cases*pack).toFixed(8));
  return {cases,units,str:cases?(units?`${cases} cs ${units}`:`${cases} cs`):`${units} units`};
}
/** Convert cases and loose units to a total. */
function _toTotal(cases,units,upc){return Number(cases||0)*Number(upc||1)+Number(units||0);}
function _ordersLocalDate(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}

async function _ordersInit(container){
  const body=container.querySelector('#orders-body');
  const state={disposed:false,generation:0,pending:false,saved:false,page:1,drafts:new Map(),baseline:undefined,data:null,
    canManage:!window.IGSAuth?.hasPermission||window.IGSAuth.hasPermission('orders.manage')};
  container._pageCleanup=()=>{state.disposed=true;state.generation++;};
  let suppliers;
  try{suppliers=await window.DB.getAllSuppliers();}
  catch(err){if(!state.disposed){body.innerHTML=`<p>Error loading suppliers: ${_esc(err.message)}</p>`;window.IGSDiagnostics.capture('orders:suppliers-load',err,{toast:false});}return;}
  if(state.disposed)return;
  if(!suppliers.length){body.innerHTML='<p>No suppliers yet. Add suppliers in Settings, then link items to them.</p>';return;}
  body.innerHTML=`<div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:24px">
    <div style="flex:1;min-width:200px"><label for="orders-supplier-select">Supplier</label>
      <select id="orders-supplier-select" class="worker-select" style="width:100%"><option value="">— Select supplier —</option>${suppliers.map(s=>`<option value="${_esc(s.id)}">${_esc(s.name)}</option>`).join('')}</select></div>
    <div><label for="orders-date">Order Date</label><input type="date" id="orders-date" value="${_ordersLocalDate()}" class="worker-num-input"></div>
    <button id="orders-reload" class="btn btn-secondary" type="button">Reload sheet</button></div>
    <div id="orders-items-area"></div>`;
  const sel=body.querySelector('#orders-supplier-select'),date=body.querySelector('#orders-date'),area=body.querySelector('#orders-items-area'),reload=body.querySelector('#orders-reload');
  function current(version){return !state.disposed&&version===state.generation;}
  function status(message,error=false){const el=area.querySelector('#orders-save-status');if(el){el.textContent=message;el.style.color=error?'var(--color-error)':'var(--color-success)';}}
  function busy(value){state.pending=value;sel.disabled=value;date.disabled=value;reload.disabled=value;area.querySelectorAll('input,button').forEach(el=>{el.disabled=value;});if(!value&&state.data){area.querySelector('#orders-prev').disabled=state.data.page<=1;area.querySelector('#orders-next').disabled=state.data.page*state.data.perPage>=state.data.total;area.querySelector('#orders-save-btn').disabled=state.saved||!state.canManage;}}
  function capture(){state.capture?.();}
  function payload(){
    capture();
    if(!date.value||!/^\d{4}-\d{2}-\d{2}$/.test(date.value))throw Error('Choose a valid order date.');
    const lines=[...state.drafts.values()].map(line=>{
      const out={...line};
      for(const key of ['onHandCases','onHandUnits','orderCases','orderUnits']){
        const raw=String(line[key]??'').trim(),value=raw===''?0:Number(raw);
        if(!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER||(key!=='onHandUnits'&&(!Number.isSafeInteger(value)||value<0)))throw Error('Use nonnegative whole cases and order units. On-hand units may be signed or fractional.');
        out[key]=value;
      }
      return out;
    });
    return {supplierId:sel.value,orderDate:date.value,expectedLastOrderId:state.baseline,expectedLastOrderVersion:state.baselineVersion,lines};
  }
  async function load(page=1){
    const version=++state.generation,id=sel.value;
    if(!id){area.innerHTML='';return;}
    area.innerHTML='<p>Loading items…</p>';
    try{
      const data=await window.DB.getOrderSheet({supplierId:id,page,perPage:25});if(!current(version))return;
      if(state.baseline===undefined){state.baseline=data.lastOrder?.id??null;state.baselineVersion=data.lastOrder?.version??null;}
      if(state.baseline!==(data.lastOrder?.id??null))throw Error('A newer order exists. Reload the sheet before saving. Your draft has been retained.');
      if(state.baselineVersion!==(data.lastOrder?.version??null))throw Error('The previous order changed. Reload the sheet before saving. Your draft has been retained.');
      state.data=data;state.page=data.page;
      if(!data.items.length){area.innerHTML=`<p>No items linked to ${_esc(data.supplier.name)}. Set item suppliers in Inventory.</p>`;return;}
      _renderOrderForm(area,data,state);
      if(state.saved)status('✅ Order saved');
    }catch(err){
      if(!current(version))return;
      if(state.data){_renderOrderForm(area,state.data,state);status(err.message+' Your draft is still available.',true);}
      else area.innerHTML=`<p role="alert">${_esc(err.message)} Use Reload sheet to try again.</p>`;
      window.IGSDiagnostics.capture('orders:load',err,{toast:false});
    }
  }
  state.edit=()=>{state.saved=false;area.querySelector('#orders-save-btn').disabled=!state.canManage;status('');};
  state.pageTo=async page=>{if(state.pending)return;capture();await load(page);};
  state.save=async()=>{
    if(state.pending||state.saved||!state.canManage)return;
    let request;try{request=payload();}catch(err){status(err.message,true);return;}
    const version=state.generation;busy(true);
    try{
      const result=await window.DB.saveOrderSheet(request);if(!current(version))return;
      state.baseline=result.id;state.baselineVersion=result.version??null;state.saved=true;
      // The saved snapshot becomes the next-order baseline without a second save.
      state.data.lastOrder=result;
      state.data.items.forEach(item=>{const d=state.drafts.get(String(item.id));item.lastOrderTotal=d?_toTotal(d.orderCases,d.orderUnits,item.caseQty):item.lastOrderTotal;});
      _renderOrderForm(area,state.data,state);status('✅ Order saved');
    }catch(err){if(!current(version))return;status(err.status===409?err.message:(!err.status||err.status>=500?'Could not confirm the order. Retry the same values or reload to check the last order.':err.message),true);window.IGSDiagnostics.capture('orders:save',err,{toast:false});}
    finally{if(current(version))busy(false);}
  };
  state.print=async()=>{
    if(state.pending)return;let request;try{request=payload();}catch(err){status(err.message,true);return;}
    const version=state.generation;busy(true);
    try{const sheet=await window.DB.previewOrderSheet({...request,...(state.saved?{savedOrderId:state.baseline}:{})});if(!current(version))return;_printOrder(sheet.supplier.name,fmtDate(sheet.orderDate+'T12:00:00'),sheet.lines,sheet.lastOrderDate?fmtDate(sheet.lastOrderDate+'T12:00:00'):null);}
    catch(err){if(current(version)){status(err.message,true);window.IGSDiagnostics.capture('orders:print',err,{toast:false});}}
    finally{if(current(version))busy(false);}
  };
  function reset(){state.drafts.clear();state.capture=null;state.baseline=undefined;state.saved=false;state.data=null;return load(1);}
  sel.addEventListener('change',()=>{if(!state.pending)return reset();});
  date.addEventListener('input',()=>{state.saved=false;if(state.data)state.edit();});
  reload.addEventListener('click',()=>{if(!state.pending)return reset();});
  if(suppliers.length===1){sel.value=String(suppliers[0].id);await reset();}
}

// ─── RENDER ORDER FORM ───────────────────────────────────────────────────────
function _renderOrderForm(container,data,model){
  const lastOrderDateStr=data.lastOrder?fmtDate(data.lastOrder.orderDate||data.lastOrder.orderedAt):null;
  const rows=data.items.map(item=>{
    const upc=item.caseQty,onHand=item.onHand,sold=item.sold;
    return {item,upc,onHand,sold,draft:model.drafts.get(String(item.id))||{},onHandCU:_toCasesUnits(onHand,upc),soldCU:_toCasesUnits(sold,upc),lastCU:item.lastOrderTotal!=null?_toCasesUnits(item.lastOrderTotal,upc):null};
  });
  container.innerHTML = `
    <p style="font-size:12px;color:var(--color-text-muted)">On-hand entries are notes for this order. Use Stock Count to update inventory.</p>
    <div style="overflow-x:auto;-webkit-overflow-scrolling:touch">
      <table id="orders-table" style="width:100%;border-collapse:collapse;font-size:14px">
        <thead>
          <tr style="background:var(--color-surface-offset);text-align:left">
            <th style="padding:10px 12px;font-weight:600;white-space:nowrap;min-width:160px">Item</th>
            <th style="padding:10px 8px;font-weight:600;white-space:nowrap;text-align:center">UPC<br><small style="font-weight:400;color:var(--color-text-muted)">/case</small></th>
            <th style="padding:10px 8px;font-weight:600;white-space:nowrap;text-align:center" colspan="2">On Hand<br><small style="font-weight:400;color:var(--color-text-muted)">cs + units</small></th>
            <th style="padding:10px 8px;font-weight:600;white-space:nowrap;text-align:center">Sold<br><small style="font-weight:400;color:var(--color-text-muted)" title="All-time unit sales at the active site">site POS</small></th>
            <th style="padding:10px 8px;font-weight:600;white-space:nowrap;text-align:center">Last Order<br><small style="font-weight:400;color:var(--color-text-muted)">${lastOrderDateStr ? _esc(lastOrderDateStr) : '—'}</small></th>
            <th style="padding:10px 8px;font-weight:600;white-space:nowrap;text-align:center" colspan="2">Order Qty<br><small style="font-weight:400;color:var(--color-text-muted)">cs + units</small></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r, idx) => `
            <tr data-idx="${idx}" data-item-id="${_esc(r.item.id)}" data-upc="${r.upc}"
                style="border-bottom:1px solid var(--color-border);${idx%2===1?'background:var(--color-surface)':''}">
              <td style="padding:10px 12px">
                <div style="font-weight:500;line-height:1.3">${_esc(r.item.name)}</div>
                ${r.item.sku ? `<div style="font-size:11px;color:var(--color-text-muted)">${_esc(r.item.sku)}</div>` : ''}
              </td>
              <td style="padding:8px;text-align:center;color:var(--color-text-muted)">${r.upc}</td>
              <!-- On Hand: cs input + units input -->
              <td style="padding:8px 4px;text-align:right">
                <input type="number" min="0" step="1" class="oh-cases" data-idx="${idx}"
                  value="${_esc(String(r.draft.onHandCases ?? r.onHandCU.cases))}"
                  style="width:54px;padding:6px 4px;border-radius:6px;border:1px solid var(--color-border);background:var(--color-surface-2);color:var(--color-text);text-align:center;font-size:14px"
                  placeholder="cs">
              </td>
              <td style="padding:8px 4px;text-align:left">
                <input type="number" step="any" class="oh-units" data-idx="${idx}"
                  value="${_esc(String(r.draft.onHandUnits ?? r.onHandCU.units))}"
                  style="width:54px;padding:6px 4px;border-radius:6px;border:1px solid var(--color-border);background:var(--color-surface-2);color:var(--color-text);text-align:center;font-size:14px"
                  placeholder="un">
              </td>
              <!-- Sold -->
              <td style="padding:8px;text-align:center;color:var(--color-text-muted);white-space:nowrap">
                ${r.soldCU.str}
              </td>
              <!-- Last Order -->
              <td style="padding:8px;text-align:center;color:var(--color-text-muted);white-space:nowrap">
                ${r.lastCU ? r.lastCU.str : '—'}
              </td>
              <!-- Order Qty: cs input + units input -->
              <td style="padding:8px 4px;text-align:right">
                <input type="number" min="0" step="1" class="ord-cases" data-idx="${idx}"
                  value="${_esc(String(r.draft.orderCases ?? (r.lastCU ? r.lastCU.cases : '')))}"
                  style="width:54px;padding:6px 4px;border-radius:6px;border:1px solid var(--color-border);background:var(--color-surface-2);color:var(--color-text);text-align:center;font-size:14px;font-weight:600"
                  placeholder="cs">
              </td>
              <td style="padding:8px 4px;text-align:left">
                <input type="number" min="0" step="1" class="ord-units" data-idx="${idx}"
                  value="${_esc(String(r.draft.orderUnits ?? (r.lastCU ? r.lastCU.units : '')))}"
                  style="width:54px;padding:6px 4px;border-radius:6px;border:1px solid var(--color-border);background:var(--color-surface-2);color:var(--color-text);text-align:center;font-size:14px;font-weight:600"
                  placeholder="un">
              </td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <div style="display:flex;gap:12px;align-items:center;justify-content:center;margin-top:16px">
      <button id="orders-prev" class="btn btn-secondary" ${data.page<=1?'disabled':''}>Previous</button>
      <span id="orders-page-info">${data.total ? (data.page-1)*data.perPage+1 : 0}–${Math.min(data.page*data.perPage,data.total)} of ${data.total} items</span>
      <button id="orders-next" class="btn btn-secondary" ${data.page*data.perPage>=data.total?'disabled':''}>Next</button>
    </div>
    <div style="display:flex;gap:12px;margin-top:20px;flex-wrap:wrap;justify-content:flex-end">
      <button id="orders-save-btn" ${model.canManage ? '' : 'hidden'}
        style="padding:11px 24px;border-radius:8px;background:var(--color-primary);color:#fff;font-size:15px;font-weight:600;border:none;cursor:pointer">
        💾 Save Order
      </button>
      <button id="orders-print-btn"
        style="padding:11px 24px;border-radius:8px;background:var(--color-surface-offset);color:var(--color-text);font-size:15px;font-weight:600;border:1px solid var(--color-border);cursor:pointer">
        🖨️ Print Order
      </button>
    </div>
    <div id="orders-save-status" style="margin-top:10px;font-size:13px;text-align:right;color:var(--color-text-muted)"></div>`;

  model.capture=()=>{
    container.querySelectorAll('#orders-table tbody tr').forEach(tr=>{
      const line={itemId:tr.dataset.itemId,expectedCaseQty:Number(tr.dataset.upc)};
      for(const [key,selector] of [['onHandCases','.oh-cases'],['onHandUnits','.oh-units'],['orderCases','.ord-cases'],['orderUnits','.ord-units']])line[key]=tr.querySelector(selector).value;
      model.drafts.set(line.itemId,line);
    });
  };
  container.querySelectorAll('input').forEach(input=>input.addEventListener('input',model.edit));
  container.querySelector('#orders-save-btn').disabled=model.saved||!model.canManage;
  container.querySelector('#orders-save-btn').addEventListener('click',model.save);
  container.querySelector('#orders-print-btn').addEventListener('click',model.print);
  container.querySelector('#orders-prev').addEventListener('click',()=>model.pageTo(data.page-1));
  container.querySelector('#orders-next').addEventListener('click',()=>model.pageTo(data.page+1));
}

// ─── PRINT ───────────────────────────────────────────────────────────────────

function _printOrder(supplierName, orderDate, lines, lastOrderDate) {
  const orderLines = lines.filter(l => l.orderTotal > 0 || l.orderCases > 0 || l.orderUnits > 0);
  const allLines   = lines; // show all even if 0

  const tableRows = allLines.map(l => {
    const ohStr  = _toCasesUnits(l.onHandTotal, l.upc).str;
    const ordStr = l.orderTotal > 0
      ? `<strong>${_toCasesUnits(l.orderTotal, l.upc).str}</strong>`
      : '<span style="color:#aaa">—</span>';
    const soldStr = _toCasesUnits(l.soldTotal, l.upc).str;
    return `
      <tr>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb">${_esc(l.name)}${l.sku ? `<br><small style="color:#9ca3af">${_esc(l.sku)}</small>` : ''}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">${_esc(l.upc)}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">${ohStr}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center">${soldStr}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;text-align:center;font-size:15px">${ordStr}</td>
        <td style="padding:7px 10px;border-bottom:1px solid #e5e7eb;width:80px">&nbsp;</td>
      </tr>`;
  }).join('');

  const printHtml = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Order — ${_esc(supplierName)} — ${_esc(orderDate)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 13px; color: #111; padding: 20px 24px; }
    h1 { font-size: 20px; margin-bottom: 2px; }
    .sub { font-size: 12px; color: #6b7280; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; }
    thead tr { background: #f3f4f6; }
    th { padding: 8px 10px; text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; border-bottom: 2px solid #d1d5db; }
    th.center, td.center { text-align: center; }
    @media print {
      body { padding: 10px; }
      button { display: none; }
      @page { margin: 15mm; }
    }
    .print-btn { margin-bottom: 16px; padding: 8px 18px; background: #3b82f6; color: #fff; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; }
  </style>
</head>
<body>
  <button class="print-btn" onclick="window.print()">🖨️ Print</button>
  <h1>📋 Order Sheet — ${_esc(supplierName)}</h1>
  <p class="sub">Order date: ${_esc(orderDate)}${lastOrderDate ? ` &nbsp;|&nbsp; Last order: ${_esc(lastOrderDate)}` : ''} &nbsp;|&nbsp; Items: ${allLines.length} &nbsp;|&nbsp; Ordering: ${orderLines.length}</p>
  <table>
    <thead>
      <tr>
        <th>Item</th>
        <th class="center">UPC/cs</th>
        <th class="center">On Hand</th>
        <th class="center">Sold (POS)</th>
        <th class="center">Order Qty</th>
        <th>Driver sig.</th>
      </tr>
    </thead>
    <tbody>
      ${tableRows}
    </tbody>
  </table>
  <div style="margin-top:30px;display:flex;gap:60px">
    <div>
      <div style="font-size:11px;color:#6b7280;margin-bottom:4px">ORDERED BY</div>
      <div style="border-bottom:1px solid #000;width:200px;height:24px"></div>
    </div>
    <div>
      <div style="font-size:11px;color:#6b7280;margin-bottom:4px">DATE RECEIVED</div>
      <div style="border-bottom:1px solid #000;width:160px;height:24px"></div>
    </div>
  </div>
</body>
</html>`;
  // noopener deliberately returns no WindowProxy. Construct the document first
  // instead of opening a same-origin blank child and lending it our bridge.
  const printUrl = URL.createObjectURL(new Blob([printHtml], { type: 'text/html' }));
  window.open(printUrl, '_blank', 'noopener');
  // Allow the new browsing context to load before releasing the Blob URL.
  setTimeout(() => URL.revokeObjectURL(printUrl), 60_000);
}
