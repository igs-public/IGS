'use strict';

const { publicUser } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');
const crypto = require('node:crypto');
const { parsePermissions, hasPermission } = require('../auth/permissions');

const DEFAULT_IDLE_MINUTES = 5;
const MIN_IDLE_MINUTES = 1;
const MAX_IDLE_MINUTES = 120;

function getIdleTimeoutMinutes(db) {
  const row = db.query('SELECT value FROM settings WHERE key=$1', ['idleTimeoutMinutes']).rows[0];
  const value = Number(row?.value);
  return Number.isFinite(value) ? Math.min(MAX_IDLE_MINUTES, Math.max(MIN_IDLE_MINUTES, Math.round(value))) : DEFAULT_IDLE_MINUTES;
}

async function destroySession(req) {
  await new Promise((resolve, reject) => req.session.destroy(err => err ? reject(err) : resolve()));
}

async function refreshSessionUser(req, options = {}) {
  if (!req.session?.userId) return false;
  const now = Date.now();
  const idleTimeoutMinutes = getIdleTimeoutMinutes(req.app.locals.db);
  const lastActivityAt = Number(req.session.lastActivityAt || 0);
  if (!lastActivityAt || now - lastActivityAt >= idleTimeoutMinutes * 60000) {
    await destroySession(req);
    return false;
  }
  const { rows } = await req.app.locals.db.query(
    'SELECT id, username, display_name, role, permissions, active, password_hash FROM users WHERE id = $1 AND deleted_at IS NULL',
    [req.session.userId]
  );
  const user = rows[0];
  if (!user || user.active === 0 || user.active === false) {
    await destroySession(req);
    return false;
  }
  const fingerprint = crypto.createHash('sha256').update(String(user.password_hash || '')).digest('hex');
  if (typeof req.session.passwordFingerprint!=='string' || !/^[a-f0-9]{64}$/.test(req.session.passwordFingerprint) || !crypto.timingSafeEqual(Buffer.from(req.session.passwordFingerprint), Buffer.from(fingerprint))) {
    await destroySession(req);
    return false;
  }
  // Authorization must reflect account changes, not the login-time snapshot.
  req.session.user = publicUser(user);
  req.session.username = user.username;
  if (options.recordActivity) req.session.lastActivityAt = now;
  req.session.idleTimeoutMinutes = idleTimeoutMinutes;
  return true;
}

async function authenticateBearerToken(req) {
  const match = String(req.get('authorization') || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const tokenHash = crypto.createHash('sha256').update(match[1]).digest('hex');
  const { rows } = await req.app.locals.db.query(
    `SELECT api_tokens.id AS token_id, api_tokens.name AS token_name, api_tokens.permissions AS token_permissions,
            api_tokens.site_id AS token_site_id, users.id, users.username, users.display_name, users.role,
            users.permissions, users.active
       FROM api_tokens JOIN users ON users.id = api_tokens.user_id
      WHERE api_tokens.token_hash = $1 AND api_tokens.revoked_at IS NULL
        AND (api_tokens.expires_at IS NULL OR api_tokens.expires_at > NOW())
        AND users.active = 1 AND users.deleted_at IS NULL`,
    [tokenHash]
  );
  const row = rows[0];
  if (!row) return false;
  const requested = parsePermissions(row.token_permissions);
  const effective = requested.filter(permission => permission === 'inventory.receive'
    ? hasPermission(row, 'stock.receive') : hasPermission(row, permission));
  if (!effective.length) return false;
  req.authUser = publicUser({ ...row, permissions: effective });
  req.authUserId = row.id;
  req.apiToken = { id: row.token_id, name: row.token_name, siteId: row.token_site_id };
  await req.app.locals.db.query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1', [row.token_id]);
  return true;
}

module.exports = async function requireAuth(req, res, next) {
  // ── Dev/test bypass: ignored in NODE_ENV=production ──
  if (isAuthDisabled()) return next();

  try {
    const hasBearer = /^Bearer\s+\S+$/i.test(req.get('authorization') || '');
    if (await authenticateBearerToken(req)) return next();
    if (hasBearer) return res.status(401).json({ error: 'Invalid API token' });
    if (await refreshSessionUser(req)) return next();
    // API requests get JSON; protected HTML requests redirect to login.
    if (req.originalUrl && req.originalUrl.startsWith('/api/')) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    res.redirect('/login.html');
  } catch (err) { next(err); }
};

module.exports.refreshSessionUser = refreshSessionUser;
module.exports.getIdleTimeoutMinutes = getIdleTimeoutMinutes;
module.exports.authenticateBearerToken = authenticateBearerToken;
