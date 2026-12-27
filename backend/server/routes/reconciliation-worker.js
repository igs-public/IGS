'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { gzipSync } = require('node:zlib');
const { createSqlitePool } = require('../db/sqlite/pool');
const { reconciliationReport } = require('./reconciliation-report');

let db;
let message;
try {
  db = createSqlitePool({ filename: workerData.filename });
  const data = reconciliationReport(db, workerData.siteId, workerData.query);
  const body = JSON.stringify({ ok: true, data });
  message = workerData.gzip && Buffer.byteLength(body) >= 65536
    ? { body: gzipSync(body), encoding: 'gzip' }
    : { body };
} catch (error) {
  message = { error: error.message, status: error.status };
} finally {
  db?.close();
}
parentPort.postMessage(message);
