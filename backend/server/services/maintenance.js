'use strict';

const fs = require('node:fs');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { createSqlitePool } = require('../db/sqlite/pool');

function storage(filename) {
  if (!filename || filename === ':memory:') return null;
  const disk = fs.statfsSync(filename);
  const bytes = file => fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
  return { database: bytes(filename), wal: bytes(filename + '-wal'), free: disk.bavail * disk.bsize };
}

// One maintenance job per API. Keep full scans and trial restores off the request thread.
let running = false;
async function maintenance(options) {
  if (running) throw Object.assign(new Error('A check is already running.'), { status: 409 });
  running = true;
  try {
    return await new Promise((resolve, reject) => {
      const worker = new Worker(__filename, { workerData: options });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Check stopped before completion.')));
    });
  } finally { running = false; }
}

if (!isMainThread && require.main === module) {
  if (workerData.archive) {
    require('./auto-backup').verify(workerData.archive, process.env.IGS_BACKUP_PASSWORD);
  } else {
    const db = createSqlitePool({ filename: workerData.filename, readOnly: true });
    try {
      if (db.query('SELECT * FROM pragma_integrity_check').rows[0]?.integrity_check !== 'ok' ||
          db.query('SELECT 1 FROM pragma_foreign_key_check LIMIT 1').rowCount) {
        throw new Error('SQLite consistency check failed.');
      }
    } finally { db.close(); }
  }
  parentPort.postMessage(true);
}

module.exports = { storage, maintenance };
