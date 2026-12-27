'use strict';

const express = require('express');
const path = require('node:path');
const { exportRecovery, restoreRecovery, exportRecoveryArchive, restoreRecoveryArchive } = require('../services/recovery');
const { hasPermission } = require('../auth/permissions');
const router = express.Router();

// Recovery includes password hashes and can replace all accounts; require wildcard access.
function authorize(req, res, next) {
  try {
    const user = req.app.locals.db.query('SELECT * FROM users WHERE id=$1', [req.session?.userId]).rows[0];
    if (!user || !user.active || user.deleted_at || !hasPermission(user, '*')) return res.status(403).json({ error: 'Full administrator permission required' });
    next();
  } catch (err) { next(err); }
}
router.use(authorize);

function dataDir(req) {
  return process.env.IGS_DATA_DIR || path.dirname(req.app.locals.db.filename);
}

const { archives } = require('../services/auto-backup');
const { maintenance } = require('../services/maintenance');

router.get('/scheduled', (req, res) => {
  const directory = process.env.IGS_AUTO_BACKUP_DIR;
  const files = directory && require('node:fs').existsSync(directory) ? archives(directory) : [];
  res.set('Cache-Control', 'no-store').json({ ok: true, data: files });
});

router.param('archive', (req, res, next, name) => {
  const directory = process.env.IGS_AUTO_BACKUP_DIR;
  if (!directory || !archives(directory).includes(name)) return res.sendStatus(404);
  req.archivePath = path.join(directory, name);
  next();
});

router.get('/scheduled/:archive', (req, res) => {
  res.set('Cache-Control', 'no-store').download(req.archivePath);
});

router.post('/scheduled/:archive/verify', async (req, res, next) => {
  try {
    await maintenance({ archive: req.archivePath });
    res.json({ ok: true });
  } catch (err) {
    if (err.status === 409) return next(err);
    res.status(422).json({ error: 'Trial restore failed. Check the archive and configured password.' });
  }
});

router.post('/check', async (req, res, next) => {
  try {
    const db = req.app.locals.db;
    await maintenance({ filename: db.filename });
    db.exec('PRAGMA optimize');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.get('/', (req, res, next) => {
  try { res.json({ ok: true, data: exportRecovery(req.app.locals.db, dataDir(req)) }); }
  catch (err) { next(err); }
});

router.post('/archive', express.json({ limit: '4kb' }), (req, res, next) => {
  try {
    const archive = exportRecoveryArchive(req.app.locals.db, dataDir(req), req.body?.password);
    res.set({ 'Content-Type': 'application/vnd.igs.recovery+gzip', 'Content-Disposition': `attachment; filename=igs-recovery-${new Date().toISOString().slice(0, 10)}.igsbackup` });
    res.send(archive);
  } catch (err) { next(err); }
});

router.post('/restore', express.json({ limit: '200mb' }), authorize, (req, res, next) => {
  try {
    if (req.app.locals.activeApiWrites) return res.status(409).json({ error: 'Other writes are in progress. Retry recovery when other clients are idle.' });
    const result = restoreRecovery(req.app.locals.db, dataDir(req), req.body);
    // Do not let express-session save the pre-restore identity on response completion.
    req.session = null;
    res.clearCookie('connect.sid');
    res.json({ ok: true, data: result });
  } catch (err) { next(err); }
});

router.post('/restore-archive', express.raw({ type: ['application/octet-stream', 'application/gzip', 'application/vnd.igs.recovery+gzip'], limit: '200mb' }), authorize, (req, res, next) => {
  try {
    if (req.app.locals.activeApiWrites) return res.status(409).json({ error: 'Other writes are in progress. Retry recovery when other clients are idle.' });
    const password = req.get('X-IGS-Backup-Password');
    const result = restoreRecoveryArchive(req.app.locals.db, dataDir(req), req.body, password);
    req.session = null;
    res.clearCookie('connect.sid');
    res.json({ ok: true, data: result });
  } catch (err) { next(err); }
});

module.exports = router;
