'use strict';

// Run only against the disposable Docker projects created by this harness.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const soak = process.argv.includes('--soak');
const project = `igs-reliability-${process.pid}`;
const target = `${project}-restore`;
const bootstrapToken = `reliability-bootstrap-${process.pid}-${Date.now()}`;
const env = {
  ...process.env,
  IGS_BACKUP_PASSWORD: soak ? require('node:crypto').randomBytes(32).toString('hex') : '',
  COMPOSE_PROFILES: '',
  SESSION_SECRET: `reliability-${process.pid}-${Date.now()}`,
  IGS_BOOTSTRAP_TOKEN: bootstrapToken,
  IGS_WEB_PORT: '31921',
};
const reportPath = process.env.IGS_RELIABILITY_REPORT || path.join(require('node:os').tmpdir(), project + '.json');
const report = { startedAt: new Date().toISOString(), checks: [] };
const password = 'reliability-test-password-123';
function compose(name, args) {
  const result = spawnSync('docker', ['compose', '--env-file', '/dev/null', '-f', 'docker-compose.v2.yml', '-p', name, ...args], {
    cwd: root, env: { ...env, IGS_WEB_PORT: name === target ? '31922' : '31921' }, encoding: 'utf8', timeout: 120000,
  });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Docker command failed');
  return result.stdout;
}
async function ready(port) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/ready`)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('API did not recover');
}
class Client {
  constructor(port = 31921) { this.port = port; this.cookie = ''; this.csrf = ''; }
  async request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`http://127.0.0.1:${this.port}${route}`, { method,
      headers: { 'content-type': 'application/json', cookie: this.cookie, 'x-csrf-token': this.csrf },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const cookie = response.headers.get('set-cookie');
    if (cookie) this.cookie = cookie.split(';')[0];
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
  }
  async ok(route, body, method) {
    const result = await this.request(route, body, method);
    assert.ok(result.status >= 200 && result.status < 300, `${route}: ${result.status} ${JSON.stringify(result.data).slice(0, 300)}`);
    return result.data.data;
  }
  async login(username = 'reliability-admin', setup = false) {
    this.csrf = (await this.ok('/api/auth/csrf')).token;
    await this.ok(setup ? '/api/auth/setup' : '/api/auth/login', {
      username,
      password,
      ...(setup ? { bootstrapToken } : {}),
    });
  }
}
async function check(name, fn) {
  const start = performance.now();
  const detail = await fn();
  report.checks.push({ name, durationMs: Math.round(performance.now() - start), detail, pass: true });
  console.log(`PASS ${name}`);
}
async function endurance(admin, worker, batchId) {
  const start = performance.now();
  const duration = 3 * 60 * 60 * 1000;
  const samples = report.samples = [];
  let counts = 0;
  let quantity = 100;
  function sample() {
    const metrics = JSON.parse(compose(project, ['exec', '-T', 'api', 'node', '-e', `
      const fs = require('node:fs');
      const read = file => fs.readFileSync(file, 'utf8');
      const size = file => fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
      const db = process.env.SQLITE_DB_PATH;
      console.log(JSON.stringify({
        rssKiB: Number(read('/proc/1/status').match(/VmRSS:\\s+(\\d+)/)[1]),
        cpuUs: Number(read('/sys/fs/cgroup/cpu.stat').match(/usage_usec (\\d+)/)[1]),
        dbBytes: size(db), walBytes: size(db + '-wal'),
        backups: fs.readdirSync('/backups').filter(name => name.endsWith('.igsbackup')).length,
      }));
    `]));
    const row = { elapsedMs: Math.round(performance.now() - start), counts, ...metrics };
    samples.push(row);
    console.log(JSON.stringify(row));
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  }
  do {
    sample();
    const next = performance.now() + 60000;
    // Mirror the two active browser operators. Background reads do not renew sessions.
    await Promise.all([admin, worker].map(client => client.ok('/api/auth/activity', {})));
    for (let i = 0; i < 30; i++) {
      const body = { operationId: 'soak-' + counts, action: 'count', batchId,
        expectedQuantity: quantity, quantity: quantity === 100 ? 99 : 100 };
      const client = counts % 2 ? admin : worker;
      const result = await client.ok('/api/inventory-operations', body);
      assert.equal(result.batch.remaining, body.quantity);
      quantity = body.quantity;
      if (i === 0) assert.equal((await client.ok('/api/inventory-operations', body)).batch.remaining, quantity);
      counts++;
      await admin.ok('/api/items/inventory-page?q=RELIABILITY');
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(0, next - performance.now())));
  } while (performance.now() - start < duration);
  sample();
  const { tables } = await admin.ok('/api/backup');
  assert.ok(counts >= 3000);
  assert.equal(tables.inventory_operations.length, counts + 1);
  assert.equal(tables.inventory_lots.find(row => row.id === batchId).remaining, quantity);
  assert.equal(tables.inventory_balances[0].quantity, quantity);
  assert.ok(samples.at(-1).backups > 0);
  return { counts, quantity };
}

async function main() {
  try {
    compose(project, ['up', '-d']);
    await ready(31921);
    let admin = new Client(); await admin.login(undefined, true);
    await admin.ok('/api/users', { username: 'reliability-worker', password, role: 'worker', permissions: ['inventory.read', 'items.edit', 'stock.count'] });
    const worker = new Client(); await worker.login('reliability-worker');
    await admin.ok('/api/items', { id: 'reliability-item', name: 'Reliability Item', sku: 'RELIABILITY' });
    const receive = { operationId: 'reliability-receive', action: 'receive', batch: { itemId: 'reliability-item', quantity: 100 } };
    const received = await admin.ok('/api/inventory-operations', receive);
    const batchId = received.batch.id;
    if (soak) {
      await check('three-hour alternating counts and replay', () => endurance(admin, worker, batchId));
      report.outcome = 'passed';
      return;
    }
    await check('two users: independent item edits persist and shared fields use last-write-wins', async () => {
      await Promise.all([
        admin.ok('/api/items/reliability-item', { name: 'Edited Name' }, 'PUT'),
        worker.ok('/api/items/reliability-item', { notes: 'Edited Notes' }, 'PUT'),
      ]);
      const item = await admin.ok('/api/items/reliability-item');
      assert.equal(item.name, 'Edited Name'); assert.equal(item.notes, 'Edited Notes');
      await Promise.all([
        admin.ok('/api/items/reliability-item', { name: 'Admin Name' }, 'PUT'),
        worker.ok('/api/items/reliability-item', { name: 'Worker Name' }, 'PUT'),
      ]);
      assert.ok(['Admin Name', 'Worker Name'].includes((await admin.ok('/api/items/reliability-item')).name));
      return { independentFields: 'retained', sameField: 'last-write-wins; no stale-edit conflict guard' };
    });
    await check('two users: stale counts conflict and concurrent discards retain every write', async () => {
      const counts = await Promise.all([admin, worker].map((client, i) => client.request('/api/inventory-operations', {
        operationId: `concurrent-count-${i}`, action: 'count', batchId, expectedQuantity: 100, quantity: 90 + i,
      })));
      assert.deepEqual(counts.map(row => row.status).sort(), [200, 409]);
      const initial = counts.find(row => row.status === 200).data.data.batch.remaining;
      const discards = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? worker : admin).ok('/api/inventory-operations', {
        operationId: `concurrent-discard-${i}`, action: 'discard', batchId, quantity: 1, reason: 'Damaged',
      })));
      assert.equal(Math.min(...discards.map(row => Number(row.batch.remaining))), Number(initial) - 12);
      const backup = await admin.ok('/api/backup');
      assert.equal(backup.tables.inventory_lots.find(row => row.id === batchId).remaining, Number(initial) - 12);
      assert.equal(backup.tables.inventory_operations.filter(row => String(row.operation_id || row.id).startsWith('concurrent-discard-')).length, 12);
      return { successfulCounts: 1, rejectedStaleCounts: 1, discards: 12 };
    });
    await check('forced API termination: in-flight operations replay exactly once after recovery', async () => {
      const operations = Array.from({ length: 20 }, (_, i) => ({ operationId: `crash-receive-${i}`, action: 'receive', batch: { itemId: 'reliability-item', quantity: 2 } }));
      for (const body of operations.slice(0, 10)) await admin.ok('/api/inventory-operations', body);
      compose(project, ['kill', '-s', 'SIGSTOP', 'api']);
      const pending = operations.slice(10).map(body => admin.request('/api/inventory-operations', body).catch(error => ({ error: error.message })));
      await new Promise(resolve => setTimeout(resolve, 100));
      compose(project, ['kill', '-s', 'SIGKILL', 'api']);
      const outcomes = await Promise.all(pending);
      assert.ok(outcomes.some(row => row.error || row.status !== 200), 'No request was interrupted');
      compose(project, ['up', '-d', 'api']); await ready(31921);
      admin = new Client(); await admin.login();
      for (const body of operations) await admin.ok('/api/inventory-operations', body);
      const backup = await admin.ok('/api/backup');
      const ids = backup.tables.inventory_operations.filter(row => String(row.operation_id || row.id).startsWith('crash-receive-'));
      assert.equal(ids.length, 20);
      const before = backup.tables.inventory_lots.length;
      for (const body of operations) await admin.ok('/api/inventory-operations', body);
      assert.equal((await admin.ok('/api/backup')).tables.inventory_lots.length, before);
      return { requests: 20, completedBeforeTermination: 10, interruptedOrRejected: outcomes.filter(row => row.error || row.status !== 200).length, durableOperations: ids.length };
    });
    await check('concurrent invoice replay and invalid-row rollback preserve atomic stock', async () => {
      const other = new Client(); await other.login();
      const invoice = { operationId: 'concurrent-invoice', action: 'invoice', invoice: { invoiceNo: 'RELIABILITY-001' },
        rows: Array.from({ length: 100 }, (_, i) => ({ sku: `REL-INVOICE-${i}`, name: `Invoice Item ${i}`, qty: 2, pack: 6, costPerCase: 10 })) };
      const results = await Promise.all([admin, other].map(client => client.ok('/api/inventory-operations', invoice)));
      assert.equal(results[0].invoice.id, results[1].invoice.id);
      const before = await admin.ok('/api/backup');
      assert.equal(before.tables.inventory_document_lines.filter(row => row.invoice_id === results[0].invoice.id).length, 100);
      const invalid = structuredClone(invoice); invalid.operationId = 'invalid-invoice';
      invalid.invoice.invoiceNo = 'RELIABILITY-INVALID';
      invalid.rows[50].qty = 'not-a-number';
      assert.equal((await admin.request('/api/inventory-operations', invalid)).status, 400);
      const after = await admin.ok('/api/backup');
      for (const table of ['items', 'inventory_lots', 'inventory_documents', 'inventory_document_lines', 'inventory_events', 'inventory_operations']) {
        assert.deepEqual(after.tables[table], before.tables[table], `${table} changed after invalid invoice`);
      }
      return { concurrentSubmissions: 2, invoicesCreated: 1, lines: 100, invalidRow: 51, rollback: 'passed' };
    });
    await check('interrupted bulk item request leaves no partial rows and retries safely', async () => {
      const body = { items: Array.from({ length: 1000 }, (_, i) => ({ id: `interrupted-bulk-${i}`, sku: `INT-BULK-${i}`, name: `Bulk ${i}` })) };
      compose(project, ['kill', '-s', 'SIGSTOP', 'api']);
      const pending = admin.request('/api/items/bulk?return=ids', body).catch(error => ({ error: error.message }));
      await new Promise(resolve => setTimeout(resolve, 100));
      compose(project, ['kill', '-s', 'SIGKILL', 'api']);
      const interrupted = await pending;
      assert.ok(interrupted.error || interrupted.status >= 400);
      compose(project, ['up', '-d', 'api']); await ready(31921);
      admin = new Client(); await admin.login();
      const rows = backup => backup.tables.items.filter(row => row.id.startsWith('interrupted-bulk-'));
      assert.equal(rows(await admin.ok('/api/backup')).length, 0);
      await admin.ok('/api/items/bulk?return=ids', body);
      await admin.ok('/api/items/bulk?return=ids', body);
      assert.equal(rows(await admin.ok('/api/backup')).length, 1000);
      return { interruptedRequest: true, partialRows: 0, rowsAfterTwoRetries: 1000 };
    });
    await check('fresh Docker database: restore accounts, permissions, quantities, history and replay protection', async () => {
      const backup = await admin.ok('/api/backup');
      compose(target, ['up', '-d']); await ready(31922);
      let restored = new Client(31922); await restored.login('temporary-admin', true);
      const corrupt = structuredClone(backup); corrupt.tables.items[0].name = 'Corrupt';
      assert.equal((await restored.request('/api/backup/restore', corrupt)).status, 400);
      await restored.ok('/api/backup/restore', backup);
      restored = new Client(31922); await restored.login();
      const after = await restored.ok('/api/backup');
      for (const table of ['users', 'items', 'inventory_lots', 'inventory_operations', 'inventory_events', 'activity_log']) {
        assert.equal(after.tables[table].length, backup.tables[table].length, `${table} count`);
      }
      assert.deepEqual(after.tables.inventory_lots, backup.tables.inventory_lots);
      assert.deepEqual(after.tables.users.map(row => [row.username, row.permissions]), backup.tables.users.map(row => [row.username, row.permissions]));
      await restored.ok('/api/inventory-operations', receive);
      assert.equal((await restored.ok('/api/backup')).tables.inventory_lots.length, backup.tables.inventory_lots.length);
      const second = new Client(31922); await second.login('reliability-worker');
      assert.equal((await second.request('/api/users')).status, 403);
      await second.ok('/api/items/reliability-item');
      compose(target, ['restart', 'api']); await ready(31922);
      restored = new Client(31922); await restored.login();
      assert.equal((await restored.ok('/api/items/reliability-item')).sku, 'RELIABILITY');
      return { tablesVerified: 7, restart: 'passed', restoredLogin: 'both users' };
    });
    await check('service logs contain no unhandled application errors', async () => {
      for (const name of [project, target]) {
        const logs = compose(name, ['logs', '--no-color', 'api', 'web']);
        fs.writeFileSync(`${reportPath}.${name}.log`, logs);
        assert.doesNotMatch(logs, /Unhandled request error|UnhandledRejection|Uncaught exception/);
      }
    });
    report.outcome = 'passed';
  } catch (error) { report.outcome = 'failed'; report.error = error.stack; process.exitCode = 1; console.error(error); }
  finally {
    for (const name of soak ? [project] : [target, project]) {
      try { compose(name, ['down', '-v', '--remove-orphans', '--rmi', 'local']); } catch (error) { report.cleanupError = error.message; process.exitCode = 1; }
    }
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(`Report: ${reportPath}`);
  }
}
main();
