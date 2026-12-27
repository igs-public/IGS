"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/activity.js"), "utf8");

test("activity page exposes audit user column and filter", () => {
  assert.match(source, /<label>User<\/label>/);
  assert.match(source, /id="filter-user"/);
  assert.match(source, /<th>User<\/th>/);
  assert.match(source, /r\.userLabel = r\.userUsername \|\| r\.userDisplayName/);
  assert.match(source, /<td>\$\{esc\(r\.userLabel \|\| 'Unknown'\)\}<\/td>/);
});

test("activity renders discard audit, count variance, and searchable missing-item history", async () => {
  const html = new Map();
  const values = new Map();
  const events = new Map();
  const context = {
    AbortController,
    window: {
      LogsDB: {
        getAllStockLog: async () => [
          { id: 'count', itemId: 'item', type: 'count_adjust', qty: 9, variance: -3, loggedAt: '2026-10-13T12:00:00Z' },
          { id: 'invoice', itemId: 'item', type: 'invoice_in', qty: 3, loggedAt: '2026-10-13T11:00:00Z' },
          { id: 'hostile-meta', itemId: 'item', type: 'use', qty: 1, loggedAt: '2026-10-13T10:00:00Z', meta: { qtyBefore: '<img src=x onerror=alert(1)>', qtyAfter: 0 } },
          { id: 'missing', itemId: 'removed', type: 'batch_in', qty: 2, loggedAt: '2026-10-12T12:00:00Z' },
          { id: 'old-count', itemId: 'item', type: 'count_adjust', qty: 7, loggedAt: '2026-10-11T12:00:00Z' },
        ],
        getAllConsumption: async () => [],
        getAllDiscards: async () => [
          { id: 'discard', itemId: 'item', qty: 5, reason: 'Expired', userUsername: 'worker', discardedAt: '2026-10-13T13:00:00Z', meta: { qtyBefore: 5, qtyAfter: 0 } },
          { id: 'hidden', itemId: 'item', qty: 100, deletedAt: '2026-10-13T14:00:00Z' },
        ],
      },
      ItemCache: { get: async () => [{ id: 'item', name: 'Test Item', sku: 'TEST' }] },
    },
    on: (id, type, handler) => events.set(`${id}:${type}`, handler),
    getFormString: id => values.get(id) || '',
    setFormValue: (id, value) => values.set(id, value),
    setText: (id, value) => html.set(id, value),
    setHTML: (id, value) => html.set(id, value),
    showEl() {}, hideEl() {}, buildPaginationBar() {},
    fmtDate: value => value,
    esc: value => String(value ?? ''),
  };
  vm.runInNewContext(source, context);
  await context.window.IGS_PAGES.activity.init({ innerHTML: '', querySelector: () => ({ style: {} }) });
  assert.equal(html.get('stat-discard'), '5');
  assert.equal(html.get('stat-in'), '5');
  assert.equal(html.get('stat-total'), '6');
  assert.match(html.get('activity-tbody'), /worker/);
  assert.match(html.get('activity-tbody'), /Expired/);
  assert.match(html.get('activity-tbody'), />-3<\/td>/);
  assert.match(html.get('activity-tbody'), /12 → 9/);
  assert.match(html.get('activity-tbody'), /5 → 0/);
  assert.match(html.get('activity-tbody'), /Unknown item/);
  assert.match(html.get('activity-tbody'), /Invoice Received/);
  assert.match(html.get('activity-tbody'), /invoice receipt/);
  assert.doesNotMatch(html.get('activity-tbody'), /<img src=x/);
  assert.match(html.get('activity-tbody'), /— → 0/);
  assert.doesNotMatch(html.get('activity-tbody'), />\+7<\/td>/);
  values.set('filter-search', 'test');
  events.get('filter-search:input')();
  assert.doesNotMatch(html.get('activity-tbody'), /Unknown item/);
  values.set('filter-type', 'discard');
  events.get('filter-type:change')();
  assert.match(html.get('activity-tbody'), /Expired/);
  assert.doesNotMatch(html.get('activity-tbody'), /Count Adjust/);
  values.set('filter-type', 'invoice_in');
  events.get('filter-type:change')();
  assert.match(html.get('activity-tbody'), /Invoice Received/);
  assert.doesNotMatch(html.get('activity-tbody'), /Count Adjust/);
});
