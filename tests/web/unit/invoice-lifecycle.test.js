'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/' + file), 'utf8');
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function node(extra = {}) {
  const handlers = {};
  return { innerHTML: '', style: {}, dataset: {}, handlers,
    addEventListener(type, fn) { handlers[type] = fn; }, querySelector: () => null, querySelectorAll: () => [], ...extra };
}
function history(hash = '#invoices') {
  const panels = { history: node(), import: node() };
  const tabs = ['history','import'].map(tab => node({ dataset: { tab } }));
  const container = node({ querySelector: selector => panels[selector.slice('#inv-panel-'.length)], querySelectorAll: () => tabs });
  const calls = { history: 0, import: 0, lists: [] };
  const window = { location: { hash }, IGS_PAGES: { import: { init: async panel => { calls.import++; panel._pageCleanup = () => { calls.cancelled = true; }; } } },
    DB: { getAllInvoices: async () => { calls.history++; return [{ id: 'one' }]; } }, IGSDiagnostics: { capture() {} } };
  const context = vm.createContext({window, escHtml: escape});
  vm.runInContext(read('modules/invoices.js'), context);
  context._invoicesRenderList = (panel, invoices) => calls.lists.push(invoices);
  return { window, context, calls, panels, tabs, container, init: () => window.IGS_PAGES.invoices.init(container) };
}
test('Invoices fetches history once and the Import alias never loads hidden history', async () => {
  const h = history(); await h.init(); assert.equal(h.calls.history, 1); assert.equal(h.calls.lists.length, 1);
  const i = history('#import'); await i.init(); assert.equal(i.calls.history, 0); assert.equal(i.calls.import, 1);
  await i.tabs[0].handlers.click(); assert.equal(i.calls.history, 1); assert.equal(i.calls.cancelled, true);
});
test('Invoices ignores a late history response after navigation and escapes load errors', async () => {
  const h = history(); let resolve;
  h.window.DB.getAllInvoices = () => new Promise(r => { resolve = r; });
  const pending = h.init(); h.container._pageCleanup(); resolve([{id:'late'}]); await pending;
  assert.equal(h.calls.lists.length, 0);
  const f = history(); f.window.DB.getAllInvoices = async () => { throw new Error('<img src=x>'); };
  await f.init(); assert.match(f.panels.history.innerHTML, /&lt;img/); assert.doesNotMatch(f.panels.history.innerHTML, /<img/);
});
test('invoice detail reconstructs case pack, department and negative credit totals from saved snapshots', () => {
  const h = history();
  const [row] = h.context._invoicesDetailRows([{qtyReceived:-2,unitCost:-12,meta:{pack:6,department:'Frozen',status:'update'}}]);
  assert.equal(row.pack,6); assert.equal(row._department,'Frozen'); assert.equal(row.qty*row.costPerCase,-24); assert.equal(row._status,'update');
});
test('invoice supplier adapter returns the mapped record and can clear an existing supplier', async () => {
  let call;
  const window = {};
  const context = vm.createContext({window, FormData, fetch: async (url, options) => {
    call = { url, options };
    return {ok:true,status:200,json:async()=>({ok:true,data:{id:'inv/#',supplier_id:null,supplier_name:'',total_value:24}})};
  }});
  vm.runInContext(read('core/api-json.js') + '\n' + read('core/db.js'),context);
  const result = await window.DB.updateInvoice({id:'inv/#',supplierId:null,supplier_id:'old',supplierName:''});
  assert.equal(call.url,'/api/invoices/inv%2F%23'); assert.equal(call.options.method,'PUT');
  assert.equal(JSON.parse(call.options.body).supplier_id,null); assert.equal(result.id,'inv/#'); assert.equal(result.totalCost,24);
});
test('uncertain invoice response keeps its operation ID for an identical retry', async () => {
  const calls = []; const window = {};
  const context = vm.createContext({window,FormData,fetch:async(url,options)=>{
    calls.push(JSON.parse(options.body));
    if(calls.length===1) throw new Error('response lost after commit');
    return {ok:true,status:200,json:async()=>({ok:true,invoice:{id:'saved'},created:1})};
  }});
  vm.runInContext(read('core/api-json.js') + '\n' + read('core/db.js'),context);
  const rows=[{sku:'A',qty:1}], invoice={invoiceNo:'A'};
  await assert.rejects(window.DB.importInvoice(rows,invoice),/response lost/);
  assert.equal((await window.DB.importInvoice(rows,invoice)).invoice.id,'saved');
  assert.equal(calls[0].operationId,calls[1].operationId);
});
test('legacy invoice adapter preserves header fields and line snapshots without sending all rows twice', async () => {
  const calls=[],window={};
  const context=vm.createContext({window,FormData,fetch:async(url,options)=>{
    calls.push({url,body:JSON.parse(options.body)});
    return {ok:true,status:200,json:async()=>({ok:true,data:{id:'restored'}})};
  }});
  vm.runInContext(read('core/api-json.js') + '\n' + read('core/db.js'),context);
  await window.DB.saveInvoice({invoiceNo:'OLD',supplierName:'North',invoiceDate:'2026-10-01',deliveryDate:'2026-10-03',
    rows:[{name:'Original',qty:2,pack:6,costPrice:2,costPerCase:12,_department:'Dry'}]});
  assert.equal(calls[0].body.invoice_no,'OLD');assert.equal(calls[0].body.supplier_name,'North');
  assert.equal(calls[0].body.invoice_date,'2026-10-01');assert.equal(calls[0].body.delivery_date,'2026-10-03');
  assert.equal(calls[0].body.rows,undefined);assert.equal(calls[1].body.lines[0].unit_cost,12);
  assert.equal(calls[1].body.lines[0].meta.pack,6);
});
test('navigation during file reading stops the queue before any stock write or new-page render', async () => {
  let resolve; let writes=0;
  const window={IGS_PAGES:{},DB:{getAllSuppliers:async()=>[{id:'s',name:'Supplier'}],importInvoice:async()=>{writes++;}},IGSDiagnostics:{capture(){}}};
  const context=vm.createContext({window,document:{getElementById:()=>null},escHtml:escape,showToast(){},console,
    files:[{file:{name:'slow.csv',text:()=>new Promise(r=>{resolve=r;})},status:'pending'}]});
  vm.runInContext(read('modules/invoice-parser.js') + '\n' + read('modules/import.js'),context);
  const container = node();
  await window.IGS_PAGES.import.init(container);
  vm.runInContext('_importReset()',context); // Import another must retain the page's cleanup ownership.
  const pending=vm.runInContext('_fileQueue=files; _importProcessQueue()',context);
  container._pageCleanup();
  resolve('Item_UPC,Item_SKU,Description,Qty_Shipped\n123,A,Item,1'); await pending;
  assert.equal(writes,0); assert.equal(vm.runInContext('_queueProcessing',context),false);
});
test('a mixed-invoice file fails before writes and queue imports avoid full catalog/history reads', async () => {
  const context=vm.createContext({window:{IGS_PAGES:{},DB:{getAllItems(){throw new Error('forbidden catalog read');}},IGSDiagnostics:{capture(){}}},
    document:{getElementById:()=>null},escHtml:escape,showToast(){},console,
    file:{name:'mixed.csv',text:async()=> 'Item_UPC,Item_SKU,Description,Qty_Shipped,Invoice_No\n123,A,One,1,ONE\n456,B,Two,1,TWO'}});
  vm.runInContext(read('modules/invoice-parser.js') + '\n' + read('modules/import.js'),context);
  await assert.rejects(vm.runInContext('_queueProcessing=true; _importHandleFile(file)',context),/multiple invoice/);
});
