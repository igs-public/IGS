'use strict';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
}

test('graceful close drains the server, checkpoints SQLite, and closes the pool', async () => {
  const { closeServer } = require('../index');
  const server = http.createServer((_req, res) => res.end('ok'));
  await listen(server);
  const { port } = server.address();
  let checkpointed = 0;
  let closed = 0;
  await closeServer(server, {
    checkpoint() { checkpointed++; },
    close() { closed++; },
  }, { timeoutMs: 100 });
  assert.equal(checkpointed, 1);
  assert.equal(closed, 1);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
});

test('metrics stay disabled by default and require the configured scrape token', async () => {
  const previous = { enabled: process.env.IGS_METRICS_ENABLED, token: process.env.IGS_METRICS_TOKEN };
  const { createApp } = require('../index');
  const db = { async query() { return { rows: [{ value: 1 }], rowCount: 1 }; } };
  let server;
  try {
    process.env.IGS_METRICS_ENABLED = 'false';
    const disabled = createApp({ db, sessionMiddleware: (_req, _res, next) => next() });
    server = http.createServer(disabled);
    await listen(server);
    let response = await fetch(`http://127.0.0.1:${server.address().port}/metrics`);
    assert.equal(response.status, 404);
    await new Promise(resolve => server.close(resolve));

    process.env.IGS_METRICS_ENABLED = 'true';
    process.env.IGS_METRICS_TOKEN = 'metrics-test-secret';
    const enabled = createApp({ db, sessionMiddleware: (_req, _res, next) => next() });
    server = http.createServer(enabled);
    await listen(server);
    response = await fetch(`http://127.0.0.1:${server.address().port}/metrics`);
    assert.equal(response.status, 401);
    response = await fetch(`http://127.0.0.1:${server.address().port}/metrics`, { headers: { authorization: 'Bearer metrics-test-secret' } });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /igs_database_ready 1/);
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    if (previous.enabled == null) delete process.env.IGS_METRICS_ENABLED; else process.env.IGS_METRICS_ENABLED = previous.enabled;
    if (previous.token == null) delete process.env.IGS_METRICS_TOKEN; else process.env.IGS_METRICS_TOKEN = previous.token;
  }
});

test('security-server fixtures release their process diagnostic listeners', async t => {
  const events = ['uncaughtException', 'unhandledRejection'];
  const before = events.map(event => process.listeners(event));
  const { securityServer } = require('./helpers/security-server');
  await t.test('isolated server lifecycle', async fixture => {
    const server = await securityServer(fixture);
    assert.equal((await server.request('/api/health')).status, 200);
  });
  for (const [index, event] of events.entries()) {
    assert.deepEqual(process.listeners(event), before[index], `${event} leaked beyond fixture cleanup`);
  }
});
