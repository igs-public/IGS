'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('invalid bearer cannot fall back to cookies and credential changes revoke sessions and tokens', async t => {
  const { request, setup, login, db } = await securityServer(t);
  const admin = await setup();
  const created = await request('/api/users', { method: 'POST', identity: admin, body: {
    username: 'worker', password: 'worker-password', permissions: ['inventory.read', 'stock.receive'],
  } });
  const worker = await login('worker', 'worker-password');
  const token = await request('/api/api-tokens', { method: 'POST', identity: admin,
    body: { name: 'worker token', permissions: ['inventory.read'] } });
  assert.equal(token.status, 201);
  db.query('UPDATE api_tokens SET user_id=$2 WHERE id=$1', [token.body.data.id, created.body.data.id]);
  const bearer = { authorization: `Bearer ${token.body.data.token}` };
  assert.equal((await request('/api/items', { headers: bearer })).status, 200);
  assert.equal((await request('/api/items', { identity: worker, headers: { authorization: 'Bearer bad-token' } })).status, 401);
  assert.equal((await request('/api/items', { method: 'POST', identity: worker, headers: { authorization: 'Bearer bad-token' }, body: { id: 'x', name: 'No' } })).status, 401);
  assert.equal((await request('/api/users/' + created.body.data.id + '/password', { method: 'PUT', identity: admin,
    body: { password: 'worker-new-password' } })).status, 200);
  assert.equal((await request('/api/items', { identity: worker })).status, 401);
  assert.equal((await request('/api/items', { headers: bearer })).status, 401);
  const relogged = await login('worker', 'worker-new-password');
  const newToken = await request('/api/api-tokens', { method: 'POST', identity: admin,
    body: { name: 'revoked by role change', permissions: ['inventory.read'] } });
  assert.equal(newToken.status, 201);
  db.query('UPDATE api_tokens SET user_id=$2 WHERE id=$1', [newToken.body.data.id, created.body.data.id]);
  assert.equal((await request('/api/users/' + created.body.data.id, { method: 'PUT', identity: admin,
    body: { role: 'viewer', permissions: [] } })).status, 200);
  assert.equal((await request('/api/items', { identity: relogged })).status, 401);
  assert.equal((await request('/api/items', { headers: { authorization: `Bearer ${newToken.body.data.token}` } })).status, 401);
});
