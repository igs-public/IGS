'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('movement summary preserves daily detail totals and discard labels', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.query("INSERT INTO items(id,name,sku) VALUES('movement-item','Movement item','MOVEMENT')");
  const date = new Date().toISOString().slice(0, 10);
  const entries = [
    ['a', 'stock_in', 12, null, null],
    ['b', 'count_adjust', 5, null, null],
    ['c', 'discard', -2, 'expired', '2026-01-01'],
    ['d', 'discard', -3, 'damaged', '2026-02-01'],
    ['e', 'discard', -1, 'expired', '2026-02-01'],
    ['f', 'transfer_out', -2, null, null],
  ];
  for (const [index, [id, type, qty, reason, expiry]] of entries.entries()) {
    f.db.query(`INSERT INTO inventory_events(id,item_id,site_id,type,quantity,reason,expiry_date,created_at)
      VALUES($1,'movement-item','local-main-site',$2,$3,$4,$5,$6)`,
      [id,type,qty,reason,expiry,`${date}T12:00:0${index}.000Z`]);
  }
  const summary = await f.request('/api/items/movement-item/movements?range=1y', { identity });
  const detail = await f.request('/api/items/movement-item/movements?range=1y&includeEvents=1', { identity });
  assert.equal(summary.status, 200);
  assert.equal(detail.status, 200);
  assert.deepEqual(summary.body.data.totals, detail.body.data.totals);
  assert.deepEqual(summary.body.data.points, detail.body.data.points);
  assert.deepEqual(summary.body.data.points[0].discardReasons, ['expired', 'damaged']);
  assert.deepEqual(summary.body.data.points[0].discardExpiryDates, ['2026-01-01', '2026-02-01']);
});
