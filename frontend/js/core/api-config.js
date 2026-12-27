/*
 * Allows a deployed frontend to use either its own /api proxy or an explicitly
 * configured API origin. Office and phone pages keep using the same
 * local origin by default.
 */
(function () {
  'use strict';

  const metaOrigin = document.querySelector('meta[name="igs-api-origin"]')?.content || '';
  const apiOrigin = metaOrigin.replace(/\/$/, '');
  const nativeFetch = window.fetch.bind(window);
  const csrfStorageKey = 'igs.csrf-token';
  let csrfToken = '';
  try { csrfToken = window.sessionStorage?.getItem(csrfStorageKey) || ''; } catch (_) {}

  function apiUrl(resource) {
    if (typeof resource !== 'string' || (resource !== '/api' && !resource.startsWith('/api/'))) return resource;
    return apiOrigin ? `${apiOrigin}${resource}` : resource;
  }

  function isApiResource(resource) {
    return typeof resource === 'string' && (resource === '/api' || resource.startsWith('/api/'));
  }

  function isWrite(options = {}) {
    return !['GET', 'HEAD', 'OPTIONS'].includes(String(options.method || 'GET').toUpperCase());
  }

  function rememberCsrfToken(token) {
    if (!token) return;
    csrfToken = token;
    try { window.sessionStorage?.setItem(csrfStorageKey, token); } catch (_) {}
  }

  function clearCsrfToken() {
    csrfToken = '';
    try { window.sessionStorage?.removeItem(csrfStorageKey); } catch (_) {}
  }

  async function ensureCsrfToken(options = {}) {
    if (csrfToken) return csrfToken;
    const response = await nativeFetch(apiUrl('/api/auth/csrf'), { credentials: 'include', cache: 'no-store', ...(options.signal ? {signal:options.signal} : {}) });
    const json = await response.json();
    if (!response.ok || !json?.data?.token) throw new Error('Could not establish a secure API session');
    rememberCsrfToken(json.data.token);
    return csrfToken;
  }

  window.IGSApi = { apiOrigin, apiUrl, ensureCsrfToken, clearCsrfToken };
  window.fetch = async function (resource, options = {}) {
    if (!isApiResource(resource)) return nativeFetch(resource, options);
    const requestOptions = { ...options, credentials: 'include' };
    if (isWrite(requestOptions)) {
      const headers = new Headers(requestOptions.headers || {});
      headers.set('X-CSRF-Token', await ensureCsrfToken());
      requestOptions.headers = headers;
    }
    return nativeFetch(apiUrl(resource), requestOptions);
  };
}());
