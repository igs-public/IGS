'use strict';

const startedAt = Date.now();
let requests = 0;
let errors = 0;
let durationMs = 0;

function enabled() {
  return /^(1|true|yes|on)$/i.test(String(process.env.IGS_METRICS_ENABLED || ''));
}

function observeHttp({ status, duration }) {
  requests++;
  durationMs += Number(duration) || 0;
  if (Number(status) >= 500) errors++;
}

function render({ activeApiWrites = 0, databaseReady = false } = {}) {
  return [
    '# HELP igs_api_requests_total Total API requests since process start.',
    '# TYPE igs_api_requests_total counter',
    `igs_api_requests_total ${requests}`,
    '# HELP igs_api_errors_total Total API responses with status 500 or higher.',
    '# TYPE igs_api_errors_total counter',
    `igs_api_errors_total ${errors}`,
    '# HELP igs_api_request_duration_milliseconds_total Total API request duration in milliseconds.',
    '# TYPE igs_api_request_duration_milliseconds_total counter',
    `igs_api_request_duration_milliseconds_total ${durationMs.toFixed(1)}`,
    '# HELP igs_api_active_writes Requests currently performing an API write.',
    '# TYPE igs_api_active_writes gauge',
    `igs_api_active_writes ${Number(activeApiWrites) || 0}`,
    '# HELP igs_database_ready Whether the SQLite database accepted a readiness query.',
    '# TYPE igs_database_ready gauge',
    `igs_database_ready ${databaseReady ? 1 : 0}`,
    '# HELP igs_process_uptime_seconds API process uptime in seconds.',
    '# TYPE igs_process_uptime_seconds gauge',
    `igs_process_uptime_seconds ${((Date.now() - startedAt) / 1000).toFixed(3)}`,
    '',
  ].join('\n');
}

module.exports = { enabled, observeHttp, render };
