'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');
const paths = ['/api/dashboard/summary'];

test('dashboard endpoints require a live session and inventory.read; responses cannot be cached', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  for (const path of paths) {
    assert.equal((await f.request(path)).status, 401);
    const allowed = await f.request(path, { identity });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('cache-control'), 'no-store');
    assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff');
  }
  f.db.query('UPDATE users SET permissions=$1 WHERE id=$2', ['["page.dashboard"]', identity.userId]);
  for (const path of paths) assert.equal((await f.request(path, { identity })).status, 403);
  f.db.query('UPDATE users SET active=0 WHERE id=$1', [identity.userId]);
  assert.equal((await f.request('/api/dashboard/summary', { identity })).status, 401);
});

test('dashboard uses the active site for balances, lots, ledger movements and POS imports and rejects site spoofing', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  f.db.query("INSERT INTO items(id,name,low_stock_threshold) VALUES ('milk','Milk',5)");
  f.db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('milk','local-main-site',1),('milk','other',100)");
  f.db.query(`INSERT INTO inventory_lots(id,item_id,site_id,remaining,expiry_date) VALUES
    ('local-lot','milk','local-main-site',1,date('now','localtime','+2 days')),
    ('other-lot','milk','other',100,date('now','localtime','+20 days'))`);
  f.db.query(`INSERT INTO inventory_events(id,item_id,site_id,type,quantity) VALUES
    ('local-use','milk','local-main-site','consumption',-2),('other-use','milk','other','consumption',-99),
    ('local-receipt','milk','local-main-site','batch_in',4),('other-discard','milk','other','discard',-3)`);
  f.db.query(`INSERT INTO pos_imports(id,site_id,filename,imported_at,rows) VALUES
    ('local-import','local-main-site','local.csv','2026-10-20T10:00:00.000Z','[]'),
    ('other-import','other','other.csv','2026-10-21T10:00:00.000Z','[]')`);
  f.db.query("INSERT INTO locations(id,site_id,name,label,zone) VALUES ('local-shelf','local-main-site','Local','Shelf A','Cooler'),('other-shelf','other','Other','Shelf B','Freezer')");
  f.db.query("INSERT INTO item_locations(id,item_id,location_id) VALUES ('local-placement','milk','local-shelf'),('other-placement','milk','other-shelf')");
  const local = (await f.request('/api/dashboard/summary', { identity })).body.data;
  assert.equal(local.lowStockCount, 1);
  assert.equal(local.expiry.total, 1);
  assert.equal(local.consumption.weekUnits, 2);
  assert.equal(local.received.weekUnits, 4);
  assert.equal(local.discarded.weekUnits, 0);
  assert.equal(local.posImport.lastImportedAt, '2026-10-20T10:00:00.000Z');
  for (const path of paths) assert.equal((await f.request(`${path}?site_id=other`, { identity })).status, 403);
  assert.equal((await f.request('/api/site-context', { method: 'PUT', identity, body: { siteId: 'other' } })).status, 200);
  const other = (await f.request('/api/dashboard/summary', { identity })).body.data;
  assert.equal(other.lowStockCount, 0);
  assert.equal(other.expiry.total, 1);
  assert.equal(other.consumption.weekUnits, 99);
  assert.equal(other.received.weekUnits, 0);
  assert.equal(other.discarded.weekUnits, 3);
  assert.equal(other.posImport.lastImportedAt, '2026-10-21T10:00:00.000Z');
});

test('dashboard rejects invalid expiry windows and exposes no table endpoints', async t => {
  const f = await securityServer(t), identity = await f.setup();
  for (const days of ['0','-1','1.5','366','NaN','1%3BDROP%20TABLE%20items']) {
    assert.equal((await f.request(`/api/dashboard/summary?expiryWarningDays=${days}`, { identity })).status,400);
  }
  assert.equal((await f.request('/api/dashboard/tables/lowStock', { identity })).status,404);
  assert.equal((await f.request('/api/dashboard/summary', { identity })).status,200);
});

test('dashboard write paths reject CSRF and read-only accounts without changing stock', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.query("INSERT INTO items(id,name) VALUES ('milk','Milk')");
  f.db.query("INSERT INTO inventory_lots(id,item_id,site_id,remaining) VALUES ('lot','milk','local-main-site',3)");
  const writes = [
    ['/api/inventory-lots', { id: 'new-lot', item_id: 'milk', quantity: 2 }],
    ['/api/inventory-operations', { action: 'discard', operationId: 'dashboard-denied', batchId: 'lot', quantity: 1, reason: 'Expired' }],
  ];
  for (const [path, body] of writes) {
    const rejected = await f.request(path, { method: 'POST', identity, body, headers: { 'x-csrf-token': '' } });
    assert.equal(rejected.status, 403);
    assert.match(rejected.body.error, /CSRF/);
  }
  f.db.query('UPDATE users SET permissions=$1 WHERE id=$2', ['["page.dashboard","inventory.read"]', identity.userId]);
  for (const [path, body] of writes) assert.equal((await f.request(path, { method: 'POST', identity, body })).status, 403);
  assert.equal(f.db.query("SELECT remaining FROM inventory_lots WHERE id='lot'").rows[0].remaining, 3);
  assert.equal(f.db.query('SELECT COUNT(*) AS n FROM inventory_events').rows[0].n, 0);
  assert.equal(f.db.query('SELECT COUNT(*) AS n FROM inventory_lots').rows[0].n, 1);
});
