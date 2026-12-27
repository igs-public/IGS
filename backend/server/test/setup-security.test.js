'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { securityServer } = require('./helpers/security-server');

test('local startup rotates a private token and retires it after first setup', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-local-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'token.txt');
  fs.writeFileSync(file, 'stale');
  const app = await securityServer(t, {}, { localSetupDir: dir });
  const token = fs.readFileSync(file, 'utf8');
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
  const status = async () => (await app.request('/api/auth/setup-status')).body;
  assert.deepEqual(await status(), { ok: true, setupRequired: true, bootstrapTokenRequired: true, localSetupFile: true });
  const identity = await app.anonymous();
  const setup = bootstrapToken => app.request('/api/auth/setup', { method: 'POST', identity,
    body: { username: 'local-admin', password: 'test-password', bootstrapToken } });
  assert.equal((await setup('stale')).status, 403);
  assert.equal((await setup()).status, 403);
  assert.equal(fs.existsSync(file), true);
  assert.equal((await setup(token)).status, 201);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await status(), { ok: true, setupRequired: false, bootstrapTokenRequired: false });
  const { createLocalSetup } = require('../auth/bootstrap');
  assert.equal(createLocalSetup(app.db, dir), undefined);
  assert.equal(fs.existsSync(file), false);
});

test('first setup requires the configured bootstrap token and creates exactly one admin under contention', async t => {
  const app = await securityServer(t, { IGS_BOOTSTRAP_TOKEN: 'disposable-bootstrap-token' });
  const one = await app.anonymous();
  const two = await app.anonymous();
  assert.equal((await app.request('/api/auth/setup-status')).body.bootstrapTokenRequired, true);
  for (const bootstrapToken of [undefined, 'wrong', {}]) {
    const result = await app.request('/api/auth/setup', { method: 'POST', identity: one,
      body: { username: 'no-access', password: 'test-password', bootstrapToken } });
    assert.equal(result.status, 403);
  }
  const results = await Promise.all([one, two].map((identity, i) => app.request('/api/auth/setup', {
    method: 'POST', identity, body: { username: `admin-${i}`, password: 'test-password', bootstrapToken: 'disposable-bootstrap-token' },
  })));
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  assert.equal(app.db.query('SELECT COUNT(*) AS count FROM users').rows[0].count, 1);
  assert.equal((await app.request('/api/auth/setup-status')).body.setupRequired, false);
});

test('unconfigured bootstrap allows only direct loopback setup, not forwarded or rebound host requests', async t => {
  const app = await securityServer(t);
  const identity = await app.anonymous();
  const body = { username: 'admin', password: 'test-password' };
  for (const headers of [{ 'x-forwarded-for': '127.0.0.1' }, { 'x-forwarded-host': 'localhost' }]) {
    assert.equal((await app.request('/api/auth/setup', { method: 'POST', identity, body, headers })).status, 403);
  }
  const { requiresBootstrapToken } = require('../auth/bootstrap');
  assert.equal(requiresBootstrapToken({ socket: { remoteAddress: '127.0.0.1' }, hostname: 'attacker.example', get: () => '' }), true);
  const result = await app.request('/api/auth/setup', { method: 'POST', identity, body });
  assert.equal(result.status, 201);
});
