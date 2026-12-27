/**
 * router.js — IGS SPA Hash Router
 *
 * Listens to hashchange.
 * Maps hash → init function defined by each page module.
 * Navigation uses window.location.hash or <a href="#inventory">.
 *
 * Page modules define: window.IGS_PAGES['dashboard'] = { init }
 * router.js calls init(mainEl) whenever the hash changes to that page.
 *
 * Rendering waits for authentication and active site selection.
 */

'use strict';

(function () {
  const ROUTES = {
    '':              'dashboard',
    'dashboard':     'dashboard',
    'inventory':     'inventory',
    'scan':          'scan',
    'receive':       'scan',
    'count':         'scan',
    'discard-entry': 'scan',
    'discards':      'discards',
    'consumption':   'consumption',
    'reports':       'reports',
    'activity':      'activity',
    'settings':      'settings',
    'print':         'print',
    'map':           'map',
    'import':        'invoices',
    'invoices':      'invoices',
    'pos-import':    'reconciliation',
    'reconciliation':'reconciliation',
    'orders':        'orders',
  };

  function currentHash() {
    return window.location.hash.replace(/^#\/?/, '').split('?')[0];
  }

  let renderVersion = 0;

  async function render() {
    const version = ++renderVersion;
    if (!await window.IGSAuth.ready) return;
    if (version !== renderVersion) return;
    const hash    = currentHash();
    const pageKey = window.IGSStock?.routes[hash] || ROUTES[hash] || 'dashboard';
    const page    = window.IGS_PAGES && window.IGS_PAGES[pageKey];
    let main    = document.getElementById('main-content');
    document.querySelectorAll('.page-loading').forEach(el => el.remove());

    if (typeof main._pageCleanup === 'function') {
      main._pageCleanup();
      main._pageCleanup = null;
    }

    if (window.IGSPageAccess && !window.IGSPageAccess.canAccessPage(pageKey)) {
      const nextHash = window.IGSPageAccess.firstAllowedHash();
      if (nextHash && window.location.hash !== nextHash) {
        window.location.hash = nextHash;
        return;
      }
      main.innerHTML = '<div style="padding:40px;text-align:center;color:#6b7280">No pages are enabled for this account. Ask an admin to update your page permissions.</div>';
      return;
    }

    if (!page || typeof page.init !== 'function') {
      main.innerHTML = `<div style="padding:40px;text-align:center;color:#6b7280">Page not found: #${hash}</div>`;
      return;
    }

    document.querySelectorAll('[data-nav-key]').forEach(el => {
      el.classList.toggle('active', el.dataset.navKey === pageKey);
    });

    // Give each navigation its own container so late loads cannot replace the active page.
    const nextMain = main.cloneNode(false);
    main.replaceWith(nextMain);
    main = nextMain;
    main.classList.add('page-pending');
    main.setAttribute('aria-busy', 'true');
    const loading = document.createElement('div');
    loading.className = 'page-loading';
    loading.hidden = true;
    loading.setAttribute('role', 'status');
    loading.innerHTML = '<span class="igs-loader" aria-hidden="true"></span><span>Loading...</span>';
    main.after(loading);
    const spinnerTimer = setTimeout(() => { loading.hidden = false; }, 150);
    let timeoutTimer;
    let initCancelled = false;
    const revealPage = () => {
      clearTimeout(spinnerTimer);
      clearTimeout(timeoutTimer);
      loading.remove();
      main.classList.remove('page-pending');
      main.removeAttribute('aria-busy');
    };
    try {
      const timeout = new Promise((_, reject) => {
        timeoutTimer = setTimeout(() => reject(new Error('Page loading timed out. Please retry.')), 30000);
      });
      await Promise.race([
        Promise.resolve(window.IGSSite?.ready).then(() => {
          if (!initCancelled && version === renderVersion) return page.init(main, revealPage);
        }),
        timeout,
      ]);
      if (version !== renderVersion && typeof main._pageCleanup === 'function') {
        main._pageCleanup();
        main._pageCleanup = null;
      }
    } catch (err) {
      if (version !== renderVersion) return;
      if (window.IGSDiagnostics) {
        window.IGSDiagnostics.capture(`page:${pageKey}:init`, err, {
          message: `Could not load ${pageKey}.`,
          extra: { hash, pageKey },
        });
      } else if (typeof window.logError === 'function') {
        window.logError(err?.message || String(err), `page:${pageKey}:init`, err?.stack || '', { hash, pageKey });
      }
      if (typeof main._pageCleanup === 'function') main._pageCleanup();
      // Detach the failed container before retrying or displaying the error.
      const errorMain = main.cloneNode(false);
      main.replaceWith(errorMain);
      main = errorMain;
      const error = document.createElement('div');
      error.className = 'page-load-error';
      error.setAttribute('role', 'alert');
      const message = document.createElement('p');
      message.textContent = 'Could not load this page. ' + (err?.message || 'Please retry.');
      const retry = document.createElement('button');
      retry.className = 'btn btn-primary';
      retry.textContent = 'Retry';
      retry.addEventListener('click', render);
      error.append(message, retry);
      main.append(error);
    } finally {
      initCancelled = true;
      revealPage();
    }
  }

  // Re-render the currently active page (called after background pull)
  window._rerenderCurrentPage = function () {
    render().catch(err => {
      if (window.IGSDiagnostics?.capture) {
        window.IGSDiagnostics.capture('router:rerender', err, { message: 'Page refresh failed.' });
      } else if (typeof window.logError === 'function') {
        window.logError(err?.message || String(err), 'router:rerender', err?.stack || '', {});
      }
    });
  };

  // Hash changes always render immediately (user navigated — data already fresh)
  window.addEventListener('hashchange', render);
  window.addEventListener('igs-site-change', () => {
    render().catch(err => window.IGSDiagnostics?.capture('router:site-change', err, { toast: false }));
  });

  window.addEventListener('load', render);
})();
