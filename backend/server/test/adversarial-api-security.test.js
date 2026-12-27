'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

async function raw(response) {
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body, headers: response.headers };
}

test('hostile API input fails closed without corrupting state or availability', async t => {
  const app = await securityServer(t, { IGS_JSON_LIMIT: '1kb', IGS_ITEM_IMAGE_UPLOAD_LIMIT: '64' });
  const anonymous = await app.anonymous();

  const malformed = await raw(await fetch(app.base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: anonymous.cookie, 'x-csrf-token': anonymous.csrf },
    body: '{"username":"admin","password":',
  }));
  assert.equal(malformed.status, 400);
  assert.doesNotMatch(JSON.stringify(malformed.body), /stack|sqlite|syntaxerror|node_modules/i);

  const oversized = await raw(await fetch(app.base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: anonymous.cookie, 'x-csrf-token': anonymous.csrf },
    body: JSON.stringify({ username: 'admin', password: 'x'.repeat(2048) }),
  }));
  assert.equal(oversized.status, 413);
  assert.equal((await app.request('/api/health')).status, 200, 'server must remain available after rejected bodies');

  const admin = await app.setup();
  const marker = '<img src=x onerror=alert(1)>';
  assert.equal((await app.request('/api/items', { method: 'POST', identity: admin,
    body: JSON.parse('{"id":"hostile-item","name":"' + marker.replaceAll('"', '\\"') + '","sku":"HOSTILE","__proto__":{"polluted":true}}') })).status, 201);
  assert.equal({}.polluted, undefined);

  const injection = await app.request('/api/items/lookup?q=' + encodeURIComponent("' OR 1=1 --"), { identity: admin });
  assert.equal(injection.status, 200);
  assert.deepEqual(injection.body.data, []);
  assert.equal(app.db.query("SELECT name FROM items WHERE id='hostile-item'").rows[0].name, marker);
  assert.equal(app.db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='items'").rows[0].n, 1);

  app.db.query("UPDATE items SET image_path='../../package.json', image_mime='application/json' WHERE id='hostile-item'");
  const traversal = await app.request('/api/items/hostile-item/image', { identity: admin });
  assert.equal(traversal.status, 404);
  assert.doesNotMatch(JSON.stringify(traversal.body), /package|workspace|github/i);

  const upload = new FormData();
  upload.append('image', new Blob([Buffer.alloc(128)], { type: 'image/png' }), 'oversized.png');
  const uploadResponse = await raw(await fetch(app.base + '/api/items/hostile-item/image', {
    method: 'POST', headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf }, body: upload,
  }));
  assert.equal(uploadResponse.status, 413);
  assert.doesNotMatch(JSON.stringify(uploadResponse.body), /stack|multer|node_modules/i);

  assert.equal((await app.request('/api/sites', { method: 'POST', identity: admin,
    body: { id: 'hostile-other-site', name: 'Other site' } })).status, 201);
  const spoofed = await app.request('/api/inventory-operations', { method: 'POST', identity: admin, body: {
    operationId: 'hostile-site-spoof', action: 'receive', siteId: 'hostile-other-site',
    batch: { itemId: 'hostile-item', quantity: 1 },
  } });
  assert.equal(spoofed.status, 403);
  assert.equal(app.db.query("SELECT COUNT(*) AS n FROM inventory_lots WHERE item_id='hostile-item'").rows[0].n, 0);

  const receive = { operationId: 'hostile-replay', action: 'receive', batch: { itemId: 'hostile-item', quantity: 2 } };
  assert.equal((await app.request('/api/inventory-operations', { method: 'POST', identity: admin, body: receive })).status, 200);
  const created = await app.request('/api/users', { method: 'POST', identity: admin,
    body: { username: 'hostile-worker', password: 'worker-password', permissions: ['inventory.read', 'stock.receive'] } });
  assert.equal(created.status, 201);
  const worker = await app.login('hostile-worker', 'worker-password');
  const replay = await app.request('/api/inventory-operations', { method: 'POST', identity: worker, body: receive });
  assert.equal(replay.status, 409);
  assert.equal(app.db.query("SELECT COUNT(*) AS n FROM inventory_lots WHERE item_id='hostile-item'").rows[0].n, 1);

  assert.equal((await app.request('/api/items', { identity: admin })).status, 200,
    'server must remain healthy after the complete hostile-input sequence');
});
