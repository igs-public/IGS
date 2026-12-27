'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('create-only access cannot edit, delete or revive records through direct, bulk or sync writes', async t => {
  const { request, setup, login, db } = await securityServer(t);
  const admin = await setup();
  const created = await request('/api/users', { method: 'POST', identity: admin, body: {
    username: 'creator', password: 'creator-password', permissions: ['inventory.read', 'items.create', 'stock.receive'],
  } });
  assert.equal(created.status, 201);
  const creator = await login('creator', 'creator-password');
  db.query("INSERT INTO items(id,name,sku) VALUES('existing','Original','EXISTING')");
  db.query("INSERT INTO items(id,name,sku,deleted_at) VALUES('retired','Retired','RETIRED',NOW())");
  db.query("INSERT INTO inventory_lots(id,item_id,quantity,site_id) VALUES('batch','existing',5,'local-main-site')");
  for (const id of ['existing', 'retired']) {
    const payload = { id, name: 'Tampered', sku: id.toUpperCase(), deleted_at: null };
    assert.equal((await request('/api/items', { method: 'POST', identity: creator, body: payload })).status, 403);
    assert.equal((await request('/api/items/bulk', { method: 'POST', identity: creator, body: { items: [{ id: 'rollback', name: 'Rollback' }, payload] } })).status, 403);
    assert.equal(db.query("SELECT count(*) AS n FROM items WHERE id='rollback'").rows[0].n, 0);
    for (const operation of ['create', 'upsert', 'update']) {
      const result = await request('/api/sync/push', { method: 'POST', identity: creator, body: {
        clientId: 'test', ops: [{ operation, table: 'items', recordId: id, payload, updatedAt: new Date(Date.now() + 10000).toISOString() }],
      } });
      assert.equal(result.body.applied, 0);
      assert.equal(result.body.errors.length, 1);
    }
    assert.equal((await request('/api/inventory-operations', { method: 'POST', identity: creator,
      body: { action: 'item', operationId: id, item: payload } })).status, 403);
  }
  assert.equal((await request('/api/inventory-lots', { method: 'POST', identity: creator,
    body: { id: 'batch', item_id: 'existing', quantity: 99 } })).status, 403);
  assert.equal((await request('/api/items', { method: 'POST', identity: creator, body: { id: 'new', name: 'New' } })).status, 201);
  assert.equal((await request('/api/inventory-lots', { method: 'POST', identity: creator,
    body: { id: 'new-batch', item_id: 'new', quantity: 2 } })).status, 201);
  assert.equal(db.query("SELECT quantity FROM inventory_lots WHERE id='batch'").rows[0].quantity, 5);
  db.query("UPDATE users SET permissions='[\"items.edit\"]' WHERE id=$1", [creator.userId]);
  assert.equal((await request('/api/items/existing', { method: 'PUT', identity: creator, body: { deleted_at: new Date().toISOString() } })).status, 403);
  assert.equal((await request('/api/items/existing', { method: 'PUT', identity: creator, body: { name: 'Allowed edit' } })).status, 200);
});
