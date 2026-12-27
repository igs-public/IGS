'use strict';

const DEFAULT_SLOW_MS = 100;

function isEnabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.IGS_PERF_LOG || ''));
}

function slowThresholdMs() {
  const value = Number(process.env.IGS_PERF_SLOW_MS);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SLOW_MS;
}

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function durationMs(startMs) {
  return Number((nowMs() - startMs).toFixed(1));
}

function operationFromSql(sql = '') {
  const match = String(sql).trim().match(/^([a-z]+)/i);
  return match ? match[1].toUpperCase() : 'SQL';
}

function compactSql(sql = '') {
  return String(sql).replace(/\s+/g, ' ').trim().slice(0, 180);
}

function shouldLog(duration, failed = false) {
  return isEnabled();
}

function write(event) {
  console.log(`[perf] ${JSON.stringify(event)}`);
}

function logRequest(event) {
  if (!shouldLog(event.durationMs, event.status >= 500)) return;
  write({ type: 'http', ...event });
}

function logQuery(event) {
  if (!shouldLog(event.durationMs, Boolean(event.error))) return;
  write({ type: 'sqlite', ...event });
}

module.exports = {
  compactSql,
  durationMs,
  isEnabled,
  logQuery,
  logRequest,
  nowMs,
  operationFromSql,
  shouldLog,
  slowThresholdMs,
};
