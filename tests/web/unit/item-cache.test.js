'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/item-cache.js'), 'utf8');

function setup() {
  const requests = [];
  const context = { window: {}, getAllItems: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) };
  vm.runInNewContext(source, context);
  return { cache: context.window.ItemCache, requests };
}

test('concurrent item reads share one request and failures can be retried', async () => {
  const { cache, requests } = setup();
  const first = cache.get();
  const second = cache.get();
  assert.equal(requests.length, 1);
  requests[0].reject(new Error('offline'));
  await assert.rejects(first, /offline/);
  await assert.rejects(second, /offline/);
  const retry = cache.get();
  requests[1].resolve([{ id: 'fresh' }]);
  assert.deepEqual(await retry, [{ id: 'fresh' }]);
});

test('late pre-write responses cannot overwrite newer cached items', async () => {
  for (const oldFinishesFirst of [false, true]) {
    const { cache, requests } = setup();
    const oldRead = cache.get();
    cache.invalidate();
    const newRead = cache.get();
    if (oldFinishesFirst) {
      requests[0].resolve([{ id: 'stale' }]);
      await Promise.resolve();
    }
    requests[1].resolve([{ id: 'fresh' }]);
    await newRead;
    if (!oldFinishesFirst) requests[0].resolve([{ id: 'stale' }]);
    assert.deepEqual(await oldRead, [{ id: 'fresh' }]);
    assert.deepEqual(cache.peek(), [{ id: 'fresh' }]);
    assert.equal(requests.length, 2);
  }
});

test('an old failed request does not clear the replacement request', async () => {
  const { cache, requests } = setup();
  const oldRead = cache.get();
  cache.invalidate();
  const newRead = cache.get();
  requests[0].reject(new Error('old request failed'));
  await assert.rejects(oldRead, /old request failed/);
  const shared = cache.get();
  assert.equal(requests.length, 2);
  requests[1].resolve([]);
  await Promise.all([newRead, shared]);
});
