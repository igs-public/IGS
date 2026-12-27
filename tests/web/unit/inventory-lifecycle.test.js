'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/inventory-view.js'), 'utf8') + '\n' + fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/inventory.js'), 'utf8');

function eventTarget(extra = {}) {
  const listeners = new Map();
  return {
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    async emit(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) await fn(event);
    },
    ...extra,
  };
}

function setup() {
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, eventTarget({
      id: selector.slice(1), innerHTML: '', textContent: '', value: '', style: {}, dataset: {},
      selectedOptions: [], classList: { remove() {} }, reset() {},
      querySelectorAll: () => [],
    }));
    return nodes.get(selector);
  };
  const container = eventTarget({ querySelector: node, querySelectorAll: () => [] });
  const document = eventTarget();
  const calls = { locations: 0, queued: [], diagnostics: [] };
  const fixtures = {
    items: [{ id: 'first', name: 'First', sku: 'F', departmentId: 'dept', supplier: 'Supplier', quantity: 5 },
      { id: 'second', name: 'Second', sku: 'S', departmentId: 'dept', quantity: 6 }],
    locations: [{ id: 'shelf', label: 'Shelf A', zone: 'Cold' }, { id: 'other', label: 'Shelf B', zone: 'Dry' }],
  };
  const window = {
    DB: {
      getInventoryPage: async filters => {
        const items = fixtures.items.map((item,index)=>({...item,_totalQty:item.quantity,
          location:index===0 ? {zone:fixtures.locations[0].zone,shelf:fixtures.locations[0].label,shelfId:'shelf',levelIndex:1}:null,
        })).filter(item=>!filters.zone || item.location?.zone===filters.zone);
        return {items,total:items.length,page:1,lowStockCount:0,supplierNames:[]};
      },
      getAllBatches: async () => [], getAllDepartments: async () => [{ id: 'dept', code: '1', name: 'Food' }],
      getAllLocations: async () => { calls.locations++; return fixtures.locations; },
      getAllItemLocations: async () => [{ item_id: 'first', location_id: 'shelf', level_index: 1 }],
      getAllSuppliers: async () => [{ id: 'supplier', name: 'Supplier' }],
      deleteItem: async () => {},
    },
    ItemCache: { get: async () => fixtures.items },
    IGSDiagnostics: { capture: (...args) => calls.diagnostics.push(args) },
    showConfirm: options => { calls.confirm = options.onConfirm; },
    queueLabel: item => calls.queued.push(item),
  };
  const context = vm.createContext({
    window, document, AbortController, setTimeout, clearTimeout, escHtml: value => String(value ?? ''),
    getFormString: id => node('#' + id).value,
    setHTML: (id, html) => { node('#' + id).innerHTML = html; },
    setText: (id, text) => { node('#' + id).textContent = text; },
    downloadCSV: (name,csv) => { calls.export={name,csv}; },
    setFormValue: (id,value) => { node('#'+id).value=value; },
    hideEl: id => { node('#' + id).style.display = 'none'; }, showEl() {}, showToast: (...args)=>calls.toasts=(calls.toasts||[]).concat([args]),
  });
  vm.runInContext(source, context, { filename: 'inventory.js' });
  const init = () => window.IGS_PAGES.inventory.init(container);
  const action = async (name, id = 'first') => {
    const button = { dataset: { id }, classList: { contains: value => value === name } };
    await container.emit('click', { target: { closest: selector => {
      if (selector === '#inventory-tbody') return node(selector);
      if (selector === 'button[data-id]') return button;
      return null;
    } } });
  };
  return { init, container, document, calls, fixtures, node, action, window };
}

test('Inventory off-page batch title uses supplied enriched detail and keeps batch reads item-scoped', async () => {
  const titles = [], batchIds = [];
  const item = {id:'off"/#😀',name:'Accurate scanned name 😀'};
  const context = vm.createContext({
    allItems:[{id:'visible',name:'Visible'}], activeBatchItemId:null, container:{},
    setText: (_id,title) => titles.push(title), setFormValue() {},
    renderBatchList: async id => batchIds.push(id), openModal() {}, focusEl() {},
  });
  const start = source.indexOf('async function openBatchModal(');
  vm.runInContext(source.slice(start,source.indexOf('    function closeBatchModal()',start)),context);
  await context.openBatchModal(item.id,item);
  await context.openBatchModal('visible');
  assert.deepEqual(titles,['Batches — Accurate scanned name 😀','Batches — Visible']);
  assert.deepEqual(batchIds,[item.id,'visible']);
});

test('Inventory initializer reads only bounded pages and server totals; filter and sort request fresh pages', async () => {
  const s=setup(), requests=[];
  s.window.DB.getInventoryPage=async filters=>{
    requests.push({...filters});
    return {items:[{id:'only',name:filters.q || 'Only',sku:'ONE',_totalQty:0}],total:20000,page:filters.page,lowStockCount:19999,supplierNames:['Off-page orphan']};
  };
  s.window.ItemCache.get=async()=>{throw new Error('unbounded catalog forbidden');};
  s.window.DB.getAllBatches=async()=>{throw new Error('global lots forbidden');};
  s.window.DB.getAllItemLocations=async()=>{throw new Error('global placements forbidden');};
  await s.init();
  assert.equal(requests.length,1);
  assert.equal(requests[0].perPage,10);
  assert.match(s.node('#inv-pagination-info').textContent,/of 20000/);
  assert.match(s.node('#low-stock-banner-text').textContent,/19999/);
  assert.match(s.node('#filter-supplier').innerHTML,/Off-page orphan/);
  s.node('#search-input').value='Fresh';
  await s.node('#search-input').emit('input');
  await new Promise(resolve => setTimeout(resolve, 275));
  assert.equal(requests.at(-1).q,'Fresh');
  assert.match(s.node('#inventory-tbody').innerHTML,/Fresh/);
  await s.node('#sort-select').emit('change',{target:{value:'_totalQty|desc'}});
  assert.equal(requests.at(-1).sort,'_totalQty');
  assert.equal(requests.at(-1).dir,'desc');
});

test('Inventory per-page changes fetch, rapid text input collapses to one request, and cleanup aborts it', async () => {
  const s=setup(); await s.init();
  const pending=[];
  s.window.DB.getInventoryPage=(filters,options)=>new Promise(resolve=>pending.push({filters,options,resolve}));
  const response=(name)=>({items:[{id:name,name,sku:name,_totalQty:1}],total:1,page:1,lowStockCount:0});
  const resize=s.node('#per-page-select').emit('change',{target:{value:'25'}});
  assert.equal(pending.length,1,'page size must fetch rather than slice current rows');
  pending[0].resolve(response('Resized')); await resize;
  assert.equal(pending[0].filters.perPage,25);
  s.node('#search-input').value='Stale';
  const older=s.node('#search-input').emit('input');
  s.node('#search-input').value='Fresh';
  const newer=s.node('#search-input').emit('input');
  await new Promise(resolve => setTimeout(resolve, 275));
  assert.equal(pending.length,2,'rapid typing must issue one request after the debounce');
  assert.equal(pending[1].filters.q,'Fresh');
  pending[1].resolve(response('Fresh')); await Promise.all([older,newer]);
  assert.match(s.node('#inventory-tbody').innerHTML,/Fresh/);
  const navigation=s.node('#search-input').emit('input');
  await new Promise(resolve => setTimeout(resolve, 275));
  s.container._pageCleanup();
  assert.equal(pending[2].options.signal.aborted,true);
  const before=s.node('#inventory-tbody').innerHTML;
  pending[2].resolve(response('Unmounted')); await navigation;
  assert.equal(s.node('#inventory-tbody').innerHTML,before);
});

test('Inventory CSV explicitly traverses all filtered server pages, not just the current page', async () => {
  const s=setup(), requests=[];
  s.window.DB.getInventoryPage=async filters=>{
    requests.push({...filters});
    const start=(filters.page-1)*filters.perPage;
    return {items:Array.from({length:Math.min(filters.perPage,205-start)},(_,n)=>({id:String(start+n),name:'Export '+(start+n),sku:'E'+(start+n),notes:start+n===0?' \t=HYPERLINK("https://example.test","open")':'',_totalQty:0})),total:205,page:filters.page,lowStockCount:205};
  };
  await s.init(); assert.equal(requests.length,1);
  s.node('#search-input').value='Export';
  await s.node('#btn-export').emit('click');
  assert.equal(s.calls.export.csv.split('\n').length,206);
  assert.ok(requests.slice(1).every(r=>r.q==='Export' && r.perPage===100));
  assert.deepEqual(requests.slice(1).map(r=>r.page),[1,2,3]);
  assert.match(s.calls.export.csv, /' \t=HYPERLINK\(""https:\/\/example\.test"",""open""\)/);
  assert.match(s.node('#inv-pagination-info').textContent,/Showing 1–10 of 205/,'export does not mutate current page');
});

test('Inventory modal barcode warning checks off-page duplicates using item lookup', async () => {
  const s=setup(); await s.init();
  let decode,queried;
  s.window.openInlineScanner=(_panel,cb)=>{decode=cb;return {stop(){}};};
  s.window.DB.lookupItems=async(q,options)=>{queried={q,options};return [{id:'off-page',name:'Off page duplicate',sku:'OFF'}];};
  await s.node('#btn-modal-scan').emit('click');
  await decode('001234567890');
  assert.equal(queried?.q,'001234567890');
  assert.equal(queried.options.exact,true);
  assert.match(s.calls.toasts[0][0],/Off page duplicate/);
});

test('Inventory cleanup prevents pending reference reads from writing into the next page', async () => {
  const s=setup(); let release;
  s.window.DB.getAllLocations=()=>new Promise(resolve=>{release=resolve;});
  const init=s.init();
  await new Promise(resolve=>setImmediate(resolve));
  s.container._pageCleanup();
  s.node('#filter-zone').innerHTML='Next page sentinel';
  release([{id:'late',zone:'Late zone'}]); await init;
  assert.equal(s.node('#filter-zone').innerHTML,'Next page sentinel');
});

test('inventory shares one fresh locations snapshot per refresh with hydration, filters and actions', async () => {
  const s = setup();
  await s.init();
  assert.equal(s.calls.locations, 1, 'initial refresh must request locations once');
  assert.match(s.node('#inventory-tbody').innerHTML, /Cold &rarr; Shelf A &rarr; L2/);
  assert.match(s.node('#filter-zone').innerHTML, /value="Dry"/);
  s.node('#filter-zone').value = 'Cold';
  await s.node('#filter-zone').emit('change');
  assert.match(s.node('#inventory-tbody').innerHTML, /First/);
  assert.doesNotMatch(s.node('#inventory-tbody').innerHTML, /Second/);
  await s.action('btn-queue-label');
  assert.equal(s.calls.queued[0].location.shelfId, 'shelf');
  s.fixtures.locations = [{ id: 'shelf', label: 'Shelf Fresh', zone: 'Cold' }];
  await s.action('btn-delete', 'second');
  await s.calls.confirm();
  assert.equal(s.calls.locations, 2, 'subsequent refresh must fetch one fresh snapshot');
  assert.match(s.node('#inventory-tbody').innerHTML, /Shelf Fresh/);
  assert.match(s.node('#filter-zone').innerHTML, /value="Cold" selected/);
  assert.doesNotMatch(s.node('#filter-zone').innerHTML, /value="Dry"/);
  assert.equal(s.node('#filter-zone').value, 'Cold');
  assert.deepEqual(s.calls.diagnostics, []);
});

test('inventory Escape closes mounted modals once and releases document listeners on cleanup', async () => {
  const s = setup();
  let resets = 0;
  let externalEscapes = 0;
  s.node('#item-form').reset = () => { resets++; };
  const external = event => { if (event.key === 'Escape') externalEscapes++; };
  s.document.addEventListener('keydown', external);
  for (let cycle = 0; cycle < 3; cycle++) {
    await s.init();
    for (const id of ['modal-overlay', 'batch-modal-overlay', 'item-detail-overlay']) {
      s.node('#' + id).style.display = 'flex';
    }
    const before = resets;
    await s.document.emit('keydown', { key: 'Enter' });
    assert.equal(resets, before);
    await s.document.emit('keydown', { key: 'Escape' });
    assert.equal(resets, before + 1, 'one Escape response while mounted');
    for (const id of ['modal-overlay', 'batch-modal-overlay', 'item-detail-overlay']) {
      assert.equal(s.node('#' + id).style.display, 'none');
    }
    s.container._pageCleanup();
    s.container._pageCleanup();
    for (const type of ['mousedown', 'click', 'keydown']) {
      assert.equal(s.document.listeners.get(type)?.size || 0, type === 'keydown' ? 1 : 0,
        `no page-owned ${type} listeners after cleanup`);
    }
    await s.document.emit('keydown', { key: 'Escape' });
    assert.equal(resets, before + 1, 'unmounted page must not react');
  }
  assert.equal(externalEscapes, 6, 'unrelated document listener remains installed');
});
