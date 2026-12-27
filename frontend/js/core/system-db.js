/**
 * system-db.js
 * SQLite-backed diagnostics adapter.
 *
 * The old desktop build kept browser-only diagnostics locally. The app now
 * records diagnostics through the API so backups include them.
 */

(function () {
  'use strict';

  const STORE_SCOPES = {
    errorLog: '',
    syncEventLog: 'client:sync',
    perfLog: 'client:perf',
    serverLogs: '',
  };

  function clampLimit(limit) {
    return Math.max(1, Math.min(Number(limit) || 50, 500));
  }

  function normalizeDate(value) {
    if (!value) return '';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  const apiJson = (path, options) => window.IGSRequest.apiJson(path, options, { unwrap: false, emptyResponse: true });

  async function postClientLog(scope, level, message, detail = {}) {
    try {
      const result = await apiJson('/api/client-log', {
        method: 'POST',
        body: JSON.stringify({
          scope,
          level,
          message: String(message || '').slice(0, 300),
          detail,
        }),
      });
      return result.data || result;
    } catch (err) {
      console.warn('IGS diagnostics: failed to write client log', err);
      return null;
    }
  }

  function mapLogRow(row) {
    const detail = typeof row.detail === 'string'
      ? (() => {
          try { return JSON.parse(row.detail); } catch (_) { return row.detail; }
        })()
      : row.detail;
    const loggedAt = normalizeDate(row.created_at || row.loggedAt);
    return {
      ...row,
      detail,
      ...Object.fromEntries(['operation','durationMs','threshold','peerId','direction','recordCount','status'].filter(key=>detail&&typeof detail==='object'&&detail[key]!=null).map(key=>[key,detail[key]])),
      loggedAt,
      source: row.scope || row.source || '',
      msg: row.message || row.msg || '',
      errorCode: row.errorCode || (row.id ? String(row.id).padStart(6, '0') : ''),
      user: row.user_display_name || row.user_username || detail?.user?.displayName || detail?.user?.username || '—',
      page: row.page || detail?.page || detail?.extra?.page || '',
      action: row.action || detail?.action || detail?.extra?.action || detail?.source || '',
      requestId: row.request_id || detail?.requestId || detail?.extra?.requestId || '',
    };
  }

  async function getSystemLogEntries(storeName, limit = 50) {
    const boundedLimit = clampLimit(limit);
    const params = new URLSearchParams({ limit: String(boundedLimit) });
    const scope = STORE_SCOPES[storeName];
    if (scope) params.set('scope', scope);
    if (storeName === 'errorLog') params.set('level', 'error');
    if (storeName && scope === undefined) return [];

    const json=await apiJson(`/api/system/logs?${params.toString()}`);
    return (json.data||[]).map(mapLogRow);
  }

  async function logError(msg, source = '', stack = '', extra = {}) {
    return postClientLog('error', 'error', msg, { source, stack, extra });
  }

  async function getRecentErrors(days = 7) {
    const since = new Date();
    since.setDate(since.getDate() - Number(days || 7));
    const rows = await getSystemLogEntries('errorLog', 500);
    return rows.filter(row => row.loggedAt && new Date(row.loggedAt) >= since);
  }

  async function logSyncEvent(peerId, direction, recordCount, status) {
    await postClientLog('sync', 'info', direction, {
      peerId,
      direction,
      recordCount: Number(recordCount) || 0,
      status,
    });
  }

  async function logPerf(operation, durationMs, threshold = 200) {
    if (Number(durationMs) < Number(threshold)) return;
    await postClientLog('perf', 'warn', operation, {
      operation,
      durationMs: Number(durationMs) || 0,
      threshold: Number(threshold) || 0,
    });
  }

  async function archiveOldSystemEntries() {
    return 0;
  }

  async function getSystemSummary(){return (await apiJson('/api/system/summary')).data;}

  async function exportSystemLogsAsCSV(storeName) {
    const rows = await getSystemLogEntries(storeName, 500);
    if (!rows.length) return '';
    const keys = Array.from(rows.reduce((set, row) => {
      Object.keys(row).forEach(key => set.add(key));
      return set;
    }, new Set()));
    return [
      keys.join(','),
      ...rows.map(row => keys.map(key => JSON.stringify(row[key] ?? '')).join(',')),
    ].join('\n');
  }

  window.exportSystemLogsAsCSV = exportSystemLogsAsCSV;
  window.getSystemSummary = getSystemSummary;
  window.getSystemLogEntries = getSystemLogEntries;
  window.logError = logError;
  window.logSyncEvent = logSyncEvent;
  window.logPerf = logPerf;
  window.SystemDB = {
    logError,
    getRecentErrors,
    logSyncEvent,
    logPerf,
    archiveOldSystemEntries,
    getSystemSummary,
    getSystemLogEntries,
    exportSystemLogsAsCSV,
    clearAll: async () => 0,
  };
})();
