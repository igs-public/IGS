'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/'+name),'utf8');
const escape=value=>String(value??'').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function node(extra={}){const handlers={};return {innerHTML:'',style:{},dataset:{},handlers,addEventListener(type,fn){handlers[type]=fn;},querySelector:()=>null,querySelectorAll:()=>[],...extra};}
function fixture(hash='#reconciliation'){
  const panels={report:node(),plu:node()},tabs=['report','plu'].map(tab=>node({dataset:{tab}}));
  const container=node({querySelector:s=>panels[s.slice('#rec-panel-'.length)],querySelectorAll:()=>tabs});
  const calls={reports:0,imports:0,renders:0};
  const window={location:{hash},IGS_PAGES:{'pos-import':{init:async panel=>{calls.imports++;panel._pageCleanup=()=>{calls.cleaned=true;};}}},
    PosDB:{getReconciliationReport:async()=>{calls.reports++;return {rows:[{itemId:'one'}],hasSalesData:true};}},IGSDiagnostics:{capture(){}}};
  const context=vm.createContext({window,escHtml:escape});vm.runInContext(read('reconciliation.js'),context);
  context._renderReconciliation=()=>{calls.renders++;};
  return {window,context,calls,panels,tabs,container,init:()=>window.IGS_PAGES.reconciliation.init(container)};
}
test('PLU alias initializes only import; returning to Report cleans import and refreshes once',async()=>{
  const f=fixture('#pos-import');await f.init();assert.equal(f.calls.reports,0);assert.equal(f.calls.imports,1);
  await f.tabs[0].handlers.click();assert.equal(f.calls.reports,1);assert.equal(f.calls.cleaned,true);
});
test('reconciliation discards obsolete report responses and handles an empty error container',async()=>{
  const f=fixture();let resolve;f.window.PosDB.getReconciliationReport=()=>new Promise(r=>{resolve=r;});
  const pending=f.init();f.container._pageCleanup();resolve({rows:[{}],hasSalesData:true});await pending;assert.equal(f.calls.renders,0);
  const failed=fixture();failed.window.PosDB.getReconciliationReport=async()=>{throw Error('<img src=x>');};
  await failed.init();assert.match(failed.panels.report.innerHTML,/&lt;img/);assert.doesNotMatch(failed.panels.report.innerHTML,/<img/);
});
test('reconciliation pages large secondary tables without dropping rows',()=>{
  const tbody=node(), pages=node(), info=node(), calls=[];
  const root={querySelector:selector=>({'#recon-sold-tbody':tbody,'#recon-sold-pages':pages,'#recon-sold-info':info}[selector])};
  const context=vm.createContext({window:{IGS_PAGES:{}},escHtml:escape,buildPaginationBar:(_bar,_info,rows,page,size,next)=>calls.push({rows,page,size,next})});
  vm.runInContext(read('reconciliation.js'),context);
  context._bindReconTable(root,'sold',Array.from({length:121},(_,i)=>i),row=>`<tr>${row}</tr>`);
  assert.equal((tbody.innerHTML.match(/<tr>/g)||[]).length,50);
  assert.equal(calls[0].rows.length,121);
  calls[0].next(3);
  assert.equal((tbody.innerHTML.match(/<tr>/g)||[]).length,21);
  assert.match(tbody.innerHTML,/<tr>120<\/tr>/);
});
test('reconciliation filters reset pagination and keep snapshot rows intact',()=>{
  const tbody=node(), pages=node(), info=node(), search=node(), save=node();
  const calls=[], button=node({dataset:{filter:'over'}});
  const nodes={'#recon-tbody':tbody,'#recon-main-pages':pages,'#recon-main-info':info,'#recon-search':search,'#recon-save-snapshot':save};
  const root={querySelector:s=>nodes[s]||null,querySelectorAll:()=>[button]};
  const context=vm.createContext({window:{IGS_PAGES:{}},escHtml:escape,buildPaginationBar:(_bar,_info,rows,page,size,next)=>calls.push({rows,page,size,next})});
  vm.runInContext(read('reconciliation.js'),context);
  context._reconRows=rows=>rows.map(row=>row.name).join(',');
  const rows=Array.from({length:101},(_,i)=>({name:`item${i}`,variance:i%2}));
  context._bindReconFilters(root,rows,node(),{rows});
  assert.equal(tbody.innerHTML.split(',').length,50);
  calls[0].next(2);assert.match(tbody.innerHTML,/item50/);
  button.handlers.click();assert.equal(calls.at(-1).page,1);assert.equal(calls.at(-1).rows.length,50);
  search.value='item1';search.handlers.input();assert.equal(calls.at(-1).page,1);
  assert.equal(rows.length,101);
});
test('PLU file previews use the server and ignore superseded reads without catalog downloads',async()=>{
  let resolve,reads=0;const seen=[];
  const container=node({_posLifecycle:{disposed:false,request:0,pending:false},querySelector:()=>node()});
  const window={IGS_PAGES:{},PosDB:{previewPosImport:async()=>{reads++;return {classified:[],previous:null,siteId:'main'};}}};
  const context=vm.createContext({window,escHtml:escape});vm.runInContext(read('pos-import.js'),context);
  context.parsePLU=()=>[{}];context._renderPreview=(...args)=>seen.push(args[2]);
  const first=context._handlePosFile({name:'old.ttx',text:()=>new Promise(r=>{resolve=r;})},container,null,'2026-10-24');
  await context._handlePosFile({name:'new.ttx',text:async()=>''},container,null,'2026-10-24');resolve('');await first;
  assert.deepEqual(seen,['new.ttx']);assert.equal(reads,1);
});
test('PLU double confirmation submits once and navigation suppresses completion on the new page',async()=>{
  let resolve,writes=0;const nodes=new Map();
  const container=node({_posLifecycle:{disposed:false,request:0,pending:false},querySelector:s=>{if(!nodes.has(s))nodes.set(s,node());return nodes.get(s);}});
  const window={IGS_PAGES:{},PosDB:{importPosMovement:()=>{writes++;return new Promise(r=>{resolve=r;});}}};
  const context=vm.createContext({window,escHtml:escape});vm.runInContext(read('pos-import.js'),context);
  const confirm=()=>context._confirmPosImport([],'file.ttx',[],null,true,container,container,'2026-10-24');
  const pending=confirm();await confirm();assert.equal(writes,1);
  container._posLifecycle.disposed=true;container.innerHTML='New page';
  resolve({isBaseline:true,rowCount:0});await pending;assert.equal(container.innerHTML,'New page');
});
test('PLU adapter preserves operation identity and site through a lost response',async()=>{
  const calls=[],window={};const context=vm.createContext({window,FormData,fetch:async(url,options)=>{
    calls.push(JSON.parse(options.body));if(calls.length===1)throw Error('response lost');
    return {ok:true,status:200,json:async()=>({ok:true,data:{snapshotId:'saved'}})};
  }});vm.runInContext(fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/api-json.js'),'utf8') + '\n' + read('pos-db.js'),context);
  const payload={filename:'file.ttx',rows:[{upc:'123',quantity:5}],expectedPreviousId:'base',siteId:'site-a',reportDate:'2026-10-24'};
  await assert.rejects(window.PosDB.importPosMovement(payload),/response lost/);
  assert.equal((await window.PosDB.importPosMovement(payload)).snapshotId,'saved');
  assert.equal(calls[0].operationId,calls[1].operationId);assert.equal(calls[1].siteId,'site-a');
});
