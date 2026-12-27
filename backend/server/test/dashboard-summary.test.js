'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');
async function fixture(t, overrides) {
  const f = await securityServer(t, overrides), identity = await f.setup();
  return { ...f, identity, summary: async days => {
    const r = await f.request(`/api/dashboard/summary?expiryWarningDays=${days || 7}`, { identity });
    assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.data;
  } };
}

test('Dashboard returns only card aggregates, including missing and negative balances', async t => {
  const f = await fixture(t);
  f.db.query("INSERT INTO departments(id,code,name) VALUES ('food','01','Food')");
  f.db.query(`INSERT INTO items(id,name,department_id,low_stock_threshold,deleted_at) VALUES
    ('missing','Missing','food',2,NULL),('negative','Negative','food',2,NULL),
    ('boundary','Boundary','food',2,NULL),('above','Above','food',2,NULL),('deleted','Deleted','food',2,NOW())`);
  f.db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('negative','local-main-site',-2),('boundary','local-main-site',2),('above','local-main-site',3)");
  const s = await f.summary();
  assert.equal(s.totalItems, 4); assert.equal(s.lowStockCount, 3);
  assert.equal(s.outOfStockCount, 1); assert.equal(s.negativeStockCount, 1);
  assert.deepEqual(Object.keys(s).sort(), ['consumption','discarded','expiry','lowStockCount','negativeStockCount','outOfStockCount','posImport','received','totalItems']);
  assert.ok(JSON.stringify(s).length < 500);
  assert.deepEqual(s.expiry, { total: 0, days: 30 });
});

test('movement cards use the stock ledger and retain POS-import freshness without double counting', async t => {
  const f = await fixture(t);
  f.db.query("INSERT INTO items(id,name) VALUES ('milk','Milk'),('bread','Bread')");
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  f.db.query(`INSERT INTO inventory_events(id,item_id,site_id,type,quantity,created_at,deleted_at) VALUES
    ('manual','milk','local-main-site','consumption',-7,datetime('now'),NULL),
    ('milk-pos-a','milk','local-main-site','plu_out',-1,datetime('now'),NULL),
    ('milk-pos-b','milk','local-main-site','plu_out',-2,datetime('now'),NULL),
    ('bread-pos','bread','local-main-site','plu_out',-11,datetime('now'),NULL),
    ('received','bread','local-main-site','invoice_in',100,datetime('now'),NULL),
    ('batch-received','milk','local-main-site','batch_in',9,datetime('now'),NULL),
    ('transfer-received','milk','local-main-site','transfer_in',4,datetime('now'),NULL),
    ('count','bread','local-main-site','count_adjust',-100,datetime('now'),NULL),
    ('discard','bread','local-main-site','discard',-100,datetime('now'),NULL),
    ('transfer','bread','local-main-site','transfer_out',-100,datetime('now'),NULL),
    ('old','bread','local-main-site','plu_out',-99,datetime('now','-8 days'),NULL),
    ('deleted','bread','local-main-site','plu_out',-99,datetime('now'),NOW()),
    ('other','bread','other','plu_out',-99,datetime('now'),NULL)`);
  f.db.query("INSERT INTO pos_sales(id,item_id,site_id,qty_sold) VALUES ('duplicate','bread','local-main-site',500)");
  f.db.query("INSERT INTO pos_imports(id,site_id,filename,imported_at,rows) VALUES ('import','local-main-site','pos.csv','2026-10-24T14:30:00.000Z','[]')");
  const summary = await f.summary();
  assert.deepEqual(summary.consumption, { weekUnits: 21,
    topItem: { itemName: 'Bread', totalQty: 11 } });
  assert.deepEqual(summary.received, { weekUnits: 113 });
  assert.deepEqual(summary.discarded, { weekUnits: 100 });
  assert.deepEqual(summary.posImport, { lastImportedAt: '2026-10-24T14:30:00.000Z' });
  f.db.query("DELETE FROM inventory_events WHERE type='consumption'");
  assert.equal((await f.summary()).consumption.weekUnits, 14, 'POS-only installations must not show zero usage');
  f.db.query('DELETE FROM inventory_events');
  const emptyUsage = await f.summary();
  assert.deepEqual(emptyUsage.consumption, { weekUnits: 0, topItem: null });
  assert.deepEqual(emptyUsage.received, { weekUnits: 0 });
  assert.deepEqual(emptyUsage.discarded, { weekUnits: 0 });
});

test('expiry card uses local calendar boundaries and counts only positive dated stock', async t => {
  const tz = new Date().getUTCHours() < 12 ? 'Etc/GMT+12' : 'Etc/GMT-14';
  const f = await fixture(t, { TZ: tz });
  f.db.query("INSERT INTO items(id,name) VALUES ('milk','Milk'),('deleted','Deleted')");
  f.db.query("UPDATE items SET deleted_at=NOW() WHERE id='deleted'");
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  const date = days => { const d = new Date(); d.setDate(d.getDate()+days); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  f.db.runBatch("INSERT INTO inventory_lots(id,item_id,site_id,remaining,expiry_date) VALUES ($1,'milk','local-main-site',1,$2)",
    [['expired',date(-1)],['today',date(0)],['boundary',date(30)],['later',date(31)],['long',date(60)]]);
  f.db.query("INSERT INTO inventory_lots(id,item_id,site_id,remaining,expiry_date) VALUES ('depleted','milk','local-main-site',0,$1),('other','milk','other',5,$1),('deleted-item','deleted','local-main-site',5,$1),('undated','milk','local-main-site',5,NULL)", [date(2)]);
  assert.deepEqual((await f.summary(14)).expiry, { total: 3, days: 30 });
  assert.deepEqual((await f.summary(90)).expiry, { total: 5, days: 90 });
});

test('empty catalog returns explicit zeros and no top item', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.summary(), { totalItems: 0, lowStockCount: 0,
    outOfStockCount: 0, negativeStockCount: 0, expiry: { total: 0, days: 30 },
    consumption: { weekUnits: 0, topItem: null },
    received: { weekUnits: 0 }, discarded: { weekUnits: 0 }, posImport: { lastImportedAt: null } });
});
