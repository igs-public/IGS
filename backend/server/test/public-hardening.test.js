'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('metrics fail closed and malformed public input stays safe', async t => {
  const app = await securityServer(t, { IGS_METRICS_ENABLED: 'true', IGS_METRICS_TOKEN: '' });
  assert.equal((await app.request('/metrics')).status, 401);
  assert.equal((await app.request('/metrics', { headers: { authorization: 'Bearer metric-secret' } })).status, 401);
  const malformed = await app.request('/api/auth/login', { method: 'POST', identity: await app.anonymous(), body: { username: { bad: true }, password: 'x' } });
  assert.equal(malformed.status, 400);
  assert.doesNotMatch(JSON.stringify(malformed.body), /trim is not a function|stack|sqlite/i);
});
