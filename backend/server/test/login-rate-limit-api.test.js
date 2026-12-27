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

async function request(base, route, body) {
  const response = await fetch(base + route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

test('API blocks repeated failed sign-ins and clears failures after a valid sign-in', async () => {
  const previous = Object.fromEntries(['SQLITE_DB_PATH', 'SESSION_SECRET', 'DISABLE_AUTH', 'IGS_LOGIN_MAX_ATTEMPTS', 'IGS_LOGIN_WINDOW_SECONDS']
    .map(name => [name, process.env[name]]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-login-rate-limit-'));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, 'igs.sqlite');
    process.env.SESSION_SECRET = 'test-secret';
    process.env.DISABLE_AUTH = 'false';
    process.env.IGS_LOGIN_MAX_ATTEMPTS = '2';
    process.env.IGS_LOGIN_WINDOW_SECONDS = '60';
    clearServerModules();

    const { startServer } = require('../index');
    server = await startServer({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await request(base, '/api/auth/setup', { username: 'admin', password: 'correct-password', displayName: 'Admin' })).response.status, 201);

    assert.equal((await request(base, '/api/auth/login', { username: 'admin', password: 'wrong-password' })).response.status, 401);
    assert.equal((await request(base, '/api/auth/login', { username: 'admin', password: 'correct-password' })).response.status, 200);
    assert.equal((await request(base, '/api/auth/login', { username: 'admin', password: 'wrong-password' })).response.status, 401);
    assert.equal((await request(base, '/api/auth/login', { username: 'admin', password: 'wrong-password' })).response.status, 401);

    const blocked = await request(base, '/api/auth/login', { username: 'admin', password: 'correct-password' });
    assert.equal(blocked.response.status, 429);
    assert.match(blocked.response.headers.get('retry-after') || '', /^\d+$/);
    assert.match(blocked.body.error, /Too many sign-in attempts/);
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
