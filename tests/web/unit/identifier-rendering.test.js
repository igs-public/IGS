'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const frontend = path.resolve(__dirname, '../../../frontend/js');
const read = file => fs.readFileSync(path.join(frontend, file), 'utf8');
// Execute actual production function bodies, as in phone-actions.test.js.
function section(file, start, end) {
  const source = read(file);
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `production section exists: ${start}`);
  return source.slice(from, to);
}
const escapeSource = section('modules/ui.js', 'function escHtml(', '/** Shorthand alias');
const hostileId = `opaque" onmouseover="globalThis.pwned=1"><img src=x onerror="globalThis.pwned=1">&quot;'\\[]/雪`;
const encodedId = `opaque&quot; onmouseover=&quot;globalThis.pwned=1&quot;&gt;&lt;img src=x onerror=&quot;globalThis.pwned=1&quot;&gt;&amp;quot;'\\[]/雪`;
const ids = ['item-123', 'legacy:import/recovery 雪', hostileId];

function setup(extra = {}) {
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      id: selector.replace(/^#/, ''), innerHTML: '', style: {},
      querySelectorAll: () => [],querySelector:()=>null, addEventListener() {},remove() {},insertAdjacentHTML() {},
    });
    return nodes.get(selector);
  };
  const container = { querySelector: node, querySelectorAll: () => [] };
  const context = vm.createContext({
    container, window: {}, document: { getElementById: id => node('#' + id) },
    setHTML: (id, html) => { node('#' + id).innerHTML = html; },
    setText() {}, fmtDate: () => '01/01/2027', renderExpiryBadge: () => '',
    buildPaginationBar() {}, ...extra,
  });
  vm.runInContext(escapeSource + '\nvar esc = escHtml; var _esc = escHtml;', context);
  return { context, node, container };
}

function assertIds(html, attribute, id, count) {
  // Exact encoded output checks every occurrence, including the action buttons.
  // & must be encoded first: a literal &quot; in an opaque ID must not become ".
  const expected = id === hostileId ? encodedId : id;
  const values = [...html.matchAll(new RegExp(`${attribute}="([^"]*)"`, 'g'))].map(m => m[1]);
  assert.deepEqual(values, Array(count).fill(expected));
  assert.ok(!html.includes('<img src=x'), 'identifier must not create markup');
  assert.ok(!html.includes(' onmouseover="'), 'identifier must not create an event attribute');
}

test('quoted HTML escape preserves zero and escapes both quote types', () => {
  const { context } = setup();
  assert.equal(context.escapeHtmlQuoted(0), '0');
  assert.equal(context.escapeHtmlQuoted(null), '');
  assert.equal(context.escapeHtmlQuoted(`&<>"'`), '&amp;&lt;&gt;&quot;&#039;');
});

test('lot edit and cancel work without treating opaque identifiers as CSS selectors', async () => {
  const buttons = Object.fromEntries(['.btn-edit-batch', '.btn-save-batch', '.btn-cancel-batch'].map(key => [key, { style: {} }]));
  const row = {
    querySelectorAll: () => [],
    querySelector(selector) {
      assert.ok(buttons[selector], `selector must not interpolate the lot identifier: ${selector}`);
      return buttons[selector];
    },
  };
  let action = '.btn-edit-batch';
  const target = { dataset: { batchId: hostileId }, closest(selector) {
    if (selector === '#batch-list') return {};
    if (selector === 'tr[data-batch-row]') return row;
    return selector === action ? buttons[action] : null;
  } };
  const s = setup();
  s.container.addEventListener = (_event, handler) => { s.context.click = handler; };
  s.container.querySelector = selector => {
    assert.fail(`batch actions must use their own row, not an ID selector: ${selector}`);
  };
  vm.runInContext(section('modules/inventory.js', "    container.addEventListener('click', async e => {", '    // ── Add batch button'), s.context);
  await s.context.click({ target });
  assert.equal(buttons['.btn-edit-batch'].style.display, 'none');
  assert.equal(buttons['.btn-save-batch'].style.display, '');
  action = '.btn-cancel-batch';
  await s.context.click({ target });
  assert.equal(buttons['.btn-edit-batch'].style.display, '');
  assert.equal(buttons['.btn-save-batch'].style.display, 'none');
});

test('map search highlights an opaque item identifier without using it as CSS', async () => {
  const s = setup({ _mapAllLocations: [], _mapSearchHighlightItemId: hostileId,
    _mapEntriesForLocation: () => [{ item: { id: hostileId, name: 'Test' }, itemLocation: {} }],
    _mapItemImageUrl: () => '',
    _mapLifecycle:null,_mapDrawerSerial:0,_mapDrawerReadSerial:0,_mapInventoryCache:{entriesByLocation:{}},_mapNumber:value=>Number(value)||0,
  });
  let highlighted = false;
  const tag = { dataset: { itemId: hostileId }, classList: { add: () => { highlighted = true; } },
    closest: () => null, scrollIntoView() {},
  };
  const el = s.node('#map-drawer-items');
  el.querySelector = selector => {if(['#map-items-prev','#map-items-next'].includes(selector))return null;assert.fail(`identifier must not be CSS: ${selector}`);};
  el.querySelectorAll = selector => { assert.equal(selector, '.shelf-tag'); return [tag]; };
  s.context.window.IGSDiagnostics = { capture: (_label, err) => { throw err; } };
  s.context.window.DB={getMapShelfItems:async()=>({entries:[{item:{id:hostileId,name:'Test'},itemLocation:{}}],total:1,page:1,perPage:25})};
  vm.runInContext(section('modules/map.js', 'async function _mapLoadDrawerItems(', 'function _mapCloseDrawer('), s.context);
  await s.context._mapLoadDrawerItems('shelf');
  assert.equal(highlighted, true);
});

test('live sibling renders encode item and lot identifiers', async t => {
  const cases = [
    ['worker search', 'data-id', async (s, id) => {
      Object.assign(s.context, { fmtDateShort() {} });
      s.context.window.ItemCache = { get: async () => [{ id, name: 'Test' }] };
      vm.runInContext(read('modules/worker-page.js'), s.context);
      const wp = s.context.window.WorkerPage.create(s.container, { dropdownId: 'dropdown' });
      await wp.init();
      wp.runSearch('Test', () => {});
      return s.node('#dropdown').innerHTML;
    }],
    ['scan lot selection', 'data-batch-id', async (s, id) => {
      Object.assign(s.context, { $id: name => s.node('#' + name), wp: { esc: s.context.escHtml },
        ACTION_CONFIG: { count: { batches: true } }, currentAction: 'count',
        selectedItem: null, selectedBatch: null,
        disposed:false,pending:false,revision:0,qtyOf:batch=>Number(batch.remaining??batch.quantity??0),
      });
      s.context.window.DB = { getBatchesByItem: async () => [{ id, quantity: 2 }] };
      vm.runInContext(section('scan.js', '    async function onItemSelected(', '    function proceedToForm('), s.context);
      await s.context.onItemSelected({ id: 'item', name: 'Test' });
      return s.node('#batch-list').innerHTML;
    }],
    ['map shelf items', 'data-item-id', async (s, id) => {
      Object.assign(s.context, { _mapAllLocations: [], _mapSearchHighlightItemId: null,
        _mapEntriesForLocation: () => [{ item: { id, name: 'Test' }, itemLocation: {} }],
        _mapItemImageUrl: () => '',
        _mapLifecycle:null,_mapDrawerSerial:0,_mapDrawerReadSerial:0,_mapInventoryCache:{entriesByLocation:{}},_mapNumber:value=>Number(value)||0,
      });
      s.context.window.DB={getMapShelfItems:async()=>({entries:[{item:{id,name:'Test'},itemLocation:{}}],total:1,page:1,perPage:25})};
      s.context.window.IGSDiagnostics = { capture: (_label, err) => { throw err; } };
      vm.runInContext(section('modules/map.js', 'async function _mapLoadDrawerItems(', 'function _mapCloseDrawer('), s.context);
      await s.context._mapLoadDrawerItems('shelf');
      return s.node('#map-drawer-items').innerHTML;
    }],
    ['orders', 'data-item-id', async (s, id) => {
      vm.runInContext(section('modules/orders.js', 'function _toCasesUnits(', '/** Convert cases') +
        section('modules/orders.js', 'function _renderOrderForm(', '// ─── PRINT'), s.context);
      s.context._renderOrderForm(s.container, {items:[{id,name:'Test',caseQty:1,onHand:0,sold:0}],page:1,perPage:25,total:1}, {drafts:new Map(),canManage:true});
      return s.container.innerHTML;
    }],
  ];
  for (const [name, attribute, render] of cases) {
    await t.test(name, async () => {
      for (const id of ids) {
        assertIds(await render(setup(), id), attribute, id, 1);
      }
    });
  }
});

test('supplier choices and settings actions encode opaque supplier identifiers', async () => {
  for (const id of ids) {
    const suppliers = [{ id, name: 'First' }, { id: 'second', name: 'Second' }];
    const s = setup({ window: { DB: { getAllSuppliers: async () => suppliers } } });
    s.node('#orders-body').querySelector = selector => s.node(selector);
    vm.runInContext(read('modules/orders.js'), s.context);
    await s.context._ordersInit(s.container);
    assertIds(s.node('#orders-body').innerHTML.split('</select>')[0].replace('<option value="">— Select supplier —</option>', '').replace('<option value="second">Second</option>', ''), 'value', id, 1);
    vm.runInContext(read('modules/settings-suppliers.js'), s.context);
    const api = s.context.window.IGSSettingsSuppliers.createApi({ container: s.container, esc: s.context.escHtml });
    await api.loadSuppliersTable();
    const firstRow = s.node('#suppliers-tbody').innerHTML.split('</tr>')[0];
    assertIds(firstRow, 'data-sup-id', id, 1);
    assertIds(firstRow, 'data-id', id, 2);
  }
});

test('location shelf actions and inventory options encode opaque identifiers', () => {
  for (const id of ids) {
    const s = setup({ _mapAllLocations: [{ id, label: 'Shelf' }], _mapLocationSummary: {},
      _mapDrawerSerial:0,_mapDetailSerial:0,_mapLifecycle:null,
      _mapRenderShelves() {}, _mapCanManage: () => false, _mapEditMode: true, _mapLoadDrawerItems() {} });
    s.node('#map-drawer').classList = { add() {} };
    vm.runInContext(section('modules/map.js', 'function _mapOpenDrawer(', 'async function _mapLoadDrawerItems('), s.context);
    s.context._mapOpenDrawer(id);
    assertIds(s.node('#map-drawer-body').innerHTML, 'data-id', id, 2);
    Object.assign(s.context, { canEditItems: false, allLocs: [{ id, label: 'Shelf' }], item: { location: { shelfId: id } }, _updateShelfFields() {} });
    s.node('#field-shelf-id').removeEventListener = () => {};
    vm.runInContext(section('modules/inventory.js', "      const sel = container.querySelector('#field-shelf-id');", "      openModal('modal-overlay'"), s.context);
    assert.equal(s.node('#field-shelf-id').disabled, true);
    assertIds(s.node('#field-shelf-id').innerHTML.replace('<option value="">— none —</option>', ''), 'value', id, 1);
  }
});

test('discard delete actions encode opaque identifiers in legacy and report views', () => {
  const legacy = read('modules/discards.js');
  assert.match(legacy, /data-discard-id=\\?"\$\{esc\(row\.id\)\}/);
  const s = setup({ fmtCurrency: () => '$0', remoteReports: false, rptPages: { discards: 1 }, RPT_PER_PAGE: 50, _rptPaginate() {} });
  vm.runInContext(section('modules/reports.js', 'function renderDiscardTable(', '// ── RECEIVED'), s.context);
  for (const id of ids) {
    s.context.renderDiscardTable([{ id }]);
    assertIds(s.node('#discards-tbody').innerHTML, 'data-id', id, 1);
  }
});

test('print queue cards encode job identifiers and use card-local previews', async () => {
  for (const id of ids) {
    const cards = [];
    const s = setup({ state:{tab:'all',serial:1},active:()=>true, allJobs: [{ id, status: 'pending' }, { id, status: 'printed' }],
      currentTab: 'all', selectedIds: new Set(), wMm: 57, hMm: 32, barcodeFormat: 'CODE128',
      updateSelectBtn() {}, buildLabelEl: async () => ({ style:{}, classList: { add() {} } }),
      document: { createDocumentFragment:()=>({appendChild(){}}),createElement: () => {
        const card = { dataset: {}, querySelector: selector => {
          assert.equal(selector, '.pq-card-preview', 'preview must not interpolate a job ID into CSS');
          return { appendChild() {} };
        } };
        cards.push(card); return card;
      } },
    });
    s.node('#pq-list').replaceChildren = () => {};
    s.context.$=s.node;
    vm.runInContext(section('modules/print-queue.js', '    async function renderList(', '    async function refresh('), s.context);
    await s.context.renderList({jobs:s.context.allJobs,config:{width:57,height:32,fields:{}}},1);
    for (const card of cards) assertIds(card.innerHTML, 'data-id', id, 3);
  }
});

test('label QR and barcodes use their own elements, not ID-derived selectors', async () => {
  const callbacks = [];
  const barcodeTargets = [];
  const s = setup({ defaults:{name:true,sku:true,barcode:true,qr:true,caseQty:true},getSetting: async () => ({}), formatBarcode: x => x,
    CSS: { escape: value => value }, requestAnimationFrame: fn => callbacks.push(fn), JsBarcode: el => barcodeTargets.push(el),
    QRCode: { toCanvas: (_canvas, _value, _opts, cb) => cb(null) },
    captureOnce: (_key, _action, err) => { throw err; },
  });
  s.context.window.QRCode = s.context.QRCode;
  const elements = [];
  function element(tag) {
    const el = { tag, style: {}, dataset: {}, children: [], setAttribute() {},
      appendChild(child) { this.children.push(child); }, toDataURL: () => 'data:image/png;base64,',
      querySelector(selector) {
        assert.ok(/^\.[a-z-]+$/.test(selector), `only static class selectors allowed: ${selector}`);
        return elements.find(e => e.className === selector.slice(1)) || null;
      },
    };
    elements.push(el); return el;
  }
  s.context.document = { createElement: element, createElementNS: (_ns, tag) => element(tag) };
  vm.runInContext(section('modules/print-queue.js', '  async function buildLabelEl(', '  /* ─── page init'), s.context);
  await s.context.buildLabelEl({ id: hostileId, barcode: '123', caseBarcode: '456' }, 57, 32);
  callbacks.forEach(fn => fn());
  assert.equal(barcodeTargets.length, 2);
  assert.ok(barcodeTargets.every(el => el && el.tag === 'svg'));
  assert.equal(elements.find(e => e.className === 'pq-label-qr').children[0].tag, 'img');
});

test('phone site options preserve literal entities in site IDs and names', async () => {
  const s = setup({ $: id => s.node('#' + id),
    bindEvents() {}, showModeLauncher() {}, loadPhoneContext: async () => {},
    updateSyncState: async () => {}, setInterval() {},
  });
  s.context.document.body = { classList: { add() {} } };
  s.context.window.addEventListener = s.context.document.addEventListener = () => {};
  s.context.window.IGSAuth = { ready: Promise.resolve(true) };
  s.context.window.IGSSite = { ready: Promise.resolve(), getSites: () => [{ id: hostileId, name: 'Name &quot; <b>' }], getActiveId: () => hostileId };
  // Preserve the phone IIFE scope: its local const esc must not collide with
  // the shared UI helper's global var esc (Node 22 correctly rejects that).
  vm.runInContext('globalThis.phoneBoot = (() => {\n' + section('phone/phone-app.js', '  const esc =', '  function toast(') + section('phone/phone-app.js', '  async function boot()', "  if (document.readyState") + '\nreturn boot; })();', s.context);
  await s.context.phoneBoot();
  const html = s.node('#phone-site-select').innerHTML;
  assert.equal(html, `<option value="${s.context.escHtml(hostileId).replace(/'/g, '&#039;')}" selected>Name &amp;quot; &lt;b&gt;</option>`);
});

test('inventory lot rows and all lot action buttons encode opaque lot identifiers', async () => {
  const s = setup({ canCountStock: true, getBatchesByItem: async () => s.context.batches,
    window: { DB: { getBatchHistoryByItem: async () => [] } },
  });
  vm.runInContext(section('modules/inventory.js', '    async function renderBatchList(', '    async function openTransferDialog('), s.context);
  for (const id of ids) {
    s.context.batches = [{ id, quantity: 2 }];
    await s.context.renderBatchList('item-123');
    const html = s.node('#batch-list').innerHTML;
    assertIds(html, 'data-batch-row', id, 1);
    assertIds(html, 'data-batch-id', id, 5);
  }
});

test('inventory rows and all item action buttons encode opaque item identifiers', () => {
  const s = setup({ currentPage: 1, perPage: 10, pageTotal: 1, sortField: 'name', sortDir: 'asc',
    canEditItems: true, canDeleteItems: true, departmentLabel: () => 'Test',
    renderPaginationBar() {},
  });
  vm.runInContext(section('modules/inventory.js', '    function renderPage()', '    function renderPaginationBar('), s.context);
  for (const id of ids) {
    s.context.sortedItems = [{ id, name: 'Test', sku: 'SKU', quantity: 1 }];
    s.context.renderPage();
    assertIds(s.node('#inventory-tbody').innerHTML, 'data-id', id, 5);
  }
});
