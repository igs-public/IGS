'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function clearServerModules() {
  for (const relative of ['../db/sqlite/pool', '../db/pool', '../db/initialize', '../auth/runtime', '../middleware/session', '../routes/auth', '../routes/sites', '../index']) {
    try { delete require.cache[require.resolve(relative)]; } catch {}
  }
}

function closeSqlitePool() {
  try {
    const pool = require.cache[require.resolve('../db/pool')]?.exports;
    if (pool && typeof pool.close === 'function') pool.close();
  } catch {}
}

async function request(base, route, cookie, method = 'GET', body) {
  const response = await fetch(base + route, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { response, body: await response.json() };
}

test('API session site context scopes inventory reads and writes', async () => {
  const names = ['SQLITE_DB_PATH', 'SESSION_SECRET', 'DISABLE_AUTH', 'IGS_CSRF_PROTECTION'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-site-context-'));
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
    const setup = await request(base, '/api/auth/setup', '', 'POST', { username: 'admin', password: 'correct-password', displayName: 'Admin' });
    assert.equal(setup.response.status, 201);
    const cookie = setup.response.headers.get('set-cookie').split(';')[0];

    assert.equal((await request(base, '/api/items', cookie, 'POST', { id: 'item-main', name: 'Main Item', sku: 'MAIN-ITEM' })).response.status, 201);
    const firstBatch = await request(base, '/api/inventory-lots', cookie, 'POST', { id: 'site-context-main', item_id: 'item-main', quantity: 1 });
    assert.equal(firstBatch.response.status, 201);
    assert.equal(firstBatch.body.data.site_id, 'local-main-site');

    const createdSite = await request(base, '/api/sites', cookie, 'POST', { name: 'Warehouse Two', code: 'WH2' });
    assert.equal(createdSite.response.status, 201);
    const secondSiteId = createdSite.body.data.id;

    const selected = await request(base, '/api/site-context', cookie, 'PUT', { siteId: secondSiteId });
    assert.equal(selected.response.status, 200);
    assert.equal(selected.body.data.id, secondSiteId);

    assert.equal((await request(base, '/api/items', cookie, 'POST', { id: 'item-second', name: 'Second Item', sku: 'SECOND-ITEM' })).response.status, 201);
    const secondBatch = await request(base, '/api/inventory-lots', cookie, 'POST', { id: 'site-context-second', item_id: 'item-second', quantity: 2 });
    assert.equal(secondBatch.response.status, 201);
    assert.equal(secondBatch.body.data.site_id, secondSiteId);

    const scopedRows = await request(base, '/api/inventory-lots', cookie);
    assert.equal(scopedRows.response.status, 200);
    assert.deepEqual(scopedRows.body.data.map(row => row.id), ['site-context-second']);
    assert.equal((await request(base, '/api/inventory-lots?site_id=local-main-site', cookie)).response.status, 403);
    assert.equal((await request(base, '/api/inventory-lots/site-context-main', cookie)).response.status, 404);
    assert.equal((await request(base, '/api/inventory-lots/site-context-second', cookie, 'PUT', { notes: 'Wrong site', site_id: 'local-main-site' })).response.status, 403);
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
