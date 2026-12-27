// js/auth-check.js
// Exposes an authentication gate before protected data consumers start.
// When the server returns disableAuth:true, no redirect is ever performed.

(function () {
  'use strict';

  // Already on login page — never redirect from here.
  if (window.location.pathname === '/login.html') return;

  const authState = window.IGSAuth || {};
  authState.user = authState.user || null;
  authState.disableAuth = false;
  authState.hasPermission = function (permission) {
    if (!permission || authState.disableAuth) return true;
    const list = authState.user?.permissions || [];
    return list.includes('*') || list.includes(permission);
  };
  authState.hasAnyPermission = function (permissions) {
    return (permissions || []).some(permission => authState.hasPermission(permission));
  };

  function runCheck() {
    return fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) return { authenticated: false };
        return res.json();
      })
      .then(function (data) {
        authState.disableAuth = !!data.disableAuth;
        authState.user = data.user || null;
        authState.idleTimeoutMinutes = data.idleTimeoutMinutes;
        authState.lastActivityAt = data.lastActivityAt;
        // Auth is disabled server-side — always allow access.
        if (data.disableAuth || data.authenticated) return true;
        if (!data.authenticated) {
          const phone = window.location.pathname === '/phone.html' || new URLSearchParams(window.location.search).has('phone');
          window.location.href = phone ? '/login.html?phone=1' : '/login.html';
        }
        return false;
      })
      .catch(function () {
        // Server-only app: without the local server, pages cannot read SQLite.
        console.warn('IGS: Server unreachable, redirecting to login');
        const phone = window.location.pathname === '/phone.html' || new URLSearchParams(window.location.search).has('phone');
        window.location.href = phone ? '/login.html?phone=1' : '/login.html';
        return false;
      });
  }

  authState.ready = authState.ready || runCheck();
  window.IGSAuth = authState;
}());
