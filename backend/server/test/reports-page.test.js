'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('bounded activity report filters by site and protects report data', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  f.db.query("INSERT INTO items(id,name,sku) VALUES ('local','Local item','LOCAL'),('foreign','Foreign item','FOREIGN')");
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  f.db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity,created_at) VALUES ('one','local','local-main-site','batch_in',3,'2026-10-01T00:00:00Z'),('two','local','local-main-site','discard',-2,'2026-10-02T00:00:00Z'),('foreign','foreign','other','batch_in',99,'2026-10-03T00:00:00Z')");
  const response = await f.request('/api/reports/activity?limit=1&search=local', { identity });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.pagination.hasMore, true);
  assert.equal(response.body.summary.total, 2);
  assert.equal(response.body.summary.units_in, 3);
  assert.equal(response.body.summary.units_discarded, 2);
  assert.equal(response.body.data[0].item_name, 'Local item');
  assert.equal((await f.request('/api/reports/activity')).status, 401);
  await f.request('/api/users', { method: 'POST', identity, body: { username: 'no-report', password: 'no-report-password', permissions: ['inventory.read'] } });
  const denied = await f.login('no-report', 'no-report-password');
  assert.equal((await f.request('/api/reports/activity', { identity: denied })).status, 403);
});

test('activity report rejects malformed date filters', async t => {
  const f = await securityServer(t);
  const identity = await f.setup();
  const response = await f.request('/api/reports/activity?from=not-a-date', { identity });
  assert.equal(response.status, 400);
});

test('legacy discard history is bounded, filtered, aggregated, and site scoped', async t => {
  const f=await securityServer(t),identity=await f.setup();
  f.db.query("INSERT INTO departments(id,code,name) VALUES('food','100','Food')");
  f.db.query("INSERT INTO items(id,name,sku,department_id,cost_price) VALUES('item','Milk','0012','food',2.5)");
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES('other','local-company','Other')");
  f.db.query(`INSERT INTO inventory_events(id,item_id,site_id,type,quantity,reason,created_at) VALUES
    ('one','item','local-main-site','discard',-2,'Damaged','2026-10-01T00:00:00Z'),
    ('two','item','local-main-site','discard',-3,'Expired','2026-10-02T00:00:00Z'),
    ('foreign','item','other','discard',-99,'Damaged','2026-10-03T00:00:00Z')`);
  const response=await f.request('/api/discards?limit=1&departmentId=food&from=2026-10-01&to=2026-10-31',{identity});
  assert.equal(response.status,200,JSON.stringify(response.body));assert.equal(response.body.data.length,1);assert.equal(response.body.pagination.hasMore,true);
  assert.deepEqual(response.body.summary,{total:2,units:5,value:12.5,top_reason:'Damaged'});
  assert.equal(response.body.data[0].item_name,'Milk');assert.equal(response.body.data[0].item_sku,'0012');
  assert.equal((await f.request('/api/discards?limit=25&reason=Expired',{identity})).body.summary.total,1);
  assert.equal((await f.request('/api/discards?limit=25&from=bad',{identity})).status,400);
});
