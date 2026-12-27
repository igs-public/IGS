'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('recovery API requires full admin and invalidates all sessions after successful restore', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-recovery-api-'));
  const old = Object.fromEntries(['SQLITE_DB_PATH', 'IGS_DATA_DIR', 'SESSION_SECRET', 'DISABLE_AUTH'].map(key => [key, process.env[key]]));
  let server;
  let db;
  try {
    process.env.SQLITE_DB_PATH = path.join(dir, 'test.sqlite');
    process.env.IGS_DATA_DIR = dir;
    process.env.SESSION_SECRET = 'isolated-recovery-test';
    process.env.DISABLE_AUTH = 'false';
    const { startServer } = require('../index');
    server = await startServer({ port: 0, host: '127.0.0.1' });
    db = require('../db/pool');
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (url, cookie, body) => fetch(base + url, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal((await request('/api/backup')).status, 401);
    assert.equal((await request('/api/backup/restore', '', {})).status, 401);
    const setup = await request('/api/auth/setup', '', { username: 'admin', password: 'admin-pass', displayName: 'Admin' });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get('set-cookie').split(';')[0];
    const create = await request('/api/users', cookie, { username: 'recovery-worker', password: 'qa-password',
      role: 'worker', permissions: ['settings.manage', 'users.manage'] });
    assert.equal(create.status, 201);
    const workerLogin = await request('/api/auth/login', '', { username: 'recovery-worker', password: 'qa-password' });
    const workerCookie = workerLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await request('/api/backup', workerCookie)).status, 403);
    assert.equal((await request('/api/backup/restore', workerCookie, {})).status, 403);
    db.query('INSERT INTO items (id,name) VALUES ($1,$2)', ['preserved', 'Preserved Item']);
    const exported = await request('/api/backup', cookie);
    const backup = (await exported.json()).data;
    assert.equal(backup.format, 'igs-recovery');
    assert.ok(backup.tables.users[0].password_hash);
    db.query('UPDATE users SET permissions=$1 WHERE username=$2', ['[]', 'admin']);
    assert.equal((await request('/api/backup', cookie)).status, 403);
    assert.equal((await request('/api/backup/restore', cookie, backup)).status, 403);
    db.query('UPDATE users SET permissions=$1 WHERE username=$2', ['["*"]', 'admin']);
    db.query('UPDATE items SET name=$1 WHERE id=$2', ['Changed Item', 'preserved']);
    const restored = await request('/api/backup/restore', cookie, backup);
    assert.equal(restored.status, 200, JSON.stringify(await restored.clone().json()));
    assert.equal(db.query('SELECT name FROM items').rows[0].name, 'Preserved Item');
    assert.equal(db.query('SELECT COUNT(*) AS count FROM session').rows[0].count, 0);
    assert.equal((await request('/api/items', cookie)).status, 401);
    assert.equal((await request('/api/items', workerCookie)).status, 401);
    assert.equal((await request('/api/auth/login', '', { username: 'admin', password: 'admin-pass' })).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    db?.close();
    for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : process.env[key] = value;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
