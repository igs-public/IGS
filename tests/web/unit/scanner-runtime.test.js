'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/scanner', name), 'utf8');

function setup() {
  const timers = new Map();
  const decoded = [];
  const draws = [];
  let constructed = 0;
  let id = 0;
  class Reader {
    constructor() { constructed++; }
    decodeFromCanvas() { return { getText: () => '012345678905' }; }
    reset() {}
  }
  const video = Object.assign(new EventTarget(), { readyState: 4, HAVE_ENOUGH_DATA: 4, currentTime: 1, videoWidth: 640, videoHeight: 480 });
  const canvas = { getContext: () => ({ drawImage: (...args) => draws.push(args) }) };
  const context = {
    AbortController,
    window: { IGSScannerLoaders: { createApi: () => ({ loadZxing: async () => ({ BrowserMultiFormatReader: Reader }), isZxingBlankFrame: () => false }) } },
    document: { createElement: () => canvas },
    setTimeout: fn => { timers.set(++id, fn); return id; },
    clearTimeout: key => timers.delete(key),
  };
  vm.runInNewContext(source('scanner-runtime.js'), context);
  return { context, video, timers, decoded, draws, count: () => constructed, start: context.window.IGSScannerRuntime.createApi().startZxingOnVideo };
}

test('ZXing fallback constructs a reader and uses pixel bounds from the localizer', async () => {
  const s = setup();
  const stop = await s.start(s.video, raw => s.decoded.push(raw), null, { getLastBox: () => ({ x: 100, y: 100, w: 200, h: 100 }) });
  assert.equal(s.count(), 1);
  const tick = s.timers.values().next().value;
  s.timers.clear();
  await tick();
  assert.deepEqual(s.decoded, ['012345678905']);
  assert.deepEqual(s.draws[0].slice(1, 5), [70, 90, 260, 120]);
  stop();
  assert.equal(s.timers.size, 0);
});

test('stopping ZXing before video readiness removes deferred start listeners', async () => {
  const s = setup();
  s.video.readyState = 0;
  const stop = await s.start(s.video, () => {}, null, null);
  stop();
  s.video.readyState = 4;
  s.video.dispatchEvent(new Event('loadeddata'));
  s.video.dispatchEvent(new Event('playing'));
  assert.equal(s.timers.size, 0);
});

test('native barcode support does not download the WASM fallback', async () => {
  let fetches = 0;
  let cleared = 0;
  const context = {
    window: { BarcodeDetector: { getSupportedFormats: async () => ['ean_13'] } },
    fetch: () => { fetches++; throw new Error('unexpected fetch'); },
    setTimeout: () => 1,
    clearTimeout: () => { cleared++; },
  };
  vm.runInNewContext(source('scanner.js'), context);
  assert.equal(await context.window._barcodeDetectorReady, true);
  assert.equal(fetches, 0);
  assert.equal(cleared, 1);
});
