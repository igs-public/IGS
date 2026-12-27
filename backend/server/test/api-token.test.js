'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function clearServerModules() {
  for (const relative of ['../db/sqlite/pool', '../db/pool', '../db/initialize', '../auth/runtime', '../middleware/session', '../routes/auth', '../index']) {
    try { delete require.cache[require.resolve(relative)]; } catch {}
  }
}

function closeSqlitePool() {
  try {
    const pool = require.cache[require.resolve('../db/pool')]?.exports;
    if (pool && typeof pool.close === 'function') pool.close();
  } catch {}
}

async function request(base, route, options = {}) {
  const response = await fetch(base + route, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  return { response, body: await response.json() };
}

test('site-bound API tokens authenticate read-only integration requests and can be revoked', async () => {
  const names = ['SQLITE_DB_PATH', 'SESSION_SECRET', 'DISABLE_AUTH', 'IGS_CSRF_PROTECTION'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-api-token-'));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, 'igs.sqlite');
    process.env.SESSION_SECRET = 'test-secret';
    process.env.DISABLE_AUTH = 'false';
    process.env.IGS_CSRF_PROTECTION = 'false';
    clearServerModules();

    const { startServer } = require('../index');
    server = await startServer({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.address().port}`;
    const setup = await request(base, '/api/auth/setup', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'correct-password', displayName: 'Admin' }) });
    const cookie = setup.response.headers.get('set-cookie').split(';')[0];

    const created = await request(base, '/api/api-tokens', {
      method: 'POST', headers: { cookie }, body: JSON.stringify({ name: 'Read integration', permissions: ['inventory.read'] }),
    });
    assert.equal(created.response.status, 201);
    assert.match(created.body.data.token, /^igs_/);
    assert.equal(created.body.data.siteId, 'local-main-site');
    assert.equal(created.body.data.status, 'active');
    assert.ok(created.body.data.expiresAt);

    const token = created.body.data.token;
    const items = await request(base, '/api/items', { headers: { authorization: `Bearer ${token}` } });
    assert.equal(items.response.status, 200);
    assert.equal((await request(base, '/api/items', { headers: { authorization: 'Bearer invalid' } })).response.status, 401);
    assert.equal((await request(base, '/api/items', {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ id: 'denied', name: 'Denied', sku: 'DENIED' }),
    })).response.status, 403);

    const item = await request(base, '/api/items', {
      method: 'POST', headers: { cookie }, body: JSON.stringify({ id: 'integration-item', name: 'Integration item', sku: 'INTEGRATION-1' }),
    });
    assert.equal(item.response.status, 201);
    const receiveToken = await request(base, '/api/api-tokens', {
      method: 'POST', headers: { cookie }, body: JSON.stringify({ name: 'Receive integration', permissions: ['inventory.receive'] }),
    });
    assert.equal(receiveToken.response.status, 201);
    const receive = await request(base, '/api/inventory-operations', {
      method: 'POST', headers: { authorization: `Bearer ${receiveToken.body.data.token}` },
      body: JSON.stringify({ operationId: 'receive-integration-1', action: 'receive', batch: { itemId: 'integration-item', quantity: 4 } }),
    });
    assert.equal(receive.response.status, 200, JSON.stringify(receive.body));
    assert.equal(receive.body.data.batch.quantity, 4);
    assert.equal((await request(base, '/api/inventory-operations', {
      method: 'POST', headers: { authorization: `Bearer ${receiveToken.body.data.token}` },
      body: JSON.stringify({ operationId: 'count-integration-denied', action: 'count', itemId: 'integration-item', quantity: 2 }),
    })).response.status, 403);
    assert.equal((await request(base, '/api/inventory-lots', {
      method: 'POST', headers: { authorization: `Bearer ${receiveToken.body.data.token}` },
      body: JSON.stringify({ id: 'raw-batch-denied', item_id: 'integration-item' }),
    })).response.status, 403);

    assert.equal((await request(base, `/api/api-tokens/${created.body.data.id}`, { method: 'DELETE', headers: { cookie } })).response.status, 200);
    assert.equal((await request(base, '/api/items', { headers: { authorization: `Bearer ${token}` } })).response.status, 401);
    assert.equal((await request(base, `/api/api-tokens/${receiveToken.body.data.id}`, { method: 'DELETE', headers: { cookie } })).response.status, 200);
    assert.equal((await request(base, '/api/inventory-operations', {
      method: 'POST', headers: { authorization: `Bearer ${receiveToken.body.data.token}` },
      body: JSON.stringify({ operationId: 'receive-integration-revoked', action: 'receive', batch: { itemId: 'integration-item', quantity: 1 } }),
    })).response.status, 401);

    const db = require('../db/pool');
    db.query('UPDATE api_tokens SET revoked_at=$2 WHERE id=$1', [created.body.data.id, '2000-01-01T00:00:00.000Z']);
    const purged = await request(base, '/api/api-tokens/purge', {
      method: 'POST', headers: { cookie }, body: JSON.stringify({ retainDays: 1 }),
    });
    assert.equal(purged.response.status, 200);
    assert.equal(purged.body.data.removed, 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    closeSqlitePool();
    for (const [name, value] of Object.entries(previous)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
    clearServerModules();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
