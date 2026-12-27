'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { LoginRateLimiter } = require('../auth/login-rate-limit');

test('login rate limiter blocks repeated failures for one IP and account, then expires', () => {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter({ maxAttempts: 2, windowSeconds: 60, now: () => now });

  assert.equal(limiter.isBlocked('203.0.113.10', 'Admin'), null);
  limiter.recordFailure('203.0.113.10', 'Admin');
  assert.equal(limiter.isBlocked('203.0.113.10', 'Admin'), null);
  limiter.recordFailure('203.0.113.10', 'Admin');
  assert.equal(limiter.isBlocked('203.0.113.10', 'admin').retryAfterSeconds, 60);
  assert.equal(limiter.isBlocked('203.0.113.11', 'admin'), null);

  now += 60_000;
  assert.equal(limiter.isBlocked('203.0.113.10', 'admin'), null);
});

test('username churn never evicts an active account block at fixed-clock capacity', () => {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter({ now: () => now });
  for (let i = 0; i < 8; i++) limiter.recordFailure('lan', 'admin');
  for (let i = 0; i < 10_000; i++) limiter.recordFailure('lan', 'alternate-' + i);
  assert.ok(limiter.isBlocked('lan', 'admin'), 'active admin block must survive churn');
  assert.ok(limiter.attempts.size <= 10_000, 'account storage must stay bounded');
  now += 900_000;
  assert.equal(limiter.isBlocked('lan', 'admin'), null);
});

test('admission counts all usernames and successes per IP until normal window expiry', () => {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter({ ipMaxAttempts: 3, now: () => now, windowSeconds: 60 });
  for (const username of ['admin', 'alternate', 'third']) {
    const lease = limiter.acquire('lan', username);
    assert.equal(typeof lease.release, 'function');
    limiter.clear('lan', username); // Success clears only this account's failure state.
    lease.release();
  }
  assert.equal(limiter.acquire('lan', 'fresh').retryAfterSeconds, 60);
  assert.equal(typeof limiter.acquire('other-lan', 'fresh').release, 'function');
  now += 59_001;
  assert.equal(limiter.acquire('lan', 'fresh').retryAfterSeconds, 1);
  now += 999;
  assert.equal(typeof limiter.acquire('lan', 'fresh').release, 'function');
});

test('global admission budget survives IP and username churn and success clears', () => {
  let now = 1000;
  const limiter = new LoginRateLimiter({ globalMaxAttempts: 3, now: () => now, windowSeconds: 60 });
  for (let i = 0; i < 3; i++) {
    const lease = limiter.acquire('ip-' + i, 'user-' + i);
    assert.equal(typeof lease.release, 'function');
    limiter.clear('ip-' + i, 'user-' + i);
    lease.release();
  }
  for (let i = 3; i < 10_100; i++) assert.equal(limiter.acquire('ip-' + i, 'user-' + i).retryAfterSeconds, 60);
  assert.equal(limiter.ipAttempts.size, 3);
  now += 60_000;
  assert.equal(typeof limiter.acquire('fresh', 'fresh').release, 'function');
});

test('in-flight leases bound work per IP and globally even across expiry; release is idempotent', () => {
  let now = 1000;
  const limiter = new LoginRateLimiter({ ipMaxInFlight: 2, globalMaxInFlight: 3, now: () => now, windowSeconds: 60 });
  const a = limiter.acquire('lan', 'a');
  const b = limiter.acquire('lan', 'b');
  assert.equal(limiter.acquire('lan', 'c').retryAfterSeconds, 1);
  const c = limiter.acquire('other', 'c');
  assert.equal(typeof c.release, 'function');
  assert.equal(limiter.acquire('third', 'd').retryAfterSeconds, 1);
  now += 60_000;
  assert.equal(limiter.acquire('third', 'd').retryAfterSeconds, 1, 'expiry must not reset active work');
  a.release(); a.release();
  const d = limiter.acquire('third', 'd');
  assert.equal(typeof d.release, 'function');
  assert.equal(limiter.acquire('fourth', 'e').retryAfterSeconds, 1, 'double release must not mint capacity');
  b.release(); c.release(); d.release();
  assert.equal(limiter.inFlight, 0);
  assert.equal(limiter.ipInFlight.size, 0);
  assert.equal(limiter.globalAttempts.count, 1, 'busy rejections must not consume or extend the window');
});

test('factory validates and bounds every environment throttle setting', () => {
  const { createLoginRateLimiter } = require('../auth/login-rate-limit');
  const settings = [
    ['IGS_LOGIN_MAX_ATTEMPTS', 'maxAttempts', 8, 100],
    ['IGS_LOGIN_WINDOW_SECONDS', 'windowMs', 900_000, 3_600_000],
    ['IGS_LOGIN_IP_MAX_ATTEMPTS', 'ipMaxAttempts', 120, 10_000],
    ['IGS_LOGIN_GLOBAL_MAX_ATTEMPTS', 'globalMaxAttempts', 600, 100_000],
    ['IGS_LOGIN_IP_MAX_IN_FLIGHT', 'ipMaxInFlight', 4, 32],
    ['IGS_LOGIN_GLOBAL_MAX_IN_FLIGHT', 'globalMaxInFlight', 8, 64],
  ];
  const previous = settings.map(([name]) => [name, process.env[name]]);
  try {
    for (const [name, property, fallback, maximum] of settings) {
      for (const invalid of ['', '   ', 'no', 'Infinity', 'NaN']) {
        process.env[name] = invalid;
        assert.equal(createLoginRateLimiter()[property], fallback, name + ': ' + invalid);
      }
      process.env[name] = '9999999';
      assert.equal(createLoginRateLimiter()[property], maximum, name);
      process.env[name] = '2';
      assert.equal(createLoginRateLimiter()[property], property === 'windowMs' ? 60_000 : 2, name);
      process.env[name] = '2.9';
      assert.equal(createLoginRateLimiter()[property], property === 'windowMs' ? 60_000 : 2, name);
      for (const low of ['0', '-12']) {
        process.env[name] = low;
        assert.equal(createLoginRateLimiter()[property], property === 'windowMs' ? 60_000 : 1, name);
      }
    }
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});

test('capacity fails closed without discarding live account or IP windows; expired capacity recovers', () => {
  let now = 1000;
  const limiter = new LoginRateLimiter({ globalMaxAttempts: 100_000, now: () => now, windowSeconds: 60 });
  for (let i = 0; i < 10_000; i++) limiter.recordFailure('seed', 'user-' + i);
  assert.equal(limiter.acquire('fresh', 'fresh').retryAfterSeconds, 60, 'no untracked password work at account capacity');
  const existing = limiter.acquire('seed', 'user-1');
  assert.equal(typeof existing.release, 'function', 'tracked clients remain practical at capacity');
  existing.release();
  now += 60_000;
  for (let i = 0; i < 10_000; i++) {
    const lease = limiter.acquire('ip-' + i, 'user-' + i);
    assert.equal(typeof lease.release, 'function');
    limiter.clear('ip-' + i, 'user-' + i);
    lease.release();
  }
  assert.equal(limiter.ipAttempts.size, 10_000);
  assert.equal(limiter.acquire('overflow', 'fresh').retryAfterSeconds, 60);
  assert.equal(limiter.ipAttempts.size, 10_000);
  now += 60_000;
  assert.equal(typeof limiter.acquire('overflow', 'fresh').release, 'function');
});

test('attacker-controlled names and IPs occupy fixed-size storage keys without truncation collisions', () => {
  const limiter = new LoginRateLimiter();
  const long = 'a'.repeat(100_000);
  const lease = limiter.acquire(long, long);
  limiter.recordFailure(long, long);
  assert.ok([...limiter.attempts.keys(), ...limiter.ipAttempts.keys(), ...limiter.ipInFlight.keys()]
    .every(key => key.length <= 128), 'bounded entry count also needs bounded key bytes');
  assert.notEqual(limiter.key('lan', long + 'x'), limiter.key('lan', long + 'y'));
  assert.equal(limiter.key('lan', ' Admin '), limiter.key('lan', 'admin'));
  lease.release();
});

test('documented throttle environment settings are forwarded by both Docker entry points', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.resolve(__dirname, '../../..');
  const api = fs.readFileSync(path.join(root, 'docker-compose.api.yml'), 'utf8');
  assert.match(api, /extends:\s+file: docker-compose.v2.yml\s+service: api/);
  assert.doesNotMatch(api, /IGS_LOGIN_/);
  const settings = { IGS_LOGIN_IP_MAX_ATTEMPTS: 120, IGS_LOGIN_GLOBAL_MAX_ATTEMPTS: 600,
    IGS_LOGIN_IP_MAX_IN_FLIGHT: 4, IGS_LOGIN_GLOBAL_MAX_IN_FLIGHT: 8 };
  for (const [name, fallback] of Object.entries(settings)) {
    assert.ok(fs.readFileSync(path.join(root, '.env.example'), 'utf8').includes(`${name}=${fallback}`), name);
    assert.ok(fs.readFileSync(path.join(root, 'docker-compose.v2.yml'), 'utf8').includes(`${name}: \u0024{${name}:-${fallback}}`), name);
  }
});

test('login rate limiter clears failures after a successful sign-in', () => {
  const limiter = new LoginRateLimiter({ maxAttempts: 2, windowSeconds: 60 });
  limiter.recordFailure('203.0.113.10', 'admin');
  limiter.recordFailure('203.0.113.10', 'admin');
  assert.ok(limiter.isBlocked('203.0.113.10', 'admin'));
  limiter.clear('203.0.113.10', 'admin');
  assert.equal(limiter.isBlocked('203.0.113.10', 'admin'), null);
});
