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

function cookieFrom(response) {
  return response.headers.get('set-cookie').split(';')[0];
}

async function request(base, route, options = {}) {
  const response = await fetch(base + route, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
  });
  return { response, body: await response.json() };
}

test('production API requires a session CSRF token for setup and authenticated writes', async () => {
  const names = ['SQLITE_DB_PATH', 'SESSION_SECRET', 'DISABLE_AUTH', 'NODE_ENV', 'IGS_CSRF_PROTECTION'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-csrf-'));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, 'igs.sqlite');
    process.env.SESSION_SECRET = 'test-secret';
    process.env.DISABLE_AUTH = 'false';
    process.env.NODE_ENV = 'production';
    process.env.IGS_CSRF_PROTECTION = 'true';
    clearServerModules();

    const { startServer } = require('../index');
    server = await startServer({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.address().port}`;
    const setupPayload = { username: 'admin', password: 'correct-password', displayName: 'Admin' };

    const rejectedSetup = await request(base, '/api/auth/setup', { method: 'POST', body: JSON.stringify(setupPayload) });
    assert.equal(rejectedSetup.response.status, 403);
    assert.equal(rejectedSetup.body.error, 'Invalid CSRF token');
    assert.match(rejectedSetup.response.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/i);

    const tokenResponse = await request(base, '/api/auth/csrf');
    assert.equal(tokenResponse.response.status, 200);
    const token = tokenResponse.body.data.token;
    const anonymousCookie = cookieFrom(tokenResponse.response);

    const setup = await request(base, '/api/auth/setup', {
      method: 'POST',
      headers: { cookie: anonymousCookie, 'x-csrf-token': token },
      body: JSON.stringify(setupPayload),
    });
    assert.equal(setup.response.status, 201);
    const adminCookie = cookieFrom(setup.response);

    const rejectedWrite = await request(base, '/api/items', {
      method: 'POST', headers: { cookie: adminCookie }, body: JSON.stringify({ id: 'csrf-item', name: 'CSRF Item', sku: 'CSRF-ITEM' }),
    });
    assert.equal(rejectedWrite.response.status, 403);

    const acceptedWrite = await request(base, '/api/items', {
      method: 'POST', headers: { cookie: adminCookie, 'x-csrf-token': token }, body: JSON.stringify({ id: 'csrf-item', name: 'CSRF Item', sku: 'CSRF-ITEM' }),
    });
    assert.equal(acceptedWrite.response.status, 201);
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
