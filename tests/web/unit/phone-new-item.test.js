'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/phone/phone-app.js'), 'utf8');
const saveSource = source.slice(source.indexOf('  async function saveNewItem('), source.indexOf('  async function saveCount('));

function setup(permissions = ['items.create', 'items.edit', 'stock.receive']) {
  const nodes = new Map();
  const calls = [];
  const toasts = [];
  const permissionSet = new Set(permissions);
  const node = (id, value = '') => {
    if (!nodes.has(id)) nodes.set(id, {
      id, value, files: [], selectedOptions: [{ dataset: {} }], isConnected: true,
    });
    return nodes.get(id);
  };
  Object.entries({
    'phone-new-name': 'Phone Item',
    'phone-new-sku': 'PHONE-SKU',
    'phone-new-barcode': '0012345678905',
    'phone-new-department': 'dept-1',
    'phone-new-subdepartment': '',
    'phone-new-supplier': '',
    'phone-new-price': '2.49',
    'phone-new-qty': '3',
    'phone-new-image': '',
  }).forEach(([id, value]) => node(id, value));
  const state = { newItemPending: false, selectedItem: null };
  const context = {
    state,
    $: node,
    can: permission => permissionSet.has(permission),
    phoneUnitQuantity: value => /^\d+$/.test(String(value).trim()) ? Number(value) : NaN,
    toast: (message, type) => toasts.push({ message, type }),
    lookupItems: async () => [],
    barcodeVariants: value => [String(value)],
    codeMatches: (value, variants) => variants.includes(String(value)),
    clearLookupCache: () => calls.push({ type: 'clear' }),
    renderItem: () => calls.push({ type: 'render' }),
    selectItem: async item => { state.selectedItem = item; calls.push({ type: 'select', item }); },
    window: {
      DB: {
        saveItemWithStock: async (item, qty) => { calls.push({ type: 'save', item, qty }); return 'item-1'; },
        getItemById: async id => ({ id, name: 'Phone Item', sku: 'PHONE-SKU' }),
        uploadItemImage: async (id, image) => {
          calls.push({ type: 'upload', id, image });
          return { id, imagePath: 'item.webp', imageUpdatedAt: 'now' };
        },
      },
    },
  };
  vm.runInNewContext(saveSource, context);
  const submit = { disabled: false, isConnected: true };
  const event = { preventDefault() {}, target: { querySelector: () => submit } };
  return { context, state, nodes, calls, toasts, submit, event };
}

test('phone creates an item with atomic opening stock, then saves its optional image', async () => {
  const s = setup();
  const image = { name: 'phone.png', type: 'image/png' };
  s.nodes.get('phone-new-image').files = [image];
  await s.context.saveNewItem(s.event);
  const saved = s.calls.find(call => call.type === 'save');
  assert.equal(saved.qty, 3);
  assert.equal(saved.item.departmentId, 'dept-1');
  assert.equal(saved.item.retailPrice, 2.49);
  assert.deepEqual(s.calls.find(call => call.type === 'upload'), { type: 'upload', id: 'item-1', image });
  assert.equal(s.state.selectedItem.imagePath, 'item.webp');
  assert.deepEqual(s.toasts.at(-1), { message: 'Item and image added.', type: 'success' });
  assert.equal(s.state.newItemPending, false);
  assert.equal(s.submit.disabled, false);
});

test('phone rejects fractional opening stock and negative retail before writing', async () => {
  for (const [field, value, message] of [
    ['phone-new-qty', '1.5', 'Opening quantity must be a whole number of zero or greater.'],
    ['phone-new-price', '-1', 'Retail price must be zero or greater.'],
  ]) {
    const s = setup();
    s.nodes.get(field).value = value;
    await s.context.saveNewItem(s.event);
    assert.equal(s.calls.some(call => call.type === 'save'), false);
    assert.equal(s.toasts.at(-1).message, message);
  }
});

test('create-only accounts can add zero-stock items but cannot smuggle opening stock', async () => {
  const denied = setup(['items.create']);
  await denied.context.saveNewItem(denied.event);
  assert.equal(denied.calls.some(call => call.type === 'save'), false);
  assert.match(denied.toasts.at(-1).message, /cannot add opening stock/i);

  const allowed = setup(['items.create']);
  allowed.nodes.get('phone-new-qty').value = '';
  await allowed.context.saveNewItem(allowed.event);
  assert.equal(allowed.calls.find(call => call.type === 'save').qty, 0);
  assert.equal(allowed.calls.some(call => call.type === 'upload'), false);
});

test('an image failure does not hide that the item itself was committed', async () => {
  const s = setup();
  s.nodes.get('phone-new-image').files = [{ name: 'bad.png' }];
  s.context.window.DB.uploadItemImage = async () => { throw new Error('Image could not be read.'); };
  await s.context.saveNewItem(s.event);
  assert.equal(s.calls.filter(call => call.type === 'save').length, 1);
  assert.equal(s.state.selectedItem.id, 'item-1');
  assert.deepEqual(s.toasts.at(-1), {
    message: 'Item added, but the image was not saved. Image could not be read.',
    type: 'warning',
  });
});

test('duplicate submit attempts are blocked while the first new item is pending', async () => {
  const s = setup();
  s.state.newItemPending = true;
  await s.context.saveNewItem(s.event);
  assert.equal(s.calls.some(call => call.type === 'save'), false);
  assert.match(s.toasts.at(-1).message, /still saving/i);
});

test('phone new-item and image controls are permission gated in rendered markup', () => {
  assert.match(source, /can\('items\.create'\)[\s\S]*data-add-new-item/);
  assert.match(source, /can\('items\.edit'\)[\s\S]*phone-item-image-input/);
  assert.match(source, /can\('stock\.receive'\)[\s\S]*phone-new-qty/);
});
