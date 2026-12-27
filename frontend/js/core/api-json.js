'use strict';

window.IGSRequest = (() => {
async function apiJson(path, options = {}, { retryTransport = false, unwrap = true, emptyResponse = false } = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const requestOptions = {
    credentials: 'include',
    cache: 'no-store',
    ...options,
    headers: {
      ...(typeof FormData !== 'undefined' && options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {}),
    },
  };
  let res, json, requestId, retried = false;
  // Fetch and response-body reads report network failures as TypeError. Only
  // replay-safe writes may opt in: the server may already have committed.
  const canRetry = error => retryTransport && !retried && error?.name === 'TypeError';
  const waitForRetry = async () => { retried = true; await new Promise(resolve => setTimeout(resolve, 150)); };
  while (true) {
    try { res = await fetch(path, requestOptions); }
    catch (error) {
      if (!canRetry(error)) throw error;
      await waitForRetry();
      continue;
    }
    requestId = res.headers?.get?.('X-Request-ID') || '';
    try { json = emptyResponse ? JSON.parse((await res.text()) || '{}') : await res.json(); break; }
    catch (error) {
      if (res.ok && canRetry(error)) { await waitForRetry(); continue; }
      if (retryTransport && res.ok && (error?.name === 'TypeError' || error?.name === 'AbortError')) throw error;
      const err = new Error(`Invalid server response (${res.status})`);
      err.status = res.status;
      err.method = method;
      err.path = path;
      err.requestId = requestId;
      throw err;
    }
  }
  if (!res.ok || json.ok === false) {
    const err = new Error(json.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.method = method;
    err.path = path;
    err.requestId = json.requestId || requestId;
    err.errorCode = json.errorCode || '';
    err.errors = json.errors;
    throw err;
  }
  return unwrap ? (json.data ?? json) : json;
}

return { apiJson };
})();
