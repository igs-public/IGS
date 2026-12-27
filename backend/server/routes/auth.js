'use strict';
const express = require('express');
const bcrypt  = require('bcryptjs');
const { publicUser } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');
const { refreshSessionUser, getIdleTimeoutMinutes } = require('../middleware/requireAuth');
const { createLoginRateLimiter } = require('../auth/login-rate-limit');
const { ensureCsrfToken } = require('../middleware/csrf');
const { requiresBootstrapToken, authorizeBootstrap } = require('../auth/bootstrap');

const loginRateLimiter = createLoginRateLimiter();
const DUMMY_PASSWORD_HASH = '$2b$12$LQv3c1yqBwK0MFqI1Mxn5OP31OPuNsj1dyAQ5XMYsrfuYzxqppSxW';

function startAuthenticatedSession(req, user) {
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.user = publicUser(user);
  req.session.lastActivityAt = Date.now();
  req.session.idleTimeoutMinutes = getIdleTimeoutMinutes(req.app.locals.db);
  req.session.passwordFingerprint = require('crypto').createHash('sha256').update(String(user.password_hash || '')).digest('hex');
}

const router = express.Router();

async function getAccountCount(db) {
  const result = await db.query('SELECT COUNT(*) AS count FROM users');
  return Number(result.rows[0]?.count || 0);
}

// GET /api/auth/setup-status
router.get('/setup-status', async (req, res, next) => {
  try {
    const setupRequired = await getAccountCount(req.app.locals.db) === 0;
    res.json({ ok: true, setupRequired, bootstrapTokenRequired: setupRequired && requiresBootstrapToken(req),
      ...(setupRequired && req.app.locals.localSetup ? { localSetupFile: true } : {}) });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/setup — first-run admin creation, only while no users exist.
router.post('/setup', async (req, res, next) => {
  let sessionAttempted=false;
  try {
    const db = req.app.locals.db;
    if (await getAccountCount(db) !== 0) {
      return res.status(409).json({ error: 'Initial setup is already complete' });
    }
    authorizeBootstrap(req);
    const raw=req.body||{};
    if(typeof raw.username!=='string'||typeof raw.password!=='string'||!raw.username.trim()||!raw.password) {
      return res.status(400).json({error:'Username and password required'});
    }
    const username=raw.username.trim().toLowerCase(),password=raw.password;
    const suppliedName=raw.displayName??raw.display_name;
    if(username.length>80||/[\x00-\x1F\x7F]/.test(username))return res.status(400).json({error:'Use a username of at most 80 characters without control characters'});
    if(suppliedName!=null&&(typeof suppliedName!=='string'||suppliedName.trim().length>120||/[\x00-\x1F\x7F]/.test(suppliedName)))return res.status(400).json({error:'Use a display name of at most 120 characters without control characters'});
    const displayName=suppliedName?.trim()||username;
    if(password.length<8)return res.status(400).json({error:'Password must be at least 8 characters'});
    if(bcrypt.truncates(password))return res.status(400).json({error:'Password is too long (maximum 72 UTF-8 bytes)'});
    const hash = await bcrypt.hash(password, 12);
    const { rows } = db.transaction(() => {
      // Hashing yields; recheck under the write lock before creating the first account.
      if (Number(db.query('SELECT COUNT(*) AS count FROM users').rows[0].count) !== 0) {
        throw Object.assign(new Error('Initial setup is already complete'), { status: 409 });
      }
      return db.query(
        `INSERT INTO users (username, password_hash, display_name, role, permissions, active, updated_at)
         VALUES ($1, $2, $3, 'admin', $4, 1, NOW())
         RETURNING id, username, password_hash, display_name, role, permissions, active`,
        [username, hash, displayName, JSON.stringify(['*'])]
      );
    });
    req.app.locals.localSetup?.remove();
    delete req.app.locals.localSetup;
    const csrfToken = req.session.csrfToken;
    sessionAttempted=true;
    await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
    if (csrfToken) req.session.csrfToken = csrfToken;
    else ensureCsrfToken(req);
    startAuthenticatedSession(req, rows[0]);
    await db.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [rows[0].id]);
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    res.status(201).json({ ok: true, user: req.session.user, username: rows[0].username });
  } catch (err) {
    if(sessionAttempted){req.session=null;res.clearCookie('connect.sid');}
    if (/unique/i.test(err.message || '')) {
      return res.status(409).json({ error: 'Username already exists' });
    }
    next(err);
  }
});

function currentLoginUser(db,verified){
  const current=db.query('SELECT id,username,password_hash,display_name,role,permissions,active FROM users WHERE id=$1 AND deleted_at IS NULL',[verified.id]).rows[0];
  if(!current||current.password_hash!==verified.password_hash)throw Object.assign(new Error('Invalid credentials'),{status:401});
  if(current.active===0||current.active===false)throw Object.assign(new Error('User is inactive'),{status:403});
  return current;
}

// POST /api/auth/login
router.post('/login', async (req, res, next) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }
  let admission,sessionAttempted=false;
  try {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    // Reserve before any asynchronous lookup or real/dummy password work.
    admission = loginRateLimiter.acquire(clientIp, username);
    if (!admission.release) {
      res.setHeader('Retry-After', String(admission.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many sign-in attempts. Try again later.' });
    }
    const db = req.app.locals.db;
    const result = await db.query(
      `SELECT id, username, password_hash, display_name, role, permissions, active
       FROM users
       WHERE username = $1 AND deleted_at IS NULL`,
      [username.trim().toLowerCase()]
    );
    const user = result.rows[0];
    if (!user) {
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      loginRateLimiter.recordFailure(clientIp, username);
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid || user.active === 0 || user.active === false) {
      loginRateLimiter.recordFailure(clientIp, username);
      if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
      return res.status(403).json({ error: 'User is inactive' });
    }
    currentLoginUser(db,user);
    loginRateLimiter.clear(clientIp, username);
    const csrfToken = req.session.csrfToken;
    sessionAttempted=true;
    await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
    if (csrfToken) req.session.csrfToken = csrfToken;
    else ensureCsrfToken(req);
    const current=currentLoginUser(db,user);
    startAuthenticatedSession(req, current);
    db.query('UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    res.json({ ok: true, user: req.session.user, username: current.username });
  } catch (err) {
    if(sessionAttempted){req.session=null;res.clearCookie('connect.sid');}
    next(err);
  } finally {
    // Includes missing/inactive users, comparison/DB errors and session failures.
    // A disconnected request must not release while its password work still runs.
    admission?.release?.();
  }
});

// POST /api/auth/logout
router.post('/logout', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

// POST /api/auth/activity — only explicit foreground user interaction calls this.
router.post('/activity', async (req, res, next) => {
  if (isAuthDisabled()) return res.json({ ok: true, idleTimeoutMinutes: 5 });
  try {
    if (!await refreshSessionUser(req, { recordActivity: true })) {
      return res.status(401).json({ error: 'Session expired', reason: 'idle' });
    }
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    res.json({ ok: true, idleTimeoutMinutes: req.session.idleTimeoutMinutes });
  } catch (err) { next(err); }
});

// GET /api/auth/me — client calls this on page load to check session
// When the dev/test auth bypass is active, the server treats every request as authenticated.
router.get('/me', async (req, res, next) => {
  if (isAuthDisabled()) {
    return res.json({
      authenticated: true,
      username: 'admin',
      user: { id: 0, username: 'admin', displayName: 'Admin', role: 'admin', permissions: ['*'], active: true },
      disableAuth: true,
    });
  }
  try {
    if (await refreshSessionUser(req)) {
      return res.json({
        authenticated: true,
        username: req.session.username,
        user: req.session.user,
        idleTimeoutMinutes: req.session.idleTimeoutMinutes,
        lastActivityAt: req.session.lastActivityAt,
      });
    }
    res.json({ authenticated: false });
  } catch (err) { next(err); }
});

module.exports = router;
