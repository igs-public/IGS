'use strict';

// End-to-end API certification against a disposable deployed instance.
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
function option(name, fallback = '') {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] || fallback : fallback;
}

const baseUrl = option('--base', process.env.IGS_API_BASE_URL).replace(/\/$/, '');
const reportPath = option('--report', process.env.IGS_CERT_REPORT || '');
const verifyOnly = args.includes('--verify-only');
const itemCount = Math.max(200, Math.min(10_000, Number(option('--items', process.env.IGS_CERT_ITEMS || '3000')) || 3000));
const username = process.env.IGS_CERT_ADMIN_USERNAME || 'cert-admin';
const password = process.env.IGS_CERT_ADMIN_PASSWORD || require('node:crypto').randomUUID();
const bootstrapToken = process.env.IGS_BOOTSTRAP_TOKEN || '';
const markerId = 'certification-durable-marker';

if (!baseUrl) throw new Error('Provide --base http://127.0.0.1:PORT');

const report = {
  startedAt: new Date().toISOString(),
  baseUrl,
  mode: verifyOnly ? 'restart-verification' : 'full-certification',
  itemCount: verifyOnly ? 0 : itemCount,
  checks: [],
  timings: [],
};

function record(name, started, detail = {}) {
  report.checks.push({ name, pass: true, durationMs: Number((performance.now() - started).toFixed(1)), ...detail });
}

function fail(message, response) {
  const error = new Error(message);
  error.response = response;
  throw error;
}

class Client {
  constructor() {
    this.cookie = '';
    this.csrf = '';
  }

  async request(route, { method = 'GET', body, csrf = false, bearer = '', expect = 200 } = {}) {
    const headers = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.cookie) headers.cookie = this.cookie;
    if (csrf) headers['x-csrf-token'] = this.csrf;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const response = await fetch(baseUrl + route, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookie = response.headers.getSetCookie?.()[0] || response.headers.get('set-cookie');
    if (setCookie) this.cookie = String(setCookie).split(';')[0];
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (expect !== null && response.status !== expect) {
      fail(`${method} ${route}: expected ${expect}, got ${response.status}: ${text.slice(0, 600)}`, { status: response.status, text });
    }
    return { response, data, text };
  }

  async prepareCsrf() {
    const { data } = await this.request('/api/auth/csrf');
    this.csrf = data?.data?.token || '';
    if (!this.csrf) fail('CSRF endpoint did not return a token');
  }

  async login() {
    await this.prepareCsrf();
    const result = await this.request('/api/auth/login', {
      method: 'POST', csrf: true, body: { username, password }, expect: 200,
    });
    return result.data;
  }
}

async function check(name, fn) {
  const started = performance.now();
  const detail = await fn();
  record(name, started, detail);
  console.log(`PASS ${name} (${report.checks.at(-1).durationMs}ms)`);
  return detail;
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function elapsed(name, started, detail = {}) {
  report.timings.push({ name, durationMs: Number((performance.now() - started).toFixed(1)), ...detail });
}

async function setup(client) {
  await check('public metadata and readiness', async () => {
    const [meta, ready] = await Promise.all([client.request('/api/meta'), client.request('/api/ready')]);
    assert(meta.data?.data?.capabilities?.cursorPagination, 'Cursor capability missing');
    assert(ready.data?.ready === true, 'API was not ready');
  });
  await check('unauthenticated access is rejected', async () => {
    await client.request('/api/items', { expect: 401 });
  });
  await check('first administrator setup with CSRF', async () => {
    await client.prepareCsrf();
    const setupResult = await client.request('/api/auth/setup', {
      method: 'POST', csrf: true, body: { username, password, displayName: 'Certification Admin', ...(bootstrapToken ? { bootstrapToken } : {}) }, expect: 201,
    });
    assert(setupResult.data?.user?.permissions?.includes('*'), 'Setup did not create a full administrator');
  });
}

async function runFull() {
  const client = new Client();
  await setup(client);

  await check('validation and CSRF failures do not write', async () => {
    await client.request('/api/items', { method: 'POST', body: { id: 'missing-csrf', name: 'No CSRF' }, expect: 403 });
    await client.request('/api/items', { method: 'POST', csrf: true, body: { id: '', name: '' }, expect: 400 });
  });

  await check('master data and selected-site isolation', async () => {
    await client.request('/api/suppliers', { method: 'POST', csrf: true, body: { id: 'cert-supplier', name: 'Certification Supplier' }, expect: 201 });
    const secondSite = await client.request('/api/sites', { method: 'POST', csrf: true, body: { name: 'Certification Site Two', code: 'CERT-2' }, expect: 201 });
    const siteId = secondSite.data.data.id;
    await client.request('/api/site-context', { method: 'PUT', csrf: true, body: { siteId }, expect: 200 });
    await client.request('/api/inventory-lots?site_id=local-main-site', { expect: 403 });
    await client.request('/api/site-context', { method: 'PUT', csrf: true, body: { siteId: 'local-main-site' }, expect: 200 });
  });

  let batchId;
  await check('atomic receive, replay, conflict, count, discard, and transfer', async () => {
    await client.request('/api/items', { method: 'POST', csrf: true, body: { id: markerId, name: 'Certification Durable Marker', sku: 'CERT-MARKER', supplierId: 'cert-supplier' }, expect: 201 });
    const receive = { operationId: 'cert-receive-1', action: 'receive', batch: { itemId: markerId, quantity: 12 }, notes: 'Certification receive' };
    const first = await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: receive });
    batchId = first.data?.data?.batch?.id;
    assert(batchId, 'Receive did not return a batch');
    const replay = await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: receive });
    assert(replay.data?.data?.batch?.id === batchId, 'Idempotent replay changed the batch');
    await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: { ...receive, batch: { itemId: markerId, quantity: 13 } }, expect: 409 });
    const count = await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: { operationId: 'cert-count-1', action: 'count', batchId, quantity: 10, expectedQuantity: 12, notes: 'Certification count' } });
    assert(Number(count.data?.data?.batch?.remaining) === 10, 'Count did not persist');
    const discard = await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: { operationId: 'cert-discard-1', action: 'discard', batchId, quantity: 2, reason: 'Damaged', notes: 'Certification discard' } });
    assert(Number(discard.data?.data?.batch?.remaining) === 8, 'Discard did not persist');
    const secondSite = await client.request('/api/sites');
    const targetSiteId = secondSite.data.data.find(site => site.id !== 'local-main-site')?.id;
    const transfer = await client.request('/api/inventory-operations', { method: 'POST', csrf: true, body: { operationId: 'cert-transfer-1', action: 'transfer', batchId, targetSiteId, quantity: 3, notes: 'Certification transfer' } });
    assert(Number(transfer.data?.data?.targetBatch?.remaining) === 3, 'Transfer did not create target stock');
  });

  await check('invoice and activity routes', async () => {
    const invoice = await client.request('/api/invoices', { method: 'POST', csrf: true, body: { id: 'cert-invoice', supplierId: 'cert-supplier', invoiceNo: 'CERT-001', invoiceDate: '2026-10-15', totalLines: 1, totalValue: 10, status: 'imported' }, expect: 201 });
    assert(invoice.data?.data?.id === 'cert-invoice', 'Invoice header did not persist');
    await client.request('/api/invoices/cert-invoice/lines', { method: 'POST', csrf: true, body: { lines: [{ id: 'cert-line', invoiceId: 'cert-invoice', itemId: markerId, sku: 'CERT-MARKER', name: 'Certification Durable Marker', qtyOrdered: 1, qtyReceived: 1, unitCost: 10 }] } });
    const stock = await client.request(`/api/stock?item_id=${markerId}&limit=20`);
    assert(stock.data?.data?.length >= 3, 'Stock activity did not contain receive/count/transfer events');
  });

  await check('large-list pagination and cursor traversal', async () => {
    const started = performance.now();
    for (let offset = 0; offset < itemCount; offset += 1000) {
      const items = Array.from({ length: Math.min(1000, itemCount - offset) }, (_, index) => {
        const value = offset + index;
        return { id: `cert-load-${String(value).padStart(5, '0')}`, name: `Certification load item ${value}`, sku: `CERT-LOAD-${value}`, category: 'Certification' };
      });
      await client.request('/api/items/bulk?return=ids', { method: 'POST', csrf: true, body: { items }, expect: 201 });
    }
    elapsed('bulk-create-items', started, { items: itemCount });
    const pageStart = performance.now();
    const first = await client.request('/api/items?view=list&limit=100&cursor=');
    const cursor = first.data?.pagination?.nextCursor;
    assert(first.data?.data?.length === 100 && cursor, 'First cursor page was incomplete');
    const second = await client.request(`/api/items?view=list&limit=100&cursor=${encodeURIComponent(cursor)}`);
    assert(second.data?.data?.length === 100, 'Second cursor page was incomplete');
    assert(second.data.data[0].id !== first.data.data[0].id, 'Cursor repeated a row');
    elapsed('cursor-page-items', pageStart, { pageSize: 100 });
    const offsetPage = await client.request('/api/items?view=list&limit=100&offset=2000');
    assert(offsetPage.data?.pagination?.offset === 2000, 'Offset pagination failed');
  });

  await check('site-bound integration token controls', async () => {
    const created = await client.request('/api/api-tokens', { method: 'POST', csrf: true, body: { name: 'Certification read token', permissions: ['inventory.read'] }, expect: 201 });
    const token = created.data?.data?.token;
    assert(token, 'Token secret was not returned once');
    const tokenClient = new Client();
    await tokenClient.request('/api/items?limit=1', { bearer: token });
    await tokenClient.request('/api/items', { method: 'POST', bearer: token, body: { id: 'token-write-denied', name: 'Denied' }, expect: 403 });
    await client.request(`/api/api-tokens/${created.data.data.id}`, { method: 'DELETE', csrf: true });
    await tokenClient.request('/api/items', { bearer: token, expect: 401 });
  });

  await check('backup rejects corruption and restores durable state', async () => {
    const backup = await client.request('/api/backup');
    const payload = backup.data?.data;
    assert(payload?.checksum, 'Recovery backup was incomplete');
    const corrupted = structuredClone(payload);
    corrupted.tables.items[0].name = 'Corrupted';
    await client.request('/api/backup/restore', { method: 'POST', csrf: true, body: corrupted, expect: 400 });
    await client.request(`/api/items/${markerId}`, { method: 'PUT', csrf: true, body: { name: 'Changed before restore' } });
    await client.request('/api/backup/restore', { method: 'POST', csrf: true, body: payload });
    const restored = new Client();
    await restored.login();
    const item = await restored.request(`/api/items/${markerId}`);
    assert(item.data?.data?.name === 'Certification Durable Marker', 'Recovery restore did not recover the original item');
  });

  await check('logout ends the browser session', async () => {
    const session = new Client();
    await session.login();
    await session.request('/api/auth/logout', { method: 'POST', csrf: true });
    await session.request('/api/items', { expect: 401 });
  });
  await check('deployed API rejects session tampering, injection and cross-session CSRF', async () => {
    const secured = new Client(); await secured.login();
    const anonymous = new Client(); await anonymous.prepareCsrf();
    const response = await fetch(baseUrl + '/api/items?limit=1', { headers: { cookie: secured.cookie } });
    assert(response.headers.get('cache-control') === 'no-store', 'Authenticated API response can be cached');
    assert(response.headers.get('x-content-type-options') === 'nosniff', 'API nosniff missing');
    const csrf = secured.csrf; secured.csrf = anonymous.csrf;
    await secured.request('/api/items', { method: 'POST', csrf: true, body: { id: 'foreign-csrf-write', name: 'Rejected' }, expect: 403 });
    secured.csrf = csrf;
    const cookie = secured.cookie;
    secured.cookie = cookie + 'tampered';
    await secured.request('/api/items', { expect: 401 });
    secured.cookie = cookie;
    const users = await secured.request('/api/users');
    assert(users.data.data.every(user => !('password_hash' in user) && !('password' in user)), 'User listing leaked password material');
    const injected = await secured.request('/api/items/' + encodeURIComponent("' OR 1=1 --"), { expect: 404 });
    assert(!/SQLITE_ERROR|SELECT .*FROM|at .*\.js:/i.test(injected.text), 'Error leaked SQL or stack trace');
    const cors = await fetch(baseUrl + '/api/items', { headers: { origin: 'https://untrusted.invalid', cookie } });
    assert(!cors.headers.get('access-control-allow-origin'), 'Untrusted origin was allowed');
    for (const route of ['/.env', '/.git/config', '/igs-inventory.sqlite', '/api/../.env']) {
      const result = await fetch(baseUrl + route);
      const text = await result.text();
      assert(!/SESSION_SECRET\s*=|\[core\]|SQLite format 3/.test(text), `Sensitive file exposed: ${route}`);
    }
  });
  await check('deployed login rate limit rejects repeated invalid credentials', async () => {
    const attacker = new Client(); await attacker.prepareCsrf();
    let blocked = false;
    for (let i = 0; i < 12; i++) {
      const result = await attacker.request('/api/auth/login', { method: 'POST', csrf: true,
        body: { username: 'nonexistent-security-probe', password: 'invalid-password' }, expect: null });
      assert([401, 429].includes(result.response.status), 'Unexpected invalid-login status');
      if (result.response.status === 429) {
        assert(Number(result.response.headers.get('retry-after')) > 0, 'Rate limit omitted Retry-After');
        blocked = true; break;
      }
    }
    assert(blocked, 'Login attempts were not rate limited');
  });
}

async function verifyRestart() {
  const client = new Client();
  await check('restart preserves the certification marker', async () => {
    await client.login();
    const item = await client.request(`/api/items/${markerId}`);
    assert(item.data?.data?.sku === 'CERT-MARKER', 'Durable marker was missing after API restart');
  });
}

async function main() {
  try {
    if (verifyOnly) await verifyRestart(); else await runFull();
    report.finishedAt = new Date().toISOString();
    report.outcome = 'passed';
  } catch (error) {
    report.finishedAt = new Date().toISOString();
    report.outcome = 'failed';
    report.error = { message: error.message, response: error.response };
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  } finally {
    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
      console.log(`Report: ${reportPath}`);
    }
    console.log(JSON.stringify({ outcome: report.outcome, checks: report.checks.length, timings: report.timings }, null, 2));
  }
}

main();
