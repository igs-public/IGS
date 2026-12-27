'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/phone/phone-app.js'), 'utf8');
const actionSource = [
  source.slice(source.indexOf('  function batchOptions()'), source.indexOf('  function renderItem()')),
  source.slice(source.indexOf('  function renderCountForm('), source.indexOf('  function isActionFormOpen()')),
  source.slice(source.indexOf('  async function saveCount('), source.indexOf('  async function queueLabel()')),
].join('\n');

test('phone scanning uses the narrow lookup API rather than loading the inventory catalog', () => {
  assert.match(source, /window\.DB\.lookupItems\(value, \{ exact \}\)/);
  assert.match(source, /lookupItems\(query, \{ exact: source === 'camera' \}\)/);
  assert.doesNotMatch(source, /window\.DB\.getAllItems/);
});

function setup(confirmed = true) {
  const nodes = new Map();
  const actions = [];
  const confirmations = [];
  const $ = id => {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        value: '',
        max: '',
        innerHTML: '',
        textContent: '',
        hidden: false,
        className: '',
        addEventListener(type, fn) { this[type] = fn; },
        focus() {},
        replaceChildren() { this.innerHTML = ''; },
      });
    }
    return nodes.get(id);
  };
  const state = {
    selectedItem: { id: 'item-1', name: 'Test Item' },
    selectedItemSource: 'search',
    batches: [
      { id: 'batch-1', batchRef: 'B1', remaining: 3, expiryDate: '2026-12-31' },
      { id: 2, batchRef: 'B2', remaining: 7, expiryDate: '2027-01-31' },
    ],
    discardReasons: ['Expired', 'Damaged', 'In-house consumption'],
  };
  const context = {
    $,
    state,
    esc: text => String(text).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;'),
    toast: (message, type) => actions.push({ type: 'toast', message, toastType: type }),
    qtyOf: batch => Number(batch.remaining ?? batch.openQty ?? batch.quantity ?? 0) || 0,
    window: {
      DB: {
        countStock: async (...args) => actions.push({ type: 'countStock', args }),
        countNewBatch: async (...args) => actions.push({ type: 'countNewBatch', args }),
        discardStock: async (...args) => actions.push({ type: 'discardStock', args }),
        discardNewBatch: async (...args) => actions.push({ type: 'discardNewBatch', args }),
      },
      IGSDiagnostics: { run: async (_label, fn) => fn() },
    },
    selectItem: async item => actions.push({ type: 'selectItem', item }),
    clearLookupCache: () => {},
    stopScannerPanel: () => actions.push({ type: 'stopScannerPanel' }),
    renderEmptyItemPanel: () => actions.push({ type: 'renderEmptyItemPanel' }),
    toggleScanner: () => actions.push({ type: 'toggleScanner' }),
    confirmModalAsync: async (title, message) => {
      confirmations.push({ title, message });
      return confirmed;
    },
  };
  vm.runInNewContext(actionSource, context);
  return { $, actions, confirmations, context, state };
}

test('phone count preloads the selected batch quantity and saves a count', async () => {
  const s = setup();
  s.context.renderCountForm();
  assert.equal(s.$('phone-count-batch').value, 'batch-1');
  assert.equal(s.$('phone-count-qty').value, '3');

  s.$('phone-count-batch').value = '2';
  s.$('phone-count-batch').change();
  assert.equal(s.$('phone-count-qty').value, '7');

  s.$('phone-count-qty').value = '5';
  await s.context.saveCount({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions)), [
    { type: 'countStock', args: ['2', 5, 7] },
    { type: 'toast', message: 'Count saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
  ]);
  assert.equal(s.state.selectedItem, null);
  assert.equal(s.$('phone-search').value, '');
});

test('a phone confirmation for an old selection cannot write or clear the new selection',async()=>{
  const s=setup();s.context.renderCountForm();s.$('phone-count-qty').value='5';
  let confirm;s.context.confirmModalAsync=()=>new Promise(resolve=>{confirm=resolve;});
  const pending=s.context.saveCount({preventDefault(){}});
  s.state.selectedItem={id:'new-item',name:'New item'};confirm(true);await pending;
  assert.deepEqual(s.actions,[]);assert.equal(s.state.selectedItem.id,'new-item');
});

test('phone blank counts and fractional unit quantities never write',async()=>{
  const s=setup();s.context.renderCountForm();
  for(const qty of ['', '2.5']){s.$('phone-count-qty').value=qty;await s.context.saveCount({preventDefault(){}});}
  assert.equal(s.actions.some(action=>action.type==='countStock'),false);
});

test('phone prevents duplicate pending confirmations and preserves a later selection after save',async()=>{
  const s=setup();s.context.renderCountForm();s.$('phone-count-qty').value='5';
  let resolve;s.context.window.DB.countStock=async(...args)=>{s.actions.push({type:'countStock',args});await new Promise(r=>{resolve=r;});};
  const pending=s.context.saveCount({preventDefault(){}});await new Promise(r=>setImmediate(r));
  await s.context.saveCount({preventDefault(){}});
  assert.equal(s.confirmations.length,1);assert.equal(s.actions.filter(a=>a.type==='countStock').length,1);
  s.state.selectedItem={id:'later',name:'Later item'};resolve();await pending;
  assert.equal(s.state.selectedItem.id,'later');assert.equal(s.actions.some(a=>a.type==='renderEmptyItemPanel'),false);
  assert.equal(s.state.actionPending,false);
});

test('new phone count carries the unallocated stock baseline alongside other lots',async()=>{
  const s=setup();s.state.selectedItem.on_hand=22;s.context.totalQty=batches=>batches.reduce((sum,b)=>sum+b.remaining,0);
  s.context.renderCountForm();s.$('phone-count-batch').value='__new__';s.$('phone-count-batch').change();
  s.$('phone-count-qty').value='4';s.$('phone-count-expiry').value='2027-02-28';
  await s.context.saveCount({preventDefault(){}});
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions.find(a=>a.type==='countNewBatch').args[3])),{expectedNoActiveBatches:false,expectedUnallocatedQuantity:12});
});

test('phone count can add a newly discovered expiry batch beside existing batches', async () => {
  const s = setup();
  s.context.renderCountForm();
  s.$('phone-count-batch').value = '__new__';
  s.$('phone-count-batch').change();
  s.$('phone-count-qty').value = '4';
  s.$('phone-count-expiry').value = '2027-02-28';

  await s.context.saveCount({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions)), [
    { type: 'countNewBatch', args: ['item-1', 4, { expiry_date: '2027-02-28' }, {expectedNoActiveBatches:false}] },
    { type: 'toast', message: 'New batch count saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
  ]);
});

test('a stale phone count keeps its inputs and reports a warning without completing the action', async () => {
  const s = setup();
  s.context.renderCountForm();
  s.$('phone-count-qty').value = '5';
  s.context.window.DB.countStock = async () => { throw Object.assign(new Error('Batch changed. Refresh before counting again.'), { status: 409 }); };
  await s.context.saveCount({ preventDefault() {} });
  assert.equal(s.$('phone-count-qty').value, '5');
  assert.equal(s.state.selectedItem.id, 'item-1');
  assert.equal(s.actions.length, 1);
  assert.equal(s.actions[0].type, 'toast');
  assert.equal(s.actions[0].toastType, 'warning');
});

test('phone count creates the first batch when an item has no batches', async () => {
  const s = setup();
  s.state.batches = [];
  s.context.renderCountForm();
  s.$('phone-new-batch-qty').value = '6';
  s.$('phone-new-batch-expiry').value = '2027-01-31';

  await s.context.saveNewCountBatch({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions)), [
    { type: 'countNewBatch', args: ['item-1', 6, { expiry_date: '2027-01-31' }, {expectedNoActiveBatches:true}] },
    { type: 'toast', message: 'Batch added and count saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
  ]);
});

test('camera count automatically reopens the scanner after a successful save', async () => {
  const s = setup();
  s.state.selectedItemSource = 'camera';
  s.context.renderCountForm();
  s.$('phone-count-qty').value = '3';

  await s.context.saveCount({ preventDefault() {} });
  assert.deepEqual(s.actions, [
    { type: 'countStock', args: ['batch-1', 3, 3] },
    { type: 'toast', message: 'Count saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
    { type: 'toggleScanner' },
  ]);
  assert.equal(s.state.selectedItem, null);
  assert.equal(s.$('phone-search').value, '');
  assert.doesNotMatch(s.$('phone-item-panel').innerHTML, /Scan Again/);
});

test('camera counts reopen automatically for new expiry batches and first stock', async () => {
  for (const firstBatch of [false, true]) {
    const s = setup();
    s.state.selectedItemSource = 'camera';
    if (firstBatch) s.state.batches = [];
    s.context.renderCountForm();
    if (!firstBatch) {
      s.$('phone-count-batch').value = '__new__';
      s.$('phone-count-batch').change();
    }
    s.$(firstBatch ? 'phone-new-batch-qty' : 'phone-count-qty').value = '4';
    s.$(firstBatch ? 'phone-new-batch-expiry' : 'phone-count-expiry').value = '2027-02-28';
    await s.context[firstBatch ? 'saveNewCountBatch' : 'saveCount']({ preventDefault() {} });
    assert.equal(s.actions[0].type, 'countNewBatch');
    assert.deepEqual(s.actions.slice(-2), [{ type: 'renderEmptyItemPanel' }, { type: 'toggleScanner' }]);
    assert.equal(s.state.selectedItem, null);
  }
});

test('cancelled, conflicting and failed camera counts do not reopen or lose inputs', async () => {
  for (const outcome of ['cancel', 'conflict', 'failure']) {
    const s = setup(outcome !== 'cancel');
    s.state.selectedItemSource = 'camera';
    s.context.renderCountForm();
    s.$('phone-count-qty').value = '5';
    if (outcome !== 'cancel') s.context.window.DB.countStock = async () => {
      throw Object.assign(new Error('Save rejected'), { status: outcome === 'conflict' ? 409 : 500 });
    };
    const save = s.context.saveCount({ preventDefault() {} });
    if (outcome === 'failure') await assert.rejects(save, /Save rejected/);
    else await save;
    assert.equal(s.state.selectedItem.id, 'item-1');
    assert.equal(s.$('phone-count-qty').value, '5');
    assert.equal(s.actions.some(action => action.type === 'toggleScanner'), false);
  }
});

test('camera restart failure does not undo or repeat a saved count', async () => {
  const s = setup();
  s.state.selectedItemSource = 'camera';
  s.context.renderCountForm();
  s.$('phone-count-qty').value = '3';
  s.context.toggleScanner = async () => { throw new Error('Camera unavailable'); };
  await s.context.saveCount({ preventDefault() {} });
  assert.equal(s.actions.filter(action => action.type === 'countStock').length, 1);
  assert.equal(s.state.selectedItem, null);
  assert.deepEqual(s.actions.at(-1), { type: 'toast', message: 'Camera unavailable', toastType: 'error' });
});

test('phone discard validates available batch quantity before saving', async () => {
  const s = setup();
  s.context.renderDiscardForm('2');
  assert.equal(s.$('phone-discard-batch').value, '2');
  assert.equal(s.$('phone-discard-available').textContent, '7 available');
  assert.equal(s.$('phone-discard-qty').max, '7');

  s.$('phone-discard-qty').value = '8';
  s.$('phone-discard-reason').value = 'Expired';
  s.$('phone-discard-expiry').value = '2027-01-31';
  await s.context.saveDiscard({ preventDefault() {} });
  assert.deepEqual(s.actions, [
    { type: 'toast', message: 'Only 7 available in that batch.', toastType: 'error' },
  ]);

  s.$('phone-discard-qty').value = '2';
  await s.context.saveDiscard({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions.slice(1))), [
    { type: 'discardStock', args: ['2', 2, 'Expired', { expiry_date: '2027-01-31' }, {expectedQuantity:7}] },
    { type: 'toast', message: 'Discard saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
  ]);
  assert.equal(s.state.selectedItem, null);
  assert.equal(s.confirmations[0].title, 'Confirm Discard');
  assert.match(s.confirmations[0].message, /Remaining after discard: 5 units/);
});

test('phone discard records a discovered batch that refreshes out of the active list', async () => {
  const s = setup();
  s.state.batches = [];
  s.context.renderDiscardForm();
  s.$('phone-new-discard-qty').value = '3';
  s.$('phone-new-discard-expiry').value = '2026-10-10';
  s.$('phone-new-discard-reason').value = 'Expired';

  await s.context.saveNewDiscardBatch({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(s.actions)), [
    { type: 'discardNewBatch', args: ['item-1', 3, 'Expired', { expiry_date: '2026-10-10' }] },
    { type: 'toast', message: 'Batch added and discard saved.', toastType: 'success' },
    { type: 'stopScannerPanel' },
    { type: 'renderEmptyItemPanel' },
  ]);
});

test('cancelled counts and discards preserve the item and inputs without writes', async () => {
  for (const newBatch of [false, true]) {
    for (const action of ['count', 'discard']) {
      const s = setup(false);
      if (newBatch) s.state.batches = [];
      const item = s.state.selectedItem;
      if (action === 'count') {
        s.context.renderCountForm();
        s.$(newBatch ? 'phone-new-batch-qty' : 'phone-count-qty').value = '2';
        if (newBatch) s.$('phone-new-batch-expiry').value = '2027-01-31';
        await s.context[newBatch ? 'saveNewCountBatch' : 'saveCount']({ preventDefault() {} });
      } else {
        s.context.renderDiscardForm();
        s.$(newBatch ? 'phone-new-discard-qty' : 'phone-discard-qty').value = '2';
        s.$(newBatch ? 'phone-new-discard-reason' : 'phone-discard-reason').value = 'Expired';
        await s.context[newBatch ? 'saveNewDiscardBatch' : 'saveDiscard']({ preventDefault() {} });
      }
      assert.equal(s.confirmations.length, 1);
      assert.equal(s.state.selectedItem, item);
      assert.deepEqual(s.actions, []);
    }
  }
});

test('discard waits for confirmation then closes the item and offers camera continuation', async () => {
  const s = setup();
  s.state.selectedItemSource = 'camera';
  s.context.renderDiscardForm();
  s.$('phone-discard-qty').value = '2';
  s.$('phone-discard-reason').value = 'Damaged';
  let approve;
  s.context.confirmModalAsync = () => new Promise(resolve => { approve = resolve; });
  const save = s.context.saveDiscard({ preventDefault() {} });
  assert.deepEqual(s.actions, []);
  approve(true);
  await save;
  assert.equal(s.state.selectedItem, null);
  assert.match(s.$('phone-item-panel').innerHTML, /Discard saved/);
  assert.match(s.$('phone-item-panel').innerHTML, /Scan Again/);
  s.$('phone-count-scan-again').click();
  assert.equal(s.actions.at(-1).type, 'toggleScanner');
});
