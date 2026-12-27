'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

async function fixture(t) {
  const server = await securityServer(t);
  const admin = await server.setup();
  async function create(username, permissions, extra = {}, identity = admin) {
    return server.request('/api/users', { method: 'POST', identity, body: {
      username, password: 'original-password', permissions, ...extra,
    } });
  }
  const created = await create('delegate', ['users.manage', 'inventory.read']);
  assert.equal(created.status, 201);
  const delegate = await server.login('delegate', 'original-password');
  const snapshot = (requestingUserId = delegate.userId) => ({
    users: server.db.query('SELECT * FROM users ORDER BY id').rows,
    tokens: server.db.query('SELECT * FROM api_tokens ORDER BY id').rows,
    // The requesting session is refreshed normally; target sessions must remain untouched.
    sessions: server.db.query("SELECT * FROM session WHERE json_extract(sess, '$.userId') <> $1 ORDER BY sid", [requestingUserId]).rows,
    resets: server.db.query("SELECT * FROM activity_log WHERE action='user.password_reset' ORDER BY id").rows,
  });
  async function denied(route, options) {
    const before = snapshot();
    const response = await server.request(route, { identity: delegate, ...options });
    assert.equal(response.status, 403, JSON.stringify(response.body));
    assert.deepEqual(snapshot(), before, 'denial must not mutate accounts, credentials, target sessions or reset audit');
  }
  return { ...server, admin, delegate, create, snapshot, denied };
}

// Pause only the selected real bcrypt result, never replace hashing or DB results.
function holdPasswordHash(t, password) {
  const bcrypt = require('bcryptjs');
  const hash = bcrypt.hash;
  let entered, release;
  const reached = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  bcrypt.hash = async function(value, ...args) {
    const result = await hash.call(this, value, ...args);
    if (value === password) { entered(); await gate; }
    return result;
  };
  t.after(() => { release(); bcrypt.hash = hash; });
  return { reached, release };
}

async function actorRace(t, operation, change) {
  const f = await fixture(t);
  const wildcard = change.endsWith('wildcard-demotion');
  const actor = wildcard
    ? await f.login((await f.create('wildcard-actor', ['*'])).body.data.username, 'original-password')
    : f.delegate;
  const target = (await f.create('pending-target', ['inventory.read'])).body.data;
  await f.login(target.username, 'original-password');
  let headers = {}, tokenId;
  if (change.startsWith('token-')) {
    const token = await f.request('/api/api-tokens', { method: 'POST', identity: f.admin,
      body: { name: 'persisted-token-fixture', permissions: ['inventory.read'] } });
    assert.equal(token.status, 201);
    tokenId = token.body.data.id;
    // Issuance cannot grant users.manage. Seed a legacy/manual stored token to exercise
    // the actual bearer authenticator, which intersects persisted grants with its owner.
    f.db.query('UPDATE api_tokens SET user_id=$1, permissions=$2 WHERE id=$3',
      [actor.userId, JSON.stringify(['users.manage', 'inventory.read']), tokenId]);
    headers = { authorization: 'Bearer ' + token.body.data.token };
  }
  const password = 'coordinated-pending-password';
  const gate = holdPasswordHash(t, password);
  const pending = f.request(operation === 'create' ? '/api/users' : '/api/users/' + target.id + '/password', {
    method: operation === 'create' ? 'POST' : 'PUT', identity: actor, headers,
    body: operation === 'create'
      ? { username: 'pending-created', password, permissions: wildcard ? ['*'] : ['inventory.read'] }
      : { password },
  });
  await gate.reached;
  if (change === 'persisted-demotion' || change === 'persisted-ceiling-demotion' || change === 'persisted-wildcard-demotion' || change === 'token-owner-demotion') {
    // Preserve the credential to prove current authority is checked independently
    // of route-level revocation (e.g. a maintenance/recovery DB change).
    f.db.query('UPDATE users SET permissions=$1 WHERE id=$2',
      [JSON.stringify(change === 'persisted-demotion' ? [] : ['users.manage']), actor.userId]);
  } else if (change === 'token-grant-demotion') {
    f.db.query('UPDATE api_tokens SET permissions=$1 WHERE id=$2', [JSON.stringify(['inventory.read']), tokenId]);
  } else if (change === 'persisted-deactivation') {
    f.db.query('UPDATE users SET active=0 WHERE id=$1', [actor.userId]);
  } else if (change === 'persisted-password-change') {
    const hash = await require('bcryptjs').hash('direct-new-password', 12);
    f.db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [hash, actor.userId]);
  } else if (change === 'session-expiry' || change === 'session-idle') {
    const row = f.db.query("SELECT sid, sess FROM session WHERE json_extract(sess, '$.userId')=$1", [actor.userId]).rows[0];
    if (change === 'session-expiry') f.db.query("UPDATE session SET expire='2000-01-01T00:00:00.000Z' WHERE sid=$1", [row.sid]);
    else f.db.query('UPDATE session SET sess=$1 WHERE sid=$2',
      [JSON.stringify({ ...row.sess, lastActivityAt: 1 }), row.sid]);
  } else if (change === 'deletion') {
    assert.equal((await f.request('/api/users/' + actor.userId, { method: 'DELETE', identity: f.admin })).status, 200);
  } else if (change === 'password-reset' || change === 'token-password-reset') {
    assert.equal((await f.request('/api/users/' + actor.userId + '/password', { method: 'PUT', identity: f.admin,
      body: { password: 'actor-replacement-password' } })).status, 200);
  } else if (change === 'logout') {
    assert.equal((await f.request('/api/auth/logout', { method: 'POST', identity: actor })).status, 200);
  } else if (change === 'token-revocation') {
    assert.equal((await f.request('/api/api-tokens/' + tokenId, { method: 'DELETE', identity: f.admin })).status, 200);
  } else if (change === 'token-expiry') {
    f.db.query("UPDATE api_tokens SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=$1", [tokenId]);
  } else {
    const permissions = change === 'demotion' ? [] : ['users.manage'];
    assert.equal((await f.request('/api/users/' + actor.userId, { method: 'PUT', identity: f.admin,
      body: { permissions, active: change !== 'deactivation' } })).status, 200);
  }
  const before = f.snapshot(actor.userId);
  gate.release();
  const result = await pending;
  const authorityOnly = ['persisted-demotion', 'persisted-ceiling-demotion', 'persisted-wildcard-demotion',
    'token-owner-demotion', 'token-grant-demotion'].includes(change);
  assert.equal(result.status, authorityOnly ? 403 : 401, `${operation}/${change}: ${JSON.stringify(result.body)}`);
  assert.deepEqual(f.snapshot(actor.userId), before, 'revoked pending operation must not change users, credentials, target sessions or audit');
  if (!change.startsWith('token-') && !authorityOnly) {
    assert.equal((await f.request('/api/auth/me', { identity: actor })).body.authenticated, false,
      'pending response must not resurrect the revoked session');
  }
  await f.login(target.username, 'original-password');
}

const actorChanges = ['deactivation', 'demotion', 'ceiling-demotion', 'wildcard-demotion',
  'password-reset', 'logout', 'token-revocation', 'token-expiry', 'token-password-reset',
  'deletion', 'persisted-demotion', 'persisted-ceiling-demotion', 'persisted-wildcard-demotion',
  'persisted-deactivation', 'persisted-password-change', 'session-expiry', 'session-idle',
  'token-owner-demotion', 'token-grant-demotion'];
test('pending create rejects revoked or demoted actors', { timeout: 180000 }, async t => {
  for (const change of actorChanges) await t.test(change, t => actorRace(t, 'create', change));
});

test('pending password reset rejects revoked or demoted actors', { timeout: 180000 }, async t => {
  for (const change of actorChanges) await t.test(change, t => actorRace(t, 'reset', change));
});

test('password reset rechecks target authority after asynchronous password hashing', async t => {
  const { create, delegate, request, admin, login, db } = await fixture(t);
  const target = (await create('promoted-during-reset', ['inventory.read'])).body.data;
  const originalHash = db.query('SELECT password_hash FROM users WHERE id=$1', [target.id]).rows[0].password_hash;
  const gate = holdPasswordHash(t, 'must-not-replace');
  const resetting = request('/api/users/' + target.id + '/password', { method: 'PUT', identity: delegate,
    body: { password: 'must-not-replace' } });
  await gate.reached;
  assert.equal((await request('/api/users/' + target.id, { method: 'PUT', identity: admin,
    body: { permissions: ['*'] } })).status, 200);
  gate.release();
  assert.equal((await resetting).status, 403);
  assert.equal(db.query('SELECT password_hash FROM users WHERE id=$1', [target.id]).rows[0].password_hash, originalHash);
  await login(target.username, 'original-password');
});

test('delegation respects persisted flags, exact permission names and cross-route boundaries', async t => {
  const { denied, create, delegate, request, db, login, admin, snapshot } = await fixture(t);
  const target = (await create('inactive-stronger', ['reports.view'])).body.data;
  db.query('UPDATE users SET active=0 WHERE id=$1', [target.id]);
  await denied('/api/users/' + target.id, { method: 'PUT', body: { permissions: [], active: true } });
  await denied('/api/users/' + target.id + '/password', { method: 'PUT', body: { password: 'no-takeover' } });
  // Alias mapping exists only for bearer inventory receive, not session user permissions.
  const aliasActor = (await create('alias-actor', ['users.manage', 'inventory.receive'])).body.data;
  const aliasIdentity = await login(aliasActor.username, 'original-password');
  assert.equal((await create('alias-escalation', ['stock.receive'], {}, aliasIdentity)).status, 403);
  const labelOnly = (await create('label-only', [], { role: 'admin' })).body.data;
  const labelIdentity = await login(labelOnly.username, 'original-password');
  assert.equal((await request('/api/users', { identity: labelIdentity })).status, 403);
  for (const [route, method, body] of [['/api/api-tokens', 'POST', { name: 'escape', permissions: ['inventory.read'] }],
    ['/api/backup', 'GET'], ['/api/backup/restore', 'POST', {}],
    ['/api/users?site_id=other-site', 'POST', { username: 'escape', password: 'escape', permissions: ['*'] }]]) {
    await denied(route, { method, body });
  }
  const before = snapshot();
  const pushed = await request('/api/sync/push', { method: 'POST', identity: delegate, body: { clientId: 'delegation-test', ops: [
    { table: 'users', operation: 'upsert', recordId: delegate.userId, payload: { id: delegate.userId, permissions: ['*'] } },
    { table: 'users', operation: 'delete', recordId: admin.userId },
  ] } });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.body.applied, 0);
  assert.equal(pushed.body.errors.length, 2);
  assert.deepEqual(snapshot(), before);
  assert.equal((await request('/api/sync/pull?tables=users', { identity: delegate })).status, 400);
  assert.equal((await request('/api/auth/setup', { method: 'POST', identity: delegate,
    body: { username: 'escape', password: 'escape' } })).status, 409);
  assert.equal((await request('/api/api-tokens', { identity: delegate })).status, 403);
});

test('full administrators retain unrestricted delegation and last-active-admin safeguards', async t => {
  const { admin, create, request, login, db } = await fixture(t);
  for (const [method, body] of [['DELETE'], ['PUT', { permissions: [] }], ['PUT', { permissions: ['*'], active: false }]]) {
    assert.equal((await request('/api/users/' + admin.userId, { method, identity: admin, body })).status, 400);
  }
  const second = (await create('second-admin', ['*'], { role: 'viewer' })).body.data;
  const secondIdentity = await login(second.username, 'original-password');
  assert.equal((await request('/api/users/' + second.id + '/password', { method: 'PUT', identity: admin,
    body: { password: 'reset-admin-password' } })).status, 200);
  assert.equal((await request('/api/auth/me', { identity: secondIdentity })).body.authenticated, false);
  assert.equal((await request('/api/users/' + second.id, { method: 'PUT', identity: admin,
    body: { role: 'viewer', permissions: ['*'], active: false } })).status, 200);
  assert.equal((await request('/api/users/' + second.id, { method: 'PUT', identity: admin,
    body: { role: 'viewer', permissions: ['*'], active: true } })).status, 200);
  assert.equal((await request('/api/users/' + second.id, { method: 'DELETE', identity: admin })).status, 200);
  assert.equal((await request('/api/users/' + admin.userId, { method: 'DELETE', identity: admin })).status, 400);
  assert.equal(db.query('SELECT active FROM users WHERE id=$1', [admin.userId]).rows[0].active, 1);
});

test('delegated deletion rejects stronger accounts even when inactive, but allows equal and lower', async t => {
  const { denied, create, delegate, request, db, login } = await fixture(t);
  for (const [name, permissions, active] of [['stronger', ['reports.view'], 1], ['wildcard', ['*'], 1], ['inactive', ['*'], 0]]) {
    const target = (await create(name, permissions)).body.data;
    if (active) await login(name, 'original-password');
    else db.query('UPDATE users SET active=0 WHERE id=$1', [target.id]);
    await denied('/api/users/' + target.id, { method: 'DELETE' });
  }
  for (const permissions of [[], ['users.manage', 'inventory.read']]) {
    const target = (await create('allowed-' + permissions.length, permissions)).body.data;
    const identity = await login(target.username, 'original-password');
    assert.equal((await request('/api/users/' + target.id, { method: 'DELETE', identity: delegate })).status, 200);
    const row = db.query('SELECT active, deleted_at FROM users WHERE id=$1', [target.id]).rows[0];
    assert.equal(row.active, 0);
    assert.ok(row.deleted_at);
    assert.equal((await request('/api/auth/me', { identity })).body.authenticated, false);
    assert.equal((await request('/api/users/' + target.id, { method: 'PUT', identity: delegate,
      body: { permissions: [], active: true } })).status, 404);
    assert.equal((await request('/api/users/' + target.id + '/password', { method: 'PUT', identity: delegate,
      body: { password: 'no-restore' } })).status, 404);
  }
});

test('delegated password resets cannot take over stronger or wildcard accounts', async t => {
  const { denied, create, delegate, request, login, admin, db } = await fixture(t);
  for (const permissions of [['reports.view'], ['*']]) {
    const target = (await create('target-' + permissions[0], permissions)).body.data;
    const identity = await login(target.username, 'original-password');
    const token = await request('/api/api-tokens', { method: 'POST', identity: admin,
      body: { name: 'target-token', permissions: ['inventory.read'] } });
    assert.equal(token.status, 201);
    db.query('UPDATE api_tokens SET user_id=$1 WHERE id=$2', [target.id, token.body.data.id]);
    await denied('/api/users/' + target.id + '/password', { method: 'PUT', body: { password: 'taken-over' } });
    assert.equal((await request('/api/auth/me', { identity })).body.authenticated, true);
    await login(target.username, 'original-password');
  }
  for (const permissions of [[], ['users.manage', 'inventory.read']]) {
    const target = (await create('allowed-' + permissions.length, permissions)).body.data;
    const identity = await login(target.username, 'original-password');
    assert.equal((await request('/api/users/' + target.id + '/password', { method: 'PUT', identity: delegate,
      body: { password: 'new-password' } })).status, 200);
    assert.equal((await request('/api/auth/me', { identity })).body.authenticated, false);
    await login(target.username, 'new-password');
  }
});

test('delegated updates check both existing and resulting authority, including self', async t => {
  const { denied, create, delegate, request, login, db } = await fixture(t);
  const stronger = (await create('stronger', ['reports.view'])).body.data;
  const wildcard = (await create('wildcard', ['*'])).body.data;
  await login('stronger', 'original-password');
  await login('wildcard', 'original-password');
  for (const target of [stronger, wildcard]) {
    for (const body of [{ permissions: [] }, { permissions: [], active: false },
      { permissions: ['inventory.read'], role: 'admin' }]) {
      await denied('/api/users/' + target.id, { method: 'PUT', body });
    }
  }
  for (const body of [{ permissions: ['*'] }, { permissions: ['users.manage', 'reports.view'] }, { role: 'admin' }]) {
    await denied('/api/users/' + delegate.userId, { method: 'PUT', body });
  }
  const lower = (await create('lower', [])).body.data;
  await denied('/api/users/' + lower.id, { method: 'PUT', body: { permissions: ['reports.view'] } });
  assert.equal((await request('/api/users/' + lower.id, { method: 'PUT', identity: delegate,
    body: { role: 'admin', permissions: ['users.manage', 'inventory.read'], active: false } })).status, 200);
  assert.equal((await request('/api/users/' + lower.id, { method: 'PUT', identity: delegate,
    body: { role: 'admin', permissions: [], active: true } })).status, 200);
  assert.equal(db.query('SELECT active FROM users WHERE id=$1', [lower.id]).rows[0].active, 1);
  assert.equal((await request('/api/users/' + delegate.userId, { method: 'PUT', identity: delegate,
    body: { role: 'admin', permissions: ['users.manage', 'inventory.read'] } })).status, 200);
  assert.equal((await request('/api/users', { identity: delegate })).status, 401, 'allowed self edit still revokes session');
});

test('delegated creation cannot grant wildcard, missing rights or implicit role defaults', async t => {
  const { create, delegate, snapshot, request } = await fixture(t);
  for (const extra of [{ permissions: ['*'] }, { permissions: ['reports.view'] },
    { permissions: undefined, role: 'admin' }, { permissions: undefined, role: 'worker' },
    { permissions: ['inventory.receive'] }]) {
    const before = snapshot();
    const result = await create('forbidden', [], extra, delegate);
    assert.equal(result.status, 403, JSON.stringify(extra));
    assert.deepEqual(snapshot(), before);
  }
  for (const [username, permissions] of [['empty', []], ['equal', ['users.manage', 'inventory.read']], ['lower', ['inventory.read']]]) {
    const result = await create(username, permissions, { role: 'admin' }, delegate);
    assert.equal(result.status, 201);
    assert.deepEqual(result.body.data.permissions, permissions);
  }
  assert.equal((await request('/api/api-tokens', { identity: delegate })).status, 403);
});
