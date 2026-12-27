'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('system status reports security posture without exposing secret values', async t => {
  const app = await securityServer(t, { SESSION_SECRET: 's'.repeat(64) });
  const admin = await app.setup();
  const response = await app.request('/api/system/status', { identity: admin });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.security.sessionSecret.configured, true);
  assert.equal(response.body.data.security.bootstrapToken.configured, false);
  assert.equal(response.body.data.security.secureCookies, false);
  assert.equal(response.body.data.security.trustProxy, false);
  assert.equal(response.body.data.accounts.full_admins, 1);
  assert.doesNotMatch(JSON.stringify(response.body), /ssss/);
});

test('administrator verifies SQLite and downloaded scheduled archives without replacing inventory', async t => {
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'igs-maintenance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const password = 'disposable-test-password';
  const app = await securityServer(t, { IGS_AUTO_BACKUP_DIR: dir, IGS_BACKUP_PASSWORD: password });
  const identity = await app.setup();
  const post = url => app.request(url, { method: 'POST', identity });
  assert.equal((await post('/api/backup/check')).status, 200);
  const status = await app.request('/api/system/status', { identity });
  assert.ok(status.body.data.database.storage.free > 0);
  const name = require('../services/auto-backup').backup({ filename: app.db.filename, dataDir: app.dir, directory: dir, password, keep: 2 });
  const base = '/api/backup/scheduled';
  assert.deepEqual((await app.request(base, { identity })).body.data, [name]);
  assert.equal((await app.request(base + '/other.txt', { identity })).status, 404);
  assert.equal((await app.request(base + '/' + name)).status, 401);
  const file = await fetch(app.base + base + '/' + name, { headers: { cookie: identity.cookie } });
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), fs.readFileSync(dir + '/' + name));
  assert.equal((await post(base + '/' + name + '/verify')).status, 200);
  fs.writeFileSync(dir + '/' + name, 'damaged');
  assert.equal((await post(base + '/' + name + '/verify')).status, 422);
  assert.equal((await app.request('/api/auth/me', { identity })).body.authenticated, true);
});

test('inventory stream requires inventory access and sends only an invalidation', async t => {
  const app = await securityServer(t);
  const identity = await app.setup();
  const url = '/api/inventory-events';
  assert.equal((await app.request(url)).status, 401);
  const stream = await fetch(app.base + url, { headers: { cookie: identity.cookie }, signal: AbortSignal.timeout(5000) });
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  try {
    await reader.read();
    const result = await app.request('/api/items', { method: 'POST', identity, body: { id: 'stream-item', name: 'Stream item', sku: 'STREAM-1' } });
    assert.ok(result.status === 201 || result.status === 200, JSON.stringify(result.body));
    assert.equal(Buffer.from((await reader.read()).value).toString(), 'data: refresh\n\n');
  } finally { await reader.cancel(); }
  app.db.query("UPDATE users SET permissions='[]'");
  assert.equal((await app.request(url, { identity })).status, 403);
});
