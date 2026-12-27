'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('deferred report transactions hold a snapshot without blocking a writer', async t => {
  const f = await securityServer(t);
  const { createSqlitePool } = require('../db/sqlite/pool');
  const writer = createSqlitePool({ filename: f.db.filename });
  t.after(() => writer.close());
  f.db.transaction(() => {
    assert.equal(f.db.query('SELECT COUNT(*) AS count FROM items').rows[0].count, 0);
    writer.query("INSERT INTO items(id,name,sku) VALUES('concurrent','Concurrent','CONCURRENT')");
    assert.equal(f.db.query('SELECT COUNT(*) AS count FROM items').rows[0].count, 0);
  }, { deferred: true });
  assert.equal(f.db.query('SELECT COUNT(*) AS count FROM items').rows[0].count, 1);
});

test('worker reports match the database snapshot and recover after validation errors', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.query("INSERT INTO items(id,name,sku) VALUES('worker-item','Worker item','WORKER')");
  f.db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity) VALUES('worker-event','worker-item','local-main-site','stock_in',7)");
  const { reconciliationReport } = require('../routes/reconciliation-report');
  const expected = reconciliationReport(f.db, 'local-main-site', {});
  const [first, invalid, second] = await Promise.all([
    f.request('/api/pos/reconciliation/report', { identity }),
    f.request('/api/pos/reconciliation/report?dateFrom=invalid', { identity }),
    f.request('/api/pos/reconciliation/report', { identity }),
  ]);
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.data, expected);
  assert.equal(invalid.status, 400);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.data, expected);
});

test('large reports compress only when the client accepts gzip', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.transaction(() => {
    for (let i = 0; i < 400; i++) {
      const id = `gzip-${i}`;
      f.db.query('INSERT INTO items(id,name,sku) VALUES($1,$2,$3)', [id, `Item ${i} ${'long name '.repeat(12)}`, id]);
      f.db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity) VALUES($1,$2,'local-main-site','stock_in',1)", [`event-${i}`, id]);
    }
  });
  const plain = await f.request('/api/pos/reconciliation/report', { identity, headers: { 'accept-encoding': 'identity' } });
  const compressed = await f.request('/api/pos/reconciliation/report', { identity, headers: { 'accept-encoding': 'gzip' } });
  const refused = await f.request('/api/pos/reconciliation/report', { identity, headers: { 'accept-encoding': 'gzip;q=0' } });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.equal(refused.headers.get('content-encoding'), null);
  assert.deepEqual(compressed.body, plain.body);
  assert.deepEqual(refused.body, plain.body);
  assert.ok(Number(compressed.headers.get('content-length')) < Number(plain.headers.get('content-length')));
});
