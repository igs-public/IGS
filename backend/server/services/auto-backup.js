'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, workerData } = require('node:worker_threads');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');
const { exportRecoveryArchive, restoreRecoveryArchive } = require('./recovery');

const archiveName = /^igs-auto-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.igsbackup$/;
const day = 86400000;

function archives(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && archiveName.test(entry.name))
    .map(entry => entry.name).sort().reverse();
}

function verify(file, password) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-restore-'));
  let db;
  try {
    db = createSqlitePool({ filename: path.join(scratch, 'verify.sqlite') });
    initializeSqliteDatabase(db);
    restoreRecoveryArchive(db, scratch, fs.readFileSync(file), password);
    if (db.query('SELECT * FROM pragma_integrity_check').rows[0]?.integrity_check !== 'ok') {
      throw new Error('Restored SQLite integrity check failed');
    }
  } finally {
    db?.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function backup({ filename, dataDir, directory, keep, password }, now = new Date()) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('Invalid backup retention count');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const name = 'igs-auto-' + now.toISOString().replace(/[:.]/g, '-') + '.igsbackup';
  const target = path.join(directory, name);
  const pending = target + '.partial';
  const source = createSqlitePool({ filename, readOnly: true });
  try {
    const bytes = exportRecoveryArchive(source, dataDir, password);
    fs.writeFileSync(pending, bytes, { flag: 'wx', mode: 0o600, flush: true });
    verify(pending, password);
    fs.renameSync(pending, target);
  } finally {
    source.close();
    fs.rmSync(pending, { force: true });
  }
  // Never prune manual exports, partial files or older copies after a failed restore.
  for (const old of archives(directory).filter(file => file !== name).slice(keep - 1)) {
    fs.unlinkSync(path.join(directory, old));
  }
  return name;
}

function startBackups(db, env = process.env) {
  const directory = env.IGS_AUTO_BACKUP_DIR;
  const password = env.IGS_BACKUP_PASSWORD;
  if (!directory || !password) {
    if (directory) console.warn('[backup] Automatic backups disabled. Set IGS_BACKUP_PASSWORD to enable.');
    return;
  }
  const keep = Number(env.IGS_BACKUP_KEEP || 7);
  if (!Number.isSafeInteger(keep) || keep < 1 || !/^[!-~]{12,256}$/.test(password)) {
    throw new Error('Set IGS_BACKUP_KEEP to a positive integer and IGS_BACKUP_PASSWORD to 12–256 printable ASCII characters without spaces');
  }
  const dataDir = env.IGS_DATA_DIR || path.dirname(db.filename);
  const options = { filename: db.filename, dataDir, directory, password, keep };
  const status = { enabled: true, running: false, failed: false };
  let next = 0;
  function check() {
    if (status.running || Date.now() < next) return;
    try {
      if (!db.query('SELECT 1 FROM users LIMIT 1').rowCount) return;
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const latest = archives(directory)[0];
      if (latest) {
        const time = fs.statSync(path.join(directory, latest)).mtimeMs;
        status.createdAt = new Date(time).toISOString();
        if (time <= Date.now() && time + day > Date.now()) {
          next = time + day;
          return;
        }
      }
      // Compression and the restore drill must not block requests on the API thread.
      const worker = new Worker(__filename, { workerData: options });
      status.running = true;
      worker.on('error', err => console.error('[backup] Verification or export failed:', err.message));
      worker.on('exit', code => {
        status.running = false;
        status.failed = code !== 0;
        if (!code) status.createdAt = new Date().toISOString();
        next = Date.now() + (code ? 300000 : day);
      });
    } catch (err) {
      status.failed = true;
      console.error('[backup] Cannot schedule backup:', err.message);
      next = Date.now() + 300000;
    }
  }
  check();
  const timer = setInterval(check, 60000);
  timer.unref();
  return status;
}

if (!isMainThread && require.main === module) {
  console.log('[backup] Verified', backup(workerData));
}

module.exports = { backup, startBackups, archives, verify };
