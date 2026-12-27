'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('existing sessions enforce current permissions and reject inactive or deleted accounts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-live-auth-'));
  const old = Object.fromEntries(['SQLITE_DB_PATH', 'IGS_DATA_DIR', 'SESSION_SECRET', 'DISABLE_AUTH'].map(key => [key, process.env[key]]));
  let server;
  let db;
  try {
    process.env.SQLITE_DB_PATH = path.join(dir, 'test.sqlite');
    process.env.IGS_DATA_DIR = dir;
    process.env.SESSION_SECRET = 'isolated-live-auth-test';
    process.env.DISABLE_AUTH = 'false';
    server = await require('../index').startServer({ port: 0, host: '127.0.0.1' });
    db = require('../db/pool');
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (route, cookie, body, method = body ? 'POST' : 'GET') => fetch(base + route, {
      method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'manual',
    });
    const login = async (username, password) => {
      const r = await request('/api/auth/login', '', { username, password });
      assert.equal(r.status, 200);
      return r.headers.get('set-cookie').split(';')[0];
    };
    const setup = await request('/api/auth/setup', '', { username: 'admin', password: 'admin-pass', displayName: 'Admin' });
    assert.equal(setup.status, 201);
    const adminCookie = setup.headers.get('set-cookie').split(';')[0];
    const created = await request('/api/users', adminCookie, {
      username: 'live-worker', password: 'qa-password', role: 'worker', permissions: ['inventory.read', 'stock.receive'],
    });
    const user = (await created.json()).data;
    db.query('INSERT INTO items (id,name,sku) VALUES ($1,$2,$3)', ['live-item', 'Live Item', 'LIVE-ITEM']);
    const workerCookie = await login('live-worker', 'qa-password');
    const receive = id => ({ operationId: id, action: 'receive', batch: { itemId: 'live-item', quantity: 2 } });
    assert.equal((await request('/api/inventory-operations', workerCookie, receive('live-before'))).status, 200);
    assert.equal((await request('/api/users/' + user.id, adminCookie, {
      displayName: 'Updated Worker', role: 'viewer', permissions: ['inventory.read'], active: true,
    }, 'PUT')).status, 200);
    assert.equal((await request('/api/inventory-operations', workerCookie, receive('live-revoked'))).status, 401);
    assert.equal((await request('/api/items', workerCookie)).status, 401);
    const updatedWorkerCookie = await login('live-worker', 'qa-password');
    assert.equal((await request('/api/items', updatedWorkerCookie)).status, 200);
    const me = await (await request('/api/auth/me', updatedWorkerCookie)).json();
    assert.equal(me.user.role, 'viewer');
    assert.equal(me.user.displayName, 'Updated Worker');
    assert.deepEqual(me.user.permissions, ['inventory.read']);
    db.query('UPDATE users SET permissions=$1 WHERE id=$2', ['[]', user.id]);
    assert.equal((await request('/api/items', updatedWorkerCookie)).status, 403);
    db.query('UPDATE users SET active=0 WHERE id=$1', [user.id]);
    assert.equal((await request('/api/items', updatedWorkerCookie)).status, 401);
    assert.equal((await (await request('/api/auth/me', workerCookie)).json()).authenticated, false);
    const page = await request('/app.html', workerCookie);
    assert.equal(page.status, 404);
    db.query('UPDATE users SET active=1,permissions=$1 WHERE id=$2', ['["inventory.read"]', user.id]);
    assert.equal((await request('/api/items', workerCookie)).status, 401);
    let newCookie = await login('live-worker', 'qa-password');
    assert.equal((await request('/api/items', newCookie)).status, 200);
    db.query("INSERT INTO settings (key,value) VALUES ($1,$2) ON CONFLICT(key) DO UPDATE SET value=$2", ['idleTimeoutMinutes', '1']);
    const parseSession = value => typeof value === 'string' ? JSON.parse(value) : value;
    const sessionRow = db.query('SELECT sid,sess FROM session').rows.find(row => parseSession(row.sess).userId === user.id);
    const staleSession = parseSession(sessionRow.sess);
    staleSession.lastActivityAt = Date.now() - 61000;
    db.query('UPDATE session SET sess=$1 WHERE sid=$2', [JSON.stringify(staleSession), sessionRow.sid]);
    assert.equal((await request('/api/items', newCookie)).status, 401);
    newCookie = await login('live-worker', 'qa-password');
    const activity = await request('/api/auth/activity', newCookie, {});
    assert.equal(activity.status, 200);
    assert.equal((await activity.json()).idleTimeoutMinutes, 1);
    assert.equal((await request('/api/items', newCookie)).status, 200);
    assert.equal((await request('/api/users/' + user.id, adminCookie, undefined, 'DELETE')).status, 200);
    assert.equal((await request('/api/items', newCookie)).status, 401);
    assert.equal(db.query("SELECT COUNT(*) AS n FROM inventory_operations WHERE id='live-revoked'").rows[0].n, 0);
    assert.equal(db.query('SELECT SUM(quantity) AS n FROM inventory_lots').rows[0].n, 2);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    db?.close();
    for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
