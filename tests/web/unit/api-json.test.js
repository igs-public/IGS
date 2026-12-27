'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/core', name), 'utf8');

test('log adapter preserves server error details through the shared request helper', async () => {
  const context = { window: {}, FormData: class {}, fetch: async () => ({
    ok: false, status: 403, headers: { get: () => 'header-id' },
    json: async () => ({ ok: false, error: 'Denied', errorCode: '000123', requestId: 'request-id' }),
  }) };
  vm.runInNewContext(source('api-json.js') + '\n' + source('logs-db.js'), context);
  await assert.rejects(context.window.LogsDB.getAllStockLog(), error =>
    error.message === 'Denied' && error.errorCode === '000123' && error.requestId === 'request-id');
});

test('shared request keeps default and supplied headers and can return the full response', async () => {
  let options;
  const context = { window: {}, FormData: class {}, fetch: async (_path, value) => {
    options = value;
    return { ok: true, headers: { get: () => '' }, json: async () => ({ ok: true, data: { id: 1 } }) };
  } };
  vm.runInNewContext(source('api-json.js'), context);
  const result = await context.window.IGSRequest.apiJson('/api/example', { headers: { 'X-Test': 'yes' } }, { unwrap: false });
  assert.equal(result.data.id, 1);
  assert.equal(options.headers['Content-Type'], 'application/json');
  assert.equal(options.headers['X-Test'], 'yes');
});
