'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/phone/phone-app.js'), 'utf8');
const selectionSource = source.slice(source.indexOf('  async function selectItem('), source.indexOf('  function renderResults('));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setup(getBatchesByItem, lookupItems = async () => []) {
  const nodes = new Map();
  const renders = [];
  const state = { lookupSource: 'search', lookupRequestSerial: 0, selectionRequestSerial: 0, pendingSelection: null };
  const context = {
    state, clearTimeout, lookupItems,
    $: id => {
      if (!nodes.has(id)) nodes.set(id, { value: '', replaceChildren() {} });
      return nodes.get(id);
    },
    window: { DB: { getBatchesByItem } },
    renderItem: () => renders.push(state.selectedItem.id),
    renderResults: () => renders.push('results'),
    clearResults() {},
    norm: value => String(value || '').trim(),
  };
  vm.runInNewContext(selectionSource, context);
  return { context, state, renders };
}

test('overlapping submit and result selection fetch batches and render the count form once', async () => {
  const response = deferred();
  let calls = 0;
  const s = setup(() => { calls++; return response.promise; });
  const item = { id: 'item', sku: 'SKU' };
  const first = s.context.selectItem(item);
  const second = s.context.selectItem(item);
  response.resolve([{ id: 'batch', remaining: 5 }]);
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(calls, 1);
  assert.deepEqual(s.renders, ['item']);
});

test('late batches from a previous selection cannot replace the current item', async () => {
  const old = deferred();
  const s = setup(id => id === 'old' ? old.promise : Promise.resolve([]));
  const pending = s.context.selectItem({ id: 'old' });
  await s.context.selectItem({ id: 'new' });
  old.resolve([]);
  assert.equal(await pending, false);
  assert.equal(s.state.selectedItem.id, 'new');
  assert.deepEqual(s.renders, ['new']);
});

test('stopping the scanner while batches load prevents a late camera selection', async () => {
  const response = deferred();
  const s = setup(() => response.promise);
  let scanning = true;
  const pending = s.context.selectItem({ id: 'camera-item' }, 'camera', () => scanning);
  scanning = false;
  response.resolve([]);
  assert.equal(await pending, false);
  assert.deepEqual(s.renders, []);
});

test('a late submitted search cannot replace a newer explicit result selection', async () => {
  const response = deferred();
  const s = setup(async () => [], () => response.promise);
  const pending = s.context.selectByQuery('old');
  await s.context.selectItem({ id: 'chosen' });
  response.resolve([{ id: 'old' }]);
  assert.equal((await pending).type, 'stale');
  assert.equal(s.state.selectedItem.id, 'chosen');
  assert.deepEqual(s.renders, ['chosen']);
});

test('sync preserves the original count baseline while a draft is open', async () => {
  const s = setup(async () => [{ id: 'lot', remaining: 6 }], async () => [{ id: 'item' }]);
  s.state.selectedItem = { id: 'item' };
  s.state.batches = [{ id: 'lot', remaining: 5 }];
  s.context.isActionFormOpen = () => true;
  s.context.clearLookupCache = () => {};
  vm.runInNewContext(source.slice(source.indexOf('  async function refreshAfterSync('), source.indexOf('  function cameraUnavailableReason(')), s.context);
  await s.context.refreshAfterSync();
  assert.equal(s.state.batches[0].remaining, 5, 'expectedQuantity must stay at the value the operator saw');
  assert.deepEqual(s.renders, []);
});

test('phone lookup cannot cache an old-site response after invalidation',async()=>{
  const response=deferred();let site='main',calls=0;
  const context={state:{lookupCacheEpoch:0,lookupCache:new Map()},norm:String,
    window:{IGSSite:{getActiveId:()=>site},DB:{lookupItems:()=>{calls++;return calls===1?response.promise:Promise.resolve([{id:'fresh'}]);}}}};
  vm.runInNewContext(source.slice(source.indexOf('  function clearLookupCache('),source.indexOf('  function showModeLauncher(')),context);
  const old=context.lookupItems('item');site='other';context.clearLookupCache();response.resolve([{id:'old'}]);await old;
  assert.equal(context.state.lookupCache.size,0);
  assert.equal((await context.lookupItems('item'))[0].id,'fresh');assert.equal(calls,2);
  await context.lookupItems('item');assert.equal(calls,2);
});
test('phone Refresh cannot restore an item after leaving its mode',async()=>{
  const response=deferred(),item={id:'old'};
  const context={state:{selectedItem:item,mode:'count',selectionRequestSerial:0},window:{},clearLookupCache(){},lookupItems:()=>response.promise,selectItem:()=>assert.fail('late item restored')};
  vm.runInNewContext(source.slice(source.indexOf('  async function refreshSelected('),source.indexOf('  async function refreshAfterSync(')),context);
  const pending=context.refreshSelected();context.state.mode=null;context.state.selectedItem=null;response.resolve([item]);await pending;
});
