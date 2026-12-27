'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/dashboard.js'),'utf8');
function setup() {
  const nodes = new Map(), calls = [], diagnostics = [];
  const node = selector => { if (!nodes.has(selector)) nodes.set(selector,{ textContent:'',innerHTML:'' }); return nodes.get(selector); };
  const summary = { totalItems: 2000,lowStockCount: 12,expiry:{ total:0,days:30 },
    outOfStockCount:3,negativeStockCount:1,consumption:{ weekUnits:21,topItem:{ itemName:'Bread',totalQty:11 } },
    received:{weekUnits:40},discarded:{weekUnits:2},posImport:{lastImportedAt:'2026-10-24T14:30:00.000Z'} };
  const window = { DB:{ getDashboardSummary:async options => { calls.push(options);return summary; } },
    IGSDiagnostics:{ capture:(...args)=>diagnostics.push(args) } };
  const context = vm.createContext({ window,getSetting:async()=>14 }); vm.runInContext(source,context);
  const container = { querySelector:node };
  return { window,context,container,node,calls,diagnostics,summary,init:()=>window.IGS_PAGES.dashboard.init(container) };
}

test('dashboard renders ten passive operational cards and requests no lists, batches or dialogs',async()=>{
  const s=setup();await s.init();
  assert.equal((s.container.innerHTML.match(/class="card"/g)||[]).length,10);
  assert.doesNotMatch(s.container.innerHTML,/<table|<button|<input|modal|pagination|dashboard-section|cursor:pointer|dash-alert-banner/);
  assert.equal(s.calls.length,1);assert.equal(s.calls[0].expiryWarningDays,14);
  assert.equal(s.node('#stat-total').textContent,(2000).toLocaleString());
  assert.equal(s.node('#stat-out-of-stock').textContent,'3');
  assert.equal(s.node('#stat-negative-stock').textContent,'1');
  assert.equal(s.node('#stat-consumed-week').textContent,'21');
  assert.equal(s.node('#stat-received-week').textContent,'40');
  assert.equal(s.node('#stat-discarded-week').textContent,'2');
  assert.equal(s.node('#stat-top-consumed').textContent,'Bread');
  assert.equal(s.node('#stat-top-detail').textContent,'11 units · last 7 days');
});

test('legitimate empty data explains expiry, usage and POS freshness rather than leaving blank cards',async()=>{
  const s=setup();s.summary.consumption={weekUnits:0,topItem:null};s.summary.posImport={lastImportedAt:null};await s.init();
  assert.equal(s.node('#stat-expiring').textContent,'0');
  assert.equal(s.node('#stat-expiring-detail').textContent,'None expired or due within 30 days');
  assert.equal(s.node('#stat-consumed-week').textContent,'0');
  assert.equal(s.node('#stat-top-consumed').textContent,'No usage recorded');
  assert.equal(s.node('#stat-pos-import').textContent,'No import recorded');
});

test('top item stored markup is assigned as literal text',async()=>{
  const s=setup(),payload='<img src=x onerror="globalThis.pwned=1">';
  s.summary.consumption.topItem.itemName=payload;await s.init();
  assert.equal(s.node('#stat-top-consumed').textContent,payload);
  assert.equal(s.node('#stat-top-consumed').innerHTML,'');
  assert.ok(!s.container.innerHTML.includes(payload));
});

test('missing metrics are unavailable rather than invented zero values',async()=>{
  const s=setup();s.window.DB.getDashboardSummary=async()=>({});await s.init();
  for(const id of ['stat-total','stat-out-of-stock','stat-lowstock','stat-negative-stock','stat-expiring','stat-consumed-week','stat-received-week','stat-discarded-week','stat-top-consumed','stat-pos-import'])assert.equal(s.node('#'+id).textContent,'Unavailable');
});

test('site switches and disposed visits cannot render a delayed card response',async()=>{
  for(const action of ['site','cleanup']){
    const s=setup();let resolve,notify;const requested=new Promise(done=>notify=done);
    s.window.DB.getDashboardSummary=()=>{notify();return new Promise(done=>resolve=done);};
    const loading=s.init();await requested;
    if(action==='site')s.window.IGSSite={getActiveId:()=> 'other'};else s.container._pageCleanup();
    resolve(s.summary);await loading;assert.equal(s.node('#stat-total').textContent,'');
  }
});

test('failed summary rejects to router retry and disposed failures stay quiet',async()=>{
  const s=setup();s.window.DB.getDashboardSummary=async()=>{throw Error('offline');};
  await assert.rejects(s.init(),/offline/);assert.equal(s.diagnostics.length,1);
  const old=setup();let reject;old.context.getSetting=()=>new Promise((_,fail)=>reject=fail);
  const loading=old.init();old.container._pageCleanup();reject(Error('late failure'));await loading;
  assert.deepEqual(old.diagnostics,[]);
});
