'use strict';

// Security probes use a new local database and never connect to a running app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const checks = [];
function check(id, passed, evidence) {
  checks.push({ id, passed: Boolean(passed), evidence });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-security-review-'));
  const bootstrapToken = 'igs-security-review-bootstrap-token';
  Object.assign(process.env, {
    NODE_ENV: 'production', DISABLE_AUTH: 'false', IGS_CSRF_PROTECTION: 'true',
    SESSION_SECRET: 'disposable-security-review-secret', SESSION_COOKIE_SECURE: 'false',
    SESSION_COOKIE_SAME_SITE: 'lax', SQLITE_DB_PATH: path.join(dir, 'igs.sqlite'),
    IGS_DATA_DIR: dir, IGS_METRICS_ENABLED: 'false', TRUST_PROXY: 'false',
    IGS_LOGIN_MAX_ATTEMPTS: '8', IGS_LOGIN_WINDOW_SECONDS: '900',
    IGS_BOOTSTRAP_TOKEN: bootstrapToken,
  });
  const { startServer, closeServer } = require('../index');
  const db = require('../db/pool');
  let server;
  try {
    server = await startServer({ port: 0, host: '127.0.0.1' });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function request(route, { method = 'GET', identity, body, headers = {} } = {}) {
      const response = await fetch(base + route, {
        method, redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: {
          'content-type': 'application/json',
          ...(identity ? { cookie: identity.cookie, 'x-csrf-token': identity.csrf } : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { text }; }
      return { status: response.status, body: data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
    }
    async function anonymous() {
      const response = await request('/api/auth/csrf');
      assert.equal(response.status, 200);
      return { cookie: response.cookie, csrf: response.body.data.token };
    }
    async function login(username, password) {
      const identity = await anonymous();
      const response = await request('/api/auth/login', { method: 'POST', identity, body: { username, password } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      return { ...identity, cookie: response.cookie, userId: response.body.user.id };
    }

    const publicRoutes = [];
    for (const route of ['/api/health', '/api/ready', '/api/meta', '/api/branding', '/api/auth/setup-status', '/api/auth/me', '/api/auth/csrf', '/metrics']) {
      publicRoutes.push({ route, status: (await request(route)).status });
    }
    check('public-route-inventory', publicRoutes.every(row => row.status === (row.route === '/metrics' ? 404 : 200)), publicRoutes);
    const protectedRoutes = ['/api/items', '/api/inventory-lots', '/api/company', '/api/sites', '/api/suppliers',
      '/api/locations', '/api/item-locations', '/api/stock', '/api/consumption', '/api/discards',
      '/api/settings', '/api/sync/pull', '/api/invoices', '/api/orders', '/api/print',
      '/api/pos/sales', '/api/system/logs', '/api/users', '/api/api-tokens', '/api/backup', '/api/site-context'];
    const protectedResults = [];
    for (const route of protectedRoutes) protectedResults.push({ route, status: (await request(route)).status });
    check('anonymous-business-reads-denied', protectedResults.every(row => row.status === 401), protectedResults);
    const exposure = [];
    for (const route of ['/.env', '/package.json', '/backend/server/index.js', '/data/igs-inventory.sqlite', '/.git/config']) {
      exposure.push({ route, status: (await request(route)).status });
    }
    check('api-only-sensitive-files-denied', exposure.every(row => row.status === 404), exposure);

    const first = await anonymous();
    const second = await anonymous();
    const setups = await Promise.all([first, second].map((identity, index) => request('/api/auth/setup', {
      method: 'POST', identity, body: {
        username: `audit-admin-${index}`,
        password: 'disposable-admin-password',
        bootstrapToken,
      },
    })));
    check('first-admin-creation-is-atomic', setups.filter(result => result.status === 201).length === 1, { statuses: setups.map(result => result.status) });
    const winner = setups.findIndex(result => result.status === 201);
    assert.notEqual(winner, -1);
    const admin = { ...[first, second][winner], cookie: setups[winner].cookie, userId: setups[winner].body.user.id };

    const plainCsrf = await request('/api/settings/security-audit', {
      method: 'PUT', headers: { cookie: admin.cookie }, body: { value: 'without-token' },
    });
    const fakeBearer = await request('/api/settings/security-audit', {
      method: 'PUT', headers: { cookie: admin.cookie, authorization: 'Bearer invalid-audit-token' },
      body: { value: 'fake-bearer' },
    });
    check('invalid-bearer-cannot-bypass-csrf', plainCsrf.status === 403 && [401, 403].includes(fakeBearer.status), {
      withoutCsrf: plainCsrf.status, fakeBearerWithCookie: fakeBearer.status,
      savedValue: db.query('SELECT value FROM settings WHERE key=$1', ['security-audit']).rows[0]?.value,
    });

    const item = { id: 'audit-item', name: 'Original audit item', sku: 'AUDIT-ITEM' };
    assert.equal((await request('/api/items', { method: 'POST', identity: admin, body: item })).status, 201);
    const siteResult = await request('/api/sites', { method: 'POST', identity: admin, body: { name: 'Audit second site' } });
    assert.equal(siteResult.status, 201);
    const secondSite = siteResult.body.data.id;
    db.query('INSERT INTO inventory_lots (id,item_id,site_id,quantity) VALUES ($1,$2,$3,$4)', ['audit-main-batch', item.id, 'local-main-site', 5]);
    db.query('INSERT INTO inventory_lots (id,item_id,site_id,quantity) VALUES ($1,$2,$3,$4)', ['audit-other-batch', item.id, secondSite, 11]);
    const tokenResult = await request('/api/api-tokens', { method: 'POST', identity: admin,
      body: { name: 'Audit main-site reader', permissions: ['inventory.read', 'reports.view'] } });
    assert.equal(tokenResult.status, 201);
    const tokenHeaders = { authorization: `Bearer ${tokenResult.body.data.token}` };
    const canonical = await request('/api/inventory-lots', { headers: tokenHeaders });
    const mixedCase = await request('/api/Batches', { headers: tokenHeaders });
    check('site-filter-survives-route-capitalization', canonical.status === 200 && mixedCase.status !== 500 &&
      !(mixedCase.body.data || []).some(row => row.site_id === secondSite), {
      canonicalStatus: canonical.status, canonicalSites: (canonical.body.data || []).map(row => row.site_id),
      mixedCaseStatus: mixedCase.status, mixedCaseSites: (mixedCase.body.data || []).map(row => row.site_id),
    });
    db.query('INSERT INTO inventory_events (id,item_id,site_id,type,quantity,notes) VALUES ($1,$2,$3,$4,$5,$6)',
      ['audit-other-movement', item.id, secondSite, 'batch_in', 11, 'Other-site private note']);
    const movements = await request(`/api/items/${item.id}/movements?includeEvents=1`, { headers: tokenHeaders });
    check('site-bound-token-movements-stay-in-site', movements.status === 200 &&
      !(movements.body.data?.events || []).some(row => row.id === 'audit-other-movement'), {
      status: movements.status, eventIds: (movements.body.data?.events || []).map(row => row.id),
    });

    const emptySite = await request('/api/sites', { method: 'POST', identity: admin, body: { name: 'Audit retired site' } });
    const retiredId = emptySite.body.data.id;
    assert.equal((await request('/api/site-context', { method: 'PUT', identity: admin, body: { siteId: retiredId } })).status, 200);
    const retiredToken = await request('/api/api-tokens', { method: 'POST', identity: admin,
      body: { name: 'Audit retired-site reader', permissions: ['inventory.read'] } });
    assert.equal(retiredToken.status, 201);
    assert.equal((await request(`/api/sites/${retiredId}`, { method: 'DELETE', identity: admin })).status, 200);
    const afterDeletion = await request('/api/inventory-lots', { headers: { authorization: `Bearer ${retiredToken.body.data.token}` } });
    check('deleted-site-token-fails-closed', [401, 403, 404, 503].includes(afterDeletion.status), {
      status: afterDeletion.status, returnedSites: (afterDeletion.body.data || []).map(row => row.site_id),
    });
    assert.equal((await request('/api/site-context', { method: 'PUT', identity: admin, body: { siteId: 'local-main-site' } })).status, 200);

    const createLimited = await request('/api/users', { method: 'POST', identity: admin, body: {
      username: 'audit-limited', password: 'disposable-user-password', role: 'worker',
      permissions: ['inventory.read', 'items.create', 'stock.receive'],
    } });
    assert.equal(createLimited.status, 201);
    const limited = await login('audit-limited', 'disposable-user-password');
    const deniedEdit = await request(`/api/items/${item.id}`, { method: 'PUT', identity: limited, body: { name: 'Should not edit' } });
    const overwrite = await request('/api/items', { method: 'POST', identity: limited, body: { ...item, name: 'Overwritten using create' } });
    check('create-permission-cannot-edit-existing-item', deniedEdit.status === 403 && [403, 409].includes(overwrite.status), {
      putStatus: deniedEdit.status, postStatus: overwrite.status,
      storedName: db.query('SELECT name FROM items WHERE id=$1', [item.id]).rows[0].name,
    });
    const deniedOtherBatch = await request('/api/inventory-lots/audit-other-batch', { identity: limited });
    const replaceBatch = await request('/api/inventory-lots', { method: 'POST', identity: limited,
      body: { id: 'audit-other-batch', item_id: item.id, quantity: 99 } });
    const changedBatch = db.query('SELECT site_id,quantity FROM inventory_lots WHERE id=$1', ['audit-other-batch']).rows[0];
    check('receive-permission-cannot-reassign-existing-batch', deniedOtherBatch.status === 404 && [403, 404, 409].includes(replaceBatch.status), {
      directReadStatus: deniedOtherBatch.status, postStatus: replaceBatch.status, storedBatch: changedBatch,
    });
    // Restore the fixture before checking the independent sync path.
    db.query('UPDATE inventory_lots SET site_id=$2,quantity=11 WHERE id=$1', ['audit-other-batch', secondSite]);
    const crossSiteSync = await request('/api/sync/pull?tables=inventory_lots', { identity: limited });
    check('sync-reads-obey-active-site', crossSiteSync.status === 200 &&
      !(crossSiteSync.body.data?.inventory_lots || []).some(row => row.site_id === secondSite), {
      status: crossSiteSync.status, returnedSites: (crossSiteSync.body.data?.inventory_lots || []).map(row => row.site_id),
    });
    const syncWrite = await request('/api/sync/push', { method: 'POST', identity: limited, body: {
      clientId: 'audit-client', ops: [{ operation: 'create', table: 'items', recordId: item.id,
        payload: { ...item, name: 'Overwritten via sync create' }, updatedAt: new Date(Date.now() + 1000).toISOString() }],
    } });
    check('sync-create-cannot-edit-existing-item', syncWrite.body.applied === 0, {
      status: syncWrite.status, applied: syncWrite.body.applied,
      storedName: db.query('SELECT name FROM items WHERE id=$1', [item.id]).rows[0].name,
    });

    assert.equal((await request(`/api/users/${limited.userId}`, { method: 'PUT', identity: admin,
      body: { role: 'worker', permissions: ['inventory.read', 'invoices.import'], active: true } })).status, 200);
    db.query('INSERT INTO inventory_documents (id,site_id,invoice_no) VALUES ($1,$2,$3)', ['audit-other-invoice', secondSite, 'OTHER-SITE']);
    const lineWrite = await request('/api/invoices/audit-other-invoice/lines', { method: 'POST', identity: limited,
      body: { lines: [{ id: 'audit-cross-site-line', item_id: item.id, name: 'Cross-site line', qty_ordered: 1, unit_cost: 2 }] } });
    const savedLine = db.query('SELECT invoice_id FROM inventory_document_lines WHERE id=$1', ['audit-cross-site-line']).rows[0];
    check('invoice-line-writes-stay-in-site', [403, 404, 409].includes(lineWrite.status) && !savedLine, {
      status: lineWrite.status, savedInvoice: savedLine?.invoice_id,
    });

    const passwordReset = await request(`/api/users/${limited.userId}/password`, { method: 'PUT', identity: admin,
      body: { password: 'new-disposable-user-password' } });
    assert.equal(passwordReset.status, 200);
    const staleSession = await request('/api/items?limit=1', { identity: limited });
    check('password-reset-revokes-old-sessions', staleSession.status === 401, { status: staleSession.status });

    // Keep another full administrator before lowering the token owner's access.
    const recoveryAdmin = await request('/api/users', { method: 'POST', identity: admin,
      body: { username: 'audit-recovery-admin', password: 'disposable-recovery-password', role: 'admin', permissions: ['*'] } });
    assert.equal(recoveryAdmin.status, 201);
    const downgrade = await request(`/api/users/${admin.userId}`, { method: 'PUT', identity: admin,
      body: { role: 'worker', permissions: [], active: true } });
    assert.equal(downgrade.status, 200);
    const deniedOwner = await request('/api/items', { identity: admin });
    const retainedToken = await request('/api/items?limit=1', { headers: tokenHeaders });
    check('token-permissions-follow-owner-revocation', [401, 403].includes(deniedOwner.status) && [401, 403].includes(retainedToken.status), {
      ownerStatus: deniedOwner.status, tokenStatus: retainedToken.status,
    });

    const malformedLogin = await request('/api/auth/login', { method: 'POST', identity: await anonymous(),
      body: { username: { invalid: true }, password: 'disposable-invalid-password' } });
    check('public-errors-hide-internals', malformedLogin.status < 500 && !/trim is not a function/.test(malformedLogin.body.error || ''), {
      status: malformedLogin.status, error: malformedLogin.body.error, hasErrorReference: Boolean(malformedLogin.body.errorCode),
    });
    const timingIdentity = await anonymous();
    const samples = { existing: [], missing: [] };
    for (let index = 0; index < 3; index++) {
      for (const [kind, username] of [['existing', 'audit-limited'], ['missing', 'audit-absent-user']]) {
        const start = performance.now();
        const result = await request('/api/auth/login', { method: 'POST', identity: timingIdentity,
          body: { username, password: 'intentionally-wrong-password' } });
        assert.equal(result.status, 401);
        samples[kind].push(Math.round((performance.now() - start) * 100) / 100);
      }
    }
    const median = values => [...values].sort((a, b) => a - b)[1];
    check('unknown-user-login-performs-password-work', median(samples.missing) >= median(samples.existing) / 4, samples);
  } finally {
    if (server) await closeServer(server, db);
    else db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const report = { timestamp: new Date().toISOString(), passed: checks.filter(row => row.passed).length,
    failed: checks.filter(row => !row.passed).length, checks };
  console.log('SECURITY_REVIEW ' + JSON.stringify(report));
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(report, null, 2) + '\n');
  if (report.failed) process.exitCode = 1;
}

main().catch(error => {
  console.error('Security review harness failed:', error.message);
  process.exitCode = 2;
});
