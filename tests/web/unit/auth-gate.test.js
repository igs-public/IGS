'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = file => fs.readFileSync(path.resolve(__dirname, '../../../frontend/js', file), 'utf8');

function routerElement() {
  const classes = new Set();
  const attributes = new Map();
  return {
    classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    getAttribute: name => attributes.get(name),
    after() {}, remove() {}, append() {},
    addEventListener() {}, replaceWith() {}, cloneNode: routerElement,
  };
}

test('router waits for site context then reveals an interactive page without timing out its pending choice', async () => {
  const timers = new Map();
  const handlers = {};
  let nextTimer = 0;
  let container;
  let reveal;
  let finish;
  let resolveSite;
  const sandbox = {
    window: {
      IGSAuth: { ready: Promise.resolve(true) }, location: { hash: '#dashboard' },
      IGSSite: { ready: new Promise(resolve => { resolveSite = resolve; }) },
      IGS_PAGES: { dashboard: { init: (element, ready) => {
        container = element;
        reveal = ready;
        return new Promise(resolve => { finish = resolve; });
      } } },
      addEventListener: (name, fn) => { handlers[name] = fn; },
    },
    document: { getElementById: routerElement, createElement: routerElement, querySelectorAll: () => [] },
    setTimeout: (fn, ms) => { timers.set(++nextTimer, { fn, ms }); return nextTimer; },
    clearTimeout: id => timers.delete(id), console,
  };
  vm.runInNewContext(source('modules/router.js'), sandbox);
  const pending = handlers.hashchange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(container, undefined);
  resolveSite();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(container.classList.contains('page-pending'), true);
  assert.equal(container.getAttribute('aria-busy'), 'true');
  assert.deepEqual([...timers.values()].map(timer => timer.ms), [150, 30000]);
  reveal();
  assert.equal(container.classList.contains('page-pending'), false);
  assert.equal(container.getAttribute('aria-busy'), undefined);
  assert.equal(timers.size, 0);
  finish();
  await pending;
});

function makeEventTarget() {
  return class TestEventTarget {
    constructor() {
      this.listeners = new Map();
    }
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }
    removeEventListener(type, listener) {
      if (this.listeners.get(type) === listener) this.listeners.delete(type);
    }
    dispatchEvent(event) {
      const listener = this.listeners.get(event.type);
      if (typeof listener === 'function') listener.call(this, event);
      else if (listener?.handleEvent) listener.handleEvent(event);
    }
  };
}

test('router waits for authentication and never initializes a denied page', async () => {
  for (const allowed of [false, true]) {
    let resolveAuth;
    let initialized = 0;
    const handlers = {};
    const main = routerElement();
    const sandbox = { window: { IGSAuth: { ready: new Promise(resolve => { resolveAuth = resolve; }) }, location: { hash: '' }, IGS_PAGES: { dashboard: { init: async () => { initialized++; } } }, addEventListener: (name, fn) => { handlers[name] = fn; } }, document: { getElementById: () => main, querySelectorAll: () => [] }, console, setTimeout };
    sandbox.document.createElement = routerElement;
    sandbox.clearTimeout = clearTimeout;
    vm.runInNewContext(source('modules/router.js'), sandbox);
    const pending = handlers.hashchange();
    assert.equal(initialized, 0);
    resolveAuth(allowed);
    await pending;
    assert.equal(initialized, allowed ? 1 : 0);
  }
});

test('router redirects disallowed page hashes to the first allowed page', async () => {
  let initialized = '';
  const handlers = {};
  const main = routerElement();
  const location = { hash: '#settings' };
  const sandbox = {
    window: {
      IGSAuth: { ready: Promise.resolve(true) },
      IGSPageAccess: {
        canAccessPage: page => page === 'inventory',
        firstAllowedHash: () => '#inventory',
      },
      location,
      IGS_PAGES: {
        inventory: { init: async () => { initialized = 'inventory'; } },
        settings: { init: async () => { initialized = 'settings'; } },
      },
      addEventListener: (name, fn) => { handlers[name] = fn; },
    },
    document: { getElementById: () => main, querySelectorAll: () => [], createElement: routerElement },
    console,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source('modules/router.js'), sandbox);
  await handlers.hashchange();
  assert.equal(location.hash, '#inventory');
  assert.equal(initialized, '');
  await handlers.hashchange();
  assert.equal(initialized, 'inventory');
});

test('diagnostics records a failure through only one transport', async () => {
  let logs = 0;
  let detail;
  let requests = 0;
  const sandbox = {
    window: {
      addEventListener: () => {},
      logError: async (_message, _source, _stack, extra) => { logs++; detail = extra; },
      location: { hash: '#items', pathname: '/app.html' },
    },
    fetch: () => { requests++; return Promise.resolve(); },
    EventTarget: makeEventTarget(),
    console,
  };
  vm.runInNewContext(source('core/diagnostics.js'), sandbox);
  const err = new Error('failure');
  err.requestId = 'req-1';
  err.status = 500;
  err.method = 'POST';
  err.path = '/api/items';
  await sandbox.window.IGSDiagnostics.log('test', err, { password: 'hidden', itemId: 'item-1' });
  assert.equal(logs, 1);
  assert.equal(requests, 0);
  assert.equal(detail.requestId, 'req-1');
  assert.equal(detail.status, 500);
  assert.equal(detail.method, 'POST');
  assert.equal(detail.path, '/api/items');
  assert.equal(detail.page, '#items');
  assert.equal(detail.extra.password, '[redacted]');
  assert.equal(detail.extra.itemId, 'item-1');
});

test('diagnostics keeps scanner milestones out of the error transport', async () => {
  let legacyErrorCalls = 0;
  const requests = [];
  const sandbox = {
    window: {
      addEventListener: () => {},
      location: { hash: '#phone', pathname: '/phone' },
      logError: async () => { legacyErrorCalls++; },
    },
    fetch: (_url, options) => {
      requests.push(JSON.parse(options.body));
      return Promise.resolve({ json: async () => ({ ok: true, data: {} }) });
    },
    EventTarget: makeEventTarget(),
    console: { error: () => {}, info: () => {}, warn: () => {}, log: () => {} },
  };
  vm.runInNewContext(source('core/diagnostics.js'), sandbox);
  sandbox.window.IGSDiagnostics.capture('scanner:camera started', new Error('camera started'), {
    level: 'info',
    toast: false,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(legacyErrorCalls, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].level, 'info');
  assert.equal(requests[0].message, 'scanner:camera started');
});

test('scanner diagnostics forwards its requested severity', () => {
  let captured;
  const sandbox = {
    window: {
      IGSDiagnostics: { capture: (...args) => { captured = args; } },
    },
    Date,
    Error,
  };
  vm.runInNewContext(source('scanner/scanner-loaders.js'), sandbox);
  sandbox.window.IGSScannerLoaders.createApi().captureScanner('decoded', new Error('decoded'), {
    level: 'info',
    throttleMs: 0,
  });
  assert.equal(captured[0], 'scanner:decoded');
  assert.equal(captured[2].level, 'info');
  assert.equal(captured[2].toast, false);
});

test('diagnostics event boundary wraps object listeners', async () => {
  let logs = 0;
  const sandbox = {
    window: {
      addEventListener: () => {},
      logError: async () => { logs++; },
    },
    document: { getElementById: () => null },
    fetch: () => Promise.resolve(),
    Event: class TestEvent {
      constructor(type) {
        this.type = type;
      }
    },
    EventTarget: makeEventTarget(),
    console: { error: () => {} },
    setTimeout,
  };
  vm.runInNewContext(source('core/diagnostics.js'), sandbox);
  const target = new sandbox.EventTarget();
  target.addEventListener('click', {
    handleEvent() {
      throw new Error('object listener failed');
    },
  });
  target.dispatchEvent(new sandbox.Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(logs, 1);
});

test('diagnostics action disables buttons and restores them in finally', async () => {
  let calls = 0;
  let release;
  const buttons = [{ disabled: false }, { disabled: true }];
  const target = {
    _igsPending: false,
    querySelectorAll: () => buttons,
  };
  const sandbox = {
    window: {
      addEventListener: () => {},
      logError: async () => {},
    },
    document: { getElementById: () => null },
    fetch: () => Promise.resolve(),
    EventTarget: makeEventTarget(),
    console: { error: () => {} },
    setTimeout,
  };
  vm.runInNewContext(source('core/diagnostics.js'), sandbox);
  const first = sandbox.window.IGSDiagnostics.action('save', target, () => {
    calls++;
    return new Promise(resolve => { release = resolve; });
  });
  assert.equal(target._igsPending, true);
  assert.deepEqual(buttons.map(button => button.disabled), [true, true]);
  const second = sandbox.window.IGSDiagnostics.action('save', target, () => {
    calls++;
  });
  assert.equal(await second, undefined);
  release('ok');
  assert.equal(await first, 'ok');
  assert.equal(target._igsPending, false);
  assert.deepEqual(buttons.map(button => button.disabled), [false, true]);
  assert.equal(calls, 1);
});
