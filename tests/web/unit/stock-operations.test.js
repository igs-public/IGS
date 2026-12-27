'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/scan.js'),'utf8');
function setup(){
  const nodes=new Map(),calls=[],toasts=[];
  const node=id=>{if(!nodes.has(id))nodes.set(id,{id,value:'',style:{},dataset:{},innerHTML:'',textContent:'',handlers:{},
    addEventListener(type,fn){this.handlers[type]=fn;},removeEventListener(){},focus(){},insertAdjacentHTML(_where,html){this.innerHTML+=html;},querySelector:()=>null,querySelectorAll:()=>[]});return nodes.get(id);};
  const item={id:'item',name:'Item',sku:'SKU',on_hand:10},batch={id:'lot',remaining:10,quantity:20,expiryDate:'2027-01-01'};
  const container={innerHTML:'',querySelector:selector=>node(selector.slice(1)),querySelectorAll:()=>[]};
  let select;
  const window={location:{hash:'#scan'},IGS_PAGES:{},ItemCache:{get:async()=>[item]},
    DB:{getSetting:async()=>['Expired'],getAllSuppliers:async()=>[],lookupItems:async()=>[item],getBatchesByItem:async()=>[batch],
      receiveStock:async(...args)=>calls.push(['receive',...args]),countStock:async(...args)=>calls.push(['count',...args]),
      countNewBatch:async(...args)=>calls.push(['countNew',...args]),discardStock:async(...args)=>calls.push(['discard',...args]),
      addBatch:async()=>{throw Error('raw batch write');},updateBatch:async()=>{throw Error('raw batch edit');}},
    LogsDB:{addStockLog:async()=>{throw Error('raw log write');}},showToast:(...args)=>toasts.push(args),
    IGSDiagnostics:{capture(){},action:async(_name,_button,work)=>work()},
    WorkerPage:{create:()=>({init:async()=>[],destroy(){},bindSearch(fn){select=fn;},bindScanButton(){},esc:value=>String(value??''),toast(){}})}};
  const context=vm.createContext({window,document:{getElementById:node,createElement:()=>node('new')},$id:node,
    URLSearchParams,setTimeout,clearTimeout,fmtDate:value=>String(value||''),escHtml:value=>String(value??'')});
  vm.runInContext(source,context);
  return {node,window,container,calls,toasts,item,batch,init:()=>window.IGS_PAGES.scan.init(container),
    async choose(action){node('action-selector').value=action;await node('action-selector').handlers.change({target:node('action-selector')});await select(item);},
    async select(){await select(item);}};
}
test('Stock Operations Receive uses one atomic command with dates and note',async()=>{
  const f=setup();await f.init();await f.choose('receive');f.node('field-qty').value='4';f.node('field-expiry').value='2027-01-01';f.node('field-received-date').value='2026-10-25';f.node('field-note').value='Delivery';
  await f.node('form-confirm').onclick();assert.equal(f.calls.length,1);assert.equal(f.calls[0][0],'receive');assert.equal(f.calls[0][1].quantity,4);assert.equal(f.calls[0][1].batchNote,'Delivery');
});
test('Stock Operations Count accepts zero and rejects fractional input without a write',async()=>{
  const f=setup();f.window.DB.getBatchesByItem=async()=>[];await f.init();await f.choose('count');
  f.node('field-qty').value='2.5';await f.node('form-confirm').onclick();assert.equal(f.calls.length,0);
  f.node('field-qty').value='0';await f.node('form-confirm').onclick();assert.equal(f.calls[0][0],'countNew');assert.equal(f.calls[0][2],0);
});
test('Stock Operations ignores late item batches after switching operation',async()=>{
  const f=setup();await f.init();let resolve;
  f.window.DB.getBatchesByItem=()=>new Promise(r=>{resolve=r;});
  f.node('action-selector').value='count';await f.node('action-selector').handlers.change({target:f.node('action-selector')});
  const pending=f.select();
  f.node('action-selector').value='receive';await f.node('action-selector').handlers.change({target:f.node('action-selector')});
  resolve([]);await pending;assert.equal(f.node('step-form').style.display,'none');
});
test('Start Over during a save suppresses old success and leaves the next form usable',async()=>{
  const f=setup();await f.init();await f.choose('receive');f.node('field-qty').value='4';f.node('field-expiry').value='2027-01-01';
  let resolve;f.window.DB.receiveStock=()=>new Promise(r=>{resolve=r;});
  const pending=f.node('form-confirm').onclick();assert.equal(f.node('form-confirm').disabled,true);
  f.node('form-cancel').onclick();resolve();await pending;
  assert.equal(f.node('step-success').style.display,'none');assert.equal(f.node('form-confirm').disabled,false);
  await f.select();assert.equal(f.node('step-form').style.display,'block');
});
