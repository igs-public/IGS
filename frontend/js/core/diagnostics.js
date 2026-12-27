/**
 * diagnostics.js — shared async/error safety helpers
 * Keeps UI action failures visible, logged, and non-fatal.
 */

'use strict';

(function () {
  if (window.IGSDiagnostics) return;

  const WRAPPED = Symbol('igsWrappedHandler');
  const listenerMap = new WeakMap();

  function safeMessage(err, fallback = 'Something went wrong.') {
    return err?.message || String(err || fallback);
  }

  function sanitize(value, depth = 0) {
    if (value == null || depth > 3) return value == null ? value : '[redacted]';
    if (value instanceof Error) return { message: safeMessage(value), stack: value.stack || '', name: value.name || 'Error' };
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.slice(0, 20).map(entry => sanitize(entry, depth + 1));
    const out = {};
    for (const [key, raw] of Object.entries(value)) {
      if (/password|token|secret|cookie|authorization|image|file|body/i.test(key)) {
        out[key] = '[redacted]';
      } else {
        out[key] = sanitize(raw, depth + 1);
      }
    }
    return out;
  }

  function buildDetail(name, err, extra = {}) {
    return {
      action: name || 'client',
      page: window.location?.hash || window.location?.pathname || '',
      timestamp: new Date().toISOString(),
      error: safeMessage(err),
      stack: err?.stack || '',
      requestId: err?.requestId || extra.requestId || '',
      errorCode: err?.errorCode || extra.errorCode || '',
      status: err?.status || extra.status,
      method: err?.method || extra.method,
      path: err?.path || extra.path,
      extra: sanitize(extra),
    };
  }

  function toast(message, type = 'error') {
    if (typeof window.showToast === 'function') {
      window.showToast(message, type);
      return;
    }
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.className = `toast ${type}`;
    el.style.display = 'block';
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.style.display = 'none'; }, 4500);
  }

  function normalizeLevel(level) {
    return ['error', 'warn', 'info'].includes(level) ? level : 'error';
  }

  async function log(name, err, extra = {}, options = {}) {
    const level = normalizeLevel(options.level);
    const detail = buildDetail(name, err, extra);
    try {
      // The legacy bridge can only write errors.  Lower-severity diagnostics
      // must use the API directly so normal scanner milestones do not pollute
      // the error log.
      if (level === 'error' && typeof window.logError === 'function') {
        return await window.logError(safeMessage(err), name || 'client', err?.stack || '', detail);
      }
      const response = await fetch('/api/client-log', {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: 'ui',
          level,
          message: name || safeMessage(err),
          detail,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      return payload.data || payload;
    } catch (_) { return null; }
  }

  function errorReference(errorCode) {
    return errorCode ? ` Error ${errorCode}.` : '';
  }

  function capture(name, err, options = {}) {
    const level = normalizeLevel(options.level);
    const output = level === 'error' ? console.error : (console[level] || console.log);
    output.call(console, `[IGS:${name || 'error'}]`, err);
    const message = options.message || safeMessage(err);
    const initialCode = err?.errorCode || options.extra?.errorCode || '';
    const type = options.type || (level === 'error' ? 'error' : 'info');
    if (options.toast !== false) toast(`${message}${errorReference(initialCode)}`, type);
    log(name, err, options.extra || {}, { level }).then(record => {
      const errorCode = record?.errorCode;
      if (options.toast !== false && errorCode && errorCode !== initialCode) {
        toast(`${message}${errorReference(errorCode)} Check Settings > Data > System & Error Logs.`, type);
      }
    });
  }

  async function run(name, fn, options = {}) {
    try {
      return await fn();
    } catch (err) {
      capture(name, err, options);
      if (options.rethrow) throw err;
      return options.fallback;
    }
  }

  async function action(name, target, fn, options = {}) {
    if (target?._igsPending) return;
    const buttons = target
      ? (target.matches?.('button') ? [target] : Array.from(target.querySelectorAll('button[type="submit"], button:not([type])')))
      : [];
    const previous = buttons.map(button => button.disabled);
    if (target) target._igsPending = true;
    buttons.forEach(button => { button.disabled = true; });
    try { return await run(name, fn, options); }
    finally {
      if (target) target._igsPending = false;
      buttons.forEach((button, index) => { button.disabled = previous[index]; });
    }
  }

  function wrap(name, fn, options = {}) {
    if (typeof fn !== 'function') return fn;
    if (fn[WRAPPED]) return fn;
    const wrapped = function (...args) {
      try {
        const result = fn.apply(this, args);
        if (result && typeof result.then === 'function') {
          return result.catch((err) => {
            capture(name, err, options);
            if (options.rethrow) throw err;
          });
        }
        return result;
      } catch (err) {
        capture(name, err, options);
        if (options.rethrow) throw err;
      }
    };
    wrapped[WRAPPED] = true;
    return wrapped;
  }

  function installEventBoundary() {
    if (EventTarget.prototype._igsDiagnosticsPatched) return;
    const originalAdd = EventTarget.prototype.addEventListener;
    const originalRemove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (!listener || (typeof listener !== 'function' && typeof listener.handleEvent !== 'function')) {
        return originalAdd.call(this, type, listener, options);
      }
      let byType = listenerMap.get(listener);
      if (!byType) {
        byType = new Map();
        listenerMap.set(listener, byType);
      }
      const key = String(type);
      let wrapped = byType.get(key);
      if (!wrapped) {
        if (typeof listener === 'function') {
          wrapped = wrap(`event:${type}`, listener, {
            message: 'Action failed. Check Settings > Data > System & Error Logs.',
          });
        } else {
          const wrappedHandleEvent = wrap(`event:${type}`, function (event) {
            return listener.handleEvent.call(listener, event);
          }, {
            message: 'Action failed. Check Settings > Data > System & Error Logs.',
          });
          wrapped = { handleEvent: wrappedHandleEvent };
        }
        byType.set(key, wrapped);
      }
      return originalAdd.call(this, type, wrapped, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      if (!listener || (typeof listener !== 'function' && typeof listener.handleEvent !== 'function')) {
        return originalRemove.call(this, type, listener, options);
      }
      const wrapped = listenerMap.get(listener)?.get(String(type));
      return originalRemove.call(this, type, wrapped || listener, options);
    };
    EventTarget.prototype._igsDiagnosticsPatched = true;
  }

  window.IGSDiagnostics = {
    capture,
    action,
    installEventBoundary,
    log,
    run,
    safeMessage,
    errorReference,
    toast,
    wrap,
  };

  window.addEventListener('error', event => {
    log('window:error', event.error || new Error(event.message || 'Resource failed to load'));
  });
  window.addEventListener('unhandledrejection', event => {
    capture('window:unhandled-rejection', event.reason);
  });

  installEventBoundary();
})();
