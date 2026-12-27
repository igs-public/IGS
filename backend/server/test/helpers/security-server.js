'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function securityServer(t, overrides = {}, { localSetupDir } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-security-test-'));
  const env = { NODE_ENV: 'production', DISABLE_AUTH: 'false', IGS_CSRF_PROTECTION: 'true',
    SESSION_SECRET: 'disposable-security-secret', SESSION_COOKIE_SECURE: 'false',
    SQLITE_DB_PATH: path.join(dir, 'test.sqlite'), IGS_DATA_DIR: dir,
    IGS_BOOTSTRAP_TOKEN: '', TRUST_PROXY: 'false', ...overrides };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const root = path.resolve(__dirname, '../..') + path.sep;
  function clearModules() {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(root) && !key.includes(`${path.sep}node_modules${path.sep}`) && !key.includes(`${path.sep}test${path.sep}`)) delete require.cache[key];
    }
  }
  clearModules();
  const diagnosticEvents = ['uncaughtException', 'unhandledRejection'];
  const previousListeners = new Map(diagnosticEvents.map(event => [event, new Set(process.listeners(event))]));
  const { startServer, closeServer } = require('../../index');
  const fixtureListeners = diagnosticEvents.flatMap(event => process.listeners(event)
    .filter(listener => !previousListeners.get(event).has(listener))
    .map(listener => ({ event, listener })));
  const db = require('../../db/pool');
  let server;
  t.after(async () => {
    if (server) await closeServer(server, db);
    else db.close();
    for (const { event, listener } of fixtureListeners) process.removeListener(event, listener);
    clearModules();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  server = await startServer({ port: 0, host: '127.0.0.1', localSetupDir });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(route, { method = 'GET', identity, body, headers = {} } = {}) {
    const response = await fetch(base + route, { method, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...(identity ? { cookie: identity.cookie, 'x-csrf-token': identity.csrf } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = { text }; }
    return { status: response.status, body: data, headers: response.headers, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  async function anonymous() {
    const response = await request('/api/auth/csrf');
    assert.equal(response.status, 200);
    return { cookie: response.cookie, csrf: response.body.data.token };
  }
  async function authenticate(route, body) {
    const identity = await anonymous();
    const response = await request(route, { method: 'POST', identity, body });
    assert.ok([200, 201].includes(response.status), JSON.stringify(response.body));
    return { ...identity, cookie: response.cookie, userId: response.body.user.id };
  }
  return { db, base, dir, request, anonymous,
    setup: () => authenticate('/api/auth/setup', { username: 'admin', password: 'security-admin-password', bootstrapToken: env.IGS_BOOTSTRAP_TOKEN }),
    login: (username, password) => authenticate('/api/auth/login', { username, password }) };
}

module.exports = { securityServer };
