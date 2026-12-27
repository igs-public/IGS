'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('site boundaries cover route casing, child IDs, movements, sync and retired tokens', async t => {
  const { request, db, setup } = await securityServer(t);
  const admin = await setup();
  const site = (await request('/api/sites', { method: 'POST', identity: admin, body: { name: 'Other site' } })).body.data.id;
  db.query("INSERT INTO items(id,name) VALUES ('item','Item')");
  for (const [prefix, siteId] of [['main', 'local-main-site'], ['other', site]]) {
    db.query('INSERT INTO inventory_lots(id,item_id,site_id,quantity) VALUES($1,$2,$3,5)', [prefix, 'item', siteId]);
    db.query('INSERT INTO locations(id,name,site_id) VALUES($1,$2,$3)', [prefix, prefix, siteId]);
    db.query('INSERT INTO inventory_documents(id,site_id) VALUES($1,$2)', [prefix, siteId]);
    db.query('INSERT INTO inventory_document_lines(id,invoice_id,name) VALUES($1,$2,$3)', [prefix, prefix, prefix]);
    db.query('INSERT INTO inventory_events(id,item_id,site_id,type,quantity) VALUES($1,$2,$3,$4,5)', [prefix, 'item', siteId, 'batch_in']);
  }
  const token = await request('/api/api-tokens', { method: 'POST', identity: admin,
    body: { name: 'Reader', permissions: ['inventory.read', 'reports.view'] } });
  assert.equal(token.status, 201);
  const headers = { authorization: `Bearer ${token.body.data.token}` };
  for (const path of ['/api/inventory-lots', '/api/InVeNtOrY-LoTs/', '/api/locations', '/api/stock', '/api/invoices']) {
    const result = await request(path, { headers });
    assert.equal(result.status, 200, path);
    assert.deepEqual(result.body.data.map(row => row.id), ['main'], path);
  }
  assert.equal((await request('/api/InVeNtOrY-LoTs?site_id=' + site, { headers })).status, 403);
  for (const route of ['/api/orders', '/api/pos/sales']) assert.equal((await request(route, { headers })).status, 403);
  const movements = await request('/api/items/item/movements?includeEvents=1', { headers });
  assert.equal(movements.status, 200);
  assert.ok(!movements.body.data.events.some(row => row.id === 'other'));
  assert.equal(movements.body.data.salesScope, 'unavailable');
  const pull = await request('/api/sync/pull?tables=inventory_lots,inventory_document_lines,locations,inventory_events', { identity: admin });
  for (const rows of Object.values(pull.body.data)) assert.deepEqual(rows.map(row => row.id), ['main']);
  const denied = [
    ['/api/inventory-lots', { id: 'other', item_id: 'item', quantity: 99 }],
    ['/api/invoices/other/lines', { lines: [{ id: 'new', name: 'Wrong site' }] }],
    ['/api/invoices/main/lines', { lines: [{ id: 'new', name: 'Rollback' }, { id: 'other', name: 'Steal' }] }],
    ['/api/item-locations', { id: 'new', item_id: 'item', location_id: 'other' }],
    ['/api/stock', { id: 'new', item_id: 'item', batch_id: 'other', type: 'batch_in', quantity: 1 }],
  ];
  for (const [route, body] of denied) assert.ok([403, 404, 409].includes((await request(route, { method: 'POST', identity: admin, body })).status), route);
  assert.equal(db.query("SELECT count(*) AS n FROM inventory_document_lines WHERE id='new'").rows[0].n, 0);
  for (const operation of ['update', 'delete']) {
    const result = await request('/api/sync/push', { method: 'POST', identity: admin, body: {
      clientId: 'test', ops: [{ operation, table: 'inventory_lots', recordId: 'other', payload: { id: 'other', item_id: 'item', quantity: 99 }, updatedAt: new Date().toISOString() }],
    } });
    assert.equal(result.body.applied, 0);
    assert.equal(result.body.errors.length, 1);
  }
  assert.equal(db.query("SELECT quantity FROM inventory_lots WHERE id='other'").rows[0].quantity, 5);
  db.query("UPDATE sites SET deleted_at=NOW() WHERE id='local-main-site'");
  assert.ok([401, 403].includes((await request('/api/inventory-lots', { headers })).status));
});
