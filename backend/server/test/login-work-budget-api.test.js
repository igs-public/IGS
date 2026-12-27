'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

function observeComparisons(t) {
  const bcrypt = require('bcryptjs');
  const original = bcrypt.compare;
  let calls = 0;
  let hold = null;
  let entered = [];
  bcrypt.compare = async function(...args) {
    calls++;
    for (const resolve of entered.splice(0)) resolve();
    const result = await original.apply(this, args);
    if (hold && args[0] === hold.password) {
      const current = hold;
      current.enter();
      await current.gate;
      if (current.error) throw new Error('disposable comparison error');
    }
    return result;
  };
  t.after(() => { hold?.release(); bcrypt.compare = original; });
  return {
    get calls() { return calls; },
    next() { return new Promise(resolve => entered.push(resolve)); },
    pause(password, error = false) {
      let enter, release;
      const reached = new Promise(resolve => { enter = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      hold = { password, error, enter, gate, release };
      return { reached, release: () => { release(); hold = null; } };
    },
  };
}

async function fixture(t, env = {}) {
  const f = await securityServer(t, {
    IGS_LOGIN_MAX_ATTEMPTS: '8', IGS_LOGIN_WINDOW_SECONDS: '60',
    IGS_LOGIN_IP_MAX_ATTEMPTS: '120', IGS_LOGIN_GLOBAL_MAX_ATTEMPTS: '600',
    IGS_LOGIN_IP_MAX_IN_FLIGHT: '1', IGS_LOGIN_GLOBAL_MAX_IN_FLIGHT: '2',
    TRUST_PROXY: 'true', ...env,
  });
  const admin = await f.setup();
  const observer = observeComparisons(t);
  async function login(username, password, ip = '203.0.113.1', extra = {}) {
    // New anonymous CSRF sessions cannot reset an IP or server-wide budget.
    const identity = await f.anonymous();
    return f.request('/api/auth/login', { method: 'POST', identity,
      body: { username, password }, headers: { 'x-forwarded-for': ip }, ...extra });
  }
  return { ...f, admin, observer, login };
}

test('simultaneous HTTP bcrypt work is capped globally across independent IPs', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const gate = f.observer.pause('security-admin-password');
  const first = f.login('admin', 'security-admin-password', '203.0.113.1');
  await gate.reached;
  const entered = f.observer.next();
  const second = f.login('admin', 'security-admin-password', '203.0.113.2');
  await entered;
  try {
    limited(await f.login('unknown', 'probe', '203.0.113.3'));
    assert.equal(f.observer.calls, 2, 'global busy rejection must not enter dummy bcrypt');
  } finally { gate.release(); }
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  assert.equal((await f.login('admin', 'security-admin-password', '203.0.113.3')).status, 200);
});

test('HTTP IP/global attempts survive alternate names, successes and new CSRF sessions', async t => {
  const f = await fixture(t, { IGS_LOGIN_IP_MAX_ATTEMPTS: '3', IGS_LOGIN_GLOBAL_MAX_ATTEMPTS: '5' });
  assert.equal((await f.login('admin', 'wrong')).status, 401);
  assert.equal((await f.login('admin', 'security-admin-password')).status, 200);
  assert.equal((await f.login('unknown', 'wrong')).status, 401);
  const before = f.observer.calls;
  const blocked = await f.login('fresh', 'wrong');
  assert.equal(blocked.status, 429);
  const retry = Number(blocked.headers.get('retry-after'));
  assert.ok(Number.isInteger(retry) && retry > 0 && retry <= 60);
  assert.equal(f.observer.calls, before, 'IP blocked unknown user must not run dummy bcrypt');
  assert.equal((await f.login('admin', 'security-admin-password', '203.0.113.2')).status, 200);
  assert.equal((await f.login('admin', 'security-admin-password', '203.0.113.2')).status, 200);
  const globalBefore = f.observer.calls;
  const globalBlocked = await f.login('different', 'wrong', '203.0.113.3');
  assert.equal(globalBlocked.status, 429);
  assert.ok(Number(globalBlocked.headers.get('retry-after')) > 0);
  assert.equal(f.observer.calls, globalBefore, 'global rejection before bcrypt');
  const noCsrf = await f.request('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'security-admin-password' } });
  assert.equal(noCsrf.status, 403);
  assert.equal(f.observer.calls, globalBefore);
  assert.equal((await f.login('admin', 'security-admin-password', '203.0.113.4')).status, 429,
    'valid CSRF and new session do not bypass a full global budget');
});

test('account blocks reject before bcrypt and valid bearer CSRF exemptions cannot bypass budgets', async t => {
  const f = await fixture(t, { IGS_LOGIN_MAX_ATTEMPTS: '2', IGS_LOGIN_GLOBAL_MAX_ATTEMPTS: '3' });
  const token = await f.request('/api/api-tokens', { method: 'POST', identity: f.admin,
    body: { name: 'login-budget-fixture', permissions: ['inventory.read'] } });
  assert.equal(token.status, 201);
  assert.equal((await f.login('admin', 'wrong')).status, 401);
  assert.equal((await f.login(' ADMIN ', 'wrong')).status, 401);
  const before = f.observer.calls;
  assert.equal((await f.login('admin', 'security-admin-password')).status, 429);
  assert.equal(f.observer.calls, before);
  assert.equal((await f.login('unknown', 'wrong')).status, 401);
  const bearer = await f.request('/api/auth/login', { method: 'POST',
    headers: { authorization: 'Bearer ' + token.body.data.token, 'x-forwarded-for': '203.0.113.20' },
    body: { username: 'admin', password: 'security-admin-password' } });
  assert.equal(bearer.status, 429);
  assert.equal(f.observer.calls, before + 1);
});

test('HTTP leases release on missing/inactive users, lookup/update and session errors', async t => {
  const f = await fixture(t);
  assert.equal((await f.login('missing', 'wrong')).status, 401);
  f.db.query("UPDATE users SET active=0 WHERE username='admin'");
  assert.equal((await f.login('admin', 'security-admin-password')).status, 403);
  f.db.query("UPDATE users SET active=1 WHERE username='admin'");
  assert.equal((await f.login('admin', 'security-admin-password')).status, 200);
  const query = f.db.query;
  for (const pattern of [/WHERE username = \$1 AND deleted_at/, /UPDATE users SET last_login_at/]) {
    f.db.query = function(sql, ...args) {
      if (pattern.test(sql)) throw new Error('disposable database error');
      return query.call(this, sql, ...args);
    };
    try { assert.equal((await f.login('admin', 'security-admin-password')).status, 500); }
    finally { f.db.query = query; }
    assert.equal((await f.login('admin', 'security-admin-password')).status, 200);
  }
  const Session = require('express-session').Session;
  for (const method of ['regenerate', 'save']) {
    const original = Session.prototype[method];
    Session.prototype[method] = function(callback) {
      if (method === 'regenerate' || this.userId) return callback(new Error('disposable session error'));
      return original.call(this, callback);
    };
    try { assert.equal((await f.login('admin', 'security-admin-password')).status, 500); }
    finally { Session.prototype[method] = original; }
    assert.equal((await f.login('admin', 'security-admin-password')).status, 200);
  }
});

function limited(response, retry = 1) {
  assert.equal(response.status, 429, JSON.stringify(response.body));
  assert.equal(response.headers.get('retry-after'), String(retry));
  assert.equal(response.body.error, 'Too many sign-in attempts. Try again later.');
}

test('HTTP work leases reject before bcrypt and release after success, failure and errors', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  for (const [password, error, status] of [
    ['security-admin-password', false, 200], ['incorrect-password', false, 401],
    ['comparison-error-password', true, 500],
  ]) {
    const gate = f.observer.pause(password, error);
    const pending = f.login('admin', password);
    await gate.reached;
    const before = f.observer.calls;
    try {
      limited(await f.login('fresh-account', 'probe-password'));
      assert.equal(f.observer.calls, before, 'IP busy rejection must happen before real/dummy bcrypt');
    } finally { gate.release(); }
    assert.equal((await pending).status, status);
    assert.equal((await f.login('admin', 'security-admin-password')).status, 200, 'lease must be released');
  }
});
