'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/orders.js'),'utf8');
function setup(){
  const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',innerHTML:'',textContent:'',style:{},handlers:{},querySelector:s=>node(s.slice(1)),querySelectorAll:()=>[],addEventListener(type,fn){this.handlers[type]=fn;}});return nodes.get(id);};
  const renders=[],writes=[],window={IGS_PAGES:{},DB:{getAllSuppliers:async()=>[{id:'a',name:'A'},{id:'b',name:'B'}],getOrderSheet:async q=>({supplier:{id:q.supplierId,name:q.supplierId},items:[{id:'one',caseQty:12,onHand:25,sold:2}],page:q.page,perPage:25,total:50,lastOrder:null}),saveOrderSheet:async body=>{writes.push(body);return{id:'saved',orderDate:body.orderDate};}},IGSDiagnostics:{capture(){}}};
  const context=vm.createContext({window,escHtml:String,fmtDate:String,setTimeout,URL,Blob});vm.runInContext(source,context);
  let model;context._renderOrderForm=(_area,data,state)=>{renders.push(data);model=state;state.capture=()=>{};};
  const container={querySelector:s=>node(s.slice(1))};
  return {node,window,context,container,renders,writes,get model(){return model;},init:()=>context._ordersInit(container),choose(id){node('orders-supplier-select').value=id;return node('orders-supplier-select').handlers.change();}};
}
test('Orders ignore old supplier responses and navigation during initial load',async()=>{
  const f=setup();await f.init();let resolve;const real=f.window.DB.getOrderSheet;
  f.window.DB.getOrderSheet=q=>q.supplierId==='a'?new Promise(r=>{resolve=r;}):real(q);
  const old=f.choose('a');await f.choose('b');resolve({supplier:{name:'A'},items:[],lastOrder:null});await old;
  assert.equal(f.renders.length,1);assert.equal(f.renders[0].supplier.name,'b');
  const g=setup();let done;g.window.DB.getAllSuppliers=()=>new Promise(r=>{done=r;});const pending=g.init();g.container._pageCleanup();done([{id:'a'}]);await pending;assert.equal(g.node('orders-body').innerHTML,'');
});
test('Orders retain page drafts, reject fractional quantities and save only once while pending',async()=>{
  const f=setup();await f.init();await f.choose('a');f.node('orders-date').value='2026-10-25';
  f.model.drafts.set('one',{itemId:'one',expectedCaseQty:12,onHandCases:'2',onHandUnits:'1',orderCases:'1',orderUnits:'1.5'});
  await f.model.pageTo(2);assert.equal(f.model.drafts.get('one').orderUnits,'1.5');await f.model.save();assert.equal(f.writes.length,0);assert.match(f.node('orders-save-status').textContent,/whole/);
  f.model.drafts.get('one').orderUnits='2';let resolve;f.window.DB.saveOrderSheet=body=>{f.writes.push(body);return new Promise(r=>{resolve=r;});};
  const pending=f.model.save();await f.model.save();assert.equal(f.writes.length,1);resolve({id:'saved',orderDate:'2026-10-25'});await pending;
  assert.equal(f.model.saved,true);assert.equal(f.model.baseline,'saved');assert.equal(f.node('orders-save-btn').disabled,true);
});
test('Orders navigation suppresses completion of a save or print without changing the next page',async()=>{
  const f=setup();await f.init();await f.choose('a');f.node('orders-date').value='2026-10-25';let resolve;f.window.DB.saveOrderSheet=()=>new Promise(r=>{resolve=r;});const pending=f.model.save();f.container._pageCleanup();f.node('orders-save-status').textContent='Other page';resolve({id:'saved'});await pending;assert.equal(f.node('orders-save-status').textContent,'Other page');
  const p=setup();await p.init();await p.choose('a');p.node('orders-date').value='2026-10-25';p.window.DB.previewOrderSheet=()=>new Promise(r=>{resolve=r;});p.context._printOrder=()=>assert.fail('late popup');const print=p.model.print();p.container._pageCleanup();resolve({});await print;
});
test('Orders failed pagination restores the previous sheet and its editable draft',async()=>{
  const f=setup();await f.init();await f.choose('a');f.model.drafts.set('one',{itemId:'one',orderCases:'7'});
  f.window.DB.getOrderSheet=async()=>{throw Error('Network unavailable');};await f.model.pageTo(2);
  assert.equal(f.renders.at(-1).page,1);assert.equal(f.model.drafts.get('one').orderCases,'7');assert.match(f.node('orders-save-status').textContent,/draft is still available/);
});
test('Orders case display keeps negative and fractional on-hand units',()=>{
  const f=setup();assert.equal(f.context._toCasesUnits(-2,12).str,'-2 units');assert.equal(f.context._toCasesUnits(25.5,12).str,'2 cs 1.5');
});
test('Orders adapter retries with identical ID and active-site request data',async()=>{
  const calls=[],window={crypto:{randomUUID:()=>String(calls.length+1)},IGSSite:{getActiveId:()=> 'main'}};
  const context={window,FormData,URLSearchParams,fetch:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});if(calls.length===1)throw Error('response lost');return {ok:true,headers:{get:()=>''},json:async()=>({ok:true,data:{id:'saved'}})};}};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/api-json.js'),'utf8') + '\n' + fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/db.js'),'utf8'),context);
  const body={supplierId:'a',orderDate:'2026-10-25',expectedLastOrderId:null,lines:[]};await assert.rejects(window.DB.saveOrderSheet(body),/response lost/);await window.DB.saveOrderSheet(body);assert.deepEqual(calls[0],calls[1]);assert.equal(calls[1].body.siteId,'main');
});
