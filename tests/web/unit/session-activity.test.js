'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/auth/session-activity.js'), 'utf8');

test('idle controller sends activity only after user input and signs out at the deadline', async () => {
  let now = 100000;
  let interval;
  let trailing;
  const requests = [];
  const listeners = {};
  const elements = new Map();
  const document = {
    hidden: false,
    body: { appendChild(node) { elements.set(node.id, node); } },
    addEventListener(type, fn) { listeners[type] = fn; },
    getElementById(id) { return elements.get(id) || null; },
    createElement() {
      const children = { '#session-stay-signed-in': { addEventListener() {} }, '#session-warning-seconds': {} };
      return { hidden: true, querySelector(selector) { return children[selector]; } };
    },
  };
  const location = { pathname: '/app.html', search: '', origin: 'http://localhost', replace(value) { this.replaced = value; } };
  const window = { IGSAuth: { ready: Promise.resolve(true), idleTimeoutMinutes: 1, lastActivityAt: now }, location, addEventListener(type, fn) { listeners[type] = fn; } };
  const sandbox = {
    window, document, URL, URLSearchParams,
    Date: class extends Date { static now() { return now; } },
    fetch: async (url) => { requests.push(url); return { ok: true, status: 200, json: async () => ({ idleTimeoutMinutes: 1 }) }; },
    setInterval(fn) { interval = fn; },
    setTimeout(fn) { trailing = fn; return 1; },
    clearTimeout() { trailing = null; },
    console,
  };
  vm.runInNewContext(source, sandbox);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  listeners.pointerdown();
  await Promise.resolve();
  assert.deepEqual(requests, ['/api/auth/activity']);
  now += 100;
  listeners.keydown({ type: 'keydown' });
  await Promise.resolve();
  assert.deepEqual(requests, ['/api/auth/activity']);
  assert.equal(typeof trailing, 'function');
  now += 60001;
  await interval();
  await Promise.resolve();
  assert.equal(requests.at(-1), '/api/auth/logout');
  assert.equal(trailing, null);
  assert.match(location.replaced, /reason=idle/);
});
