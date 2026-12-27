'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const pool = require('../db/pool');
const crypto = require('node:crypto');
const { ROLE_PERMISSIONS, parsePermissions, permissionsForUser, publicUser, hasPermission } = require('../auth/permissions');
const { getIdleTimeoutMinutes } = require('../middleware/requireAuth');
const { isAuthDisabled } = require('../auth/runtime');

const router = express.Router();

function revokeUserCredentials(db, id) {
  db.query('UPDATE api_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
  // JSON1 is available in the bundled SQLite runtime. Removing sessions makes revocation immediate.
  db.query("DELETE FROM session WHERE json_extract(sess, '$.userId') = $1", [id]);
}

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeRole(value) {
  return Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, value) ? value : 'worker';
}

function normalizePermissionsForRole(role, value) {
  if (Object.prototype.hasOwnProperty.call(value || {}, 'permissions')) {
    return parsePermissions(value.permissions);
  }
  return [...(ROLE_PERMISSIONS[role] || [])];
}

// SQLite queries are synchronous. Keep this refresh, final authorization and the
// mutation in one non-yielding segment after bcrypt; request snapshots are stale.
function refreshMutationActor(req) {
  if (isAuthDisabled()) return;
  function unauthenticated() {
    // Do not let express-session save an in-flight copy of a deleted session.
    req.session = null;
    const err = new Error('Not authenticated');
    err.status = 401;
    throw err;
  }
  const bearer = String(req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  let actor;
  if (bearer) {
    const tokenHash = crypto.createHash('sha256').update(bearer[1]).digest('hex');
    const row = pool.query(
      `SELECT users.*, api_tokens.permissions AS token_permissions
       FROM api_tokens JOIN users ON users.id = api_tokens.user_id
       WHERE api_tokens.token_hash=$1 AND api_tokens.revoked_at IS NULL
         AND (api_tokens.expires_at IS NULL OR api_tokens.expires_at > NOW())
         AND users.active=1 AND users.deleted_at IS NULL`, [tokenHash]
    ).rows[0];
    if (!row || row.id !== req.authUserId) unauthenticated();
    const effective = parsePermissions(row.token_permissions).filter(permission => permission === 'inventory.receive'
      ? hasPermission(row, 'stock.receive') : hasPermission(row, permission));
    if (!effective.length) unauthenticated();
    actor = publicUser({ ...row, permissions: effective });
    req.authUser = actor;
  } else {
    const stored = pool.query('SELECT sess, expire FROM session WHERE sid=$1', [req.sessionID]).rows[0];
    const session = stored?.sess;
    if (!session?.userId || session.userId !== req.session?.userId ||
        new Date(stored.expire).getTime() <= Date.now() || !session.lastActivityAt ||
        Date.now() - Number(session.lastActivityAt) >= getIdleTimeoutMinutes(pool) * 60000) unauthenticated();
    const user = pool.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL', [session.userId]).rows[0];
    if (!user || user.active === 0 || user.active === false) unauthenticated();
    const fingerprint = crypto.createHash('sha256').update(String(user.password_hash || '')).digest('hex');
    if (session.passwordFingerprint !== fingerprint || req.session.passwordFingerprint !== fingerprint) unauthenticated();
    actor = publicUser(user);
    req.session.user = actor;
  }
  if (!hasPermission(actor, 'users.manage')) {
    const err = new Error('Missing permission: users.manage');
    err.status = 403;
    throw err;
  }
}

// Match runtime permissions exactly: role labels and token-only aliases confer no extra rights.
function assertDelegablePermissions(req, permissions) {
  if (isAuthDisabled()) return;
  const held = permissionsForUser(req.authUser || req.session?.user);
  if (held.includes('*')) return;
  if (permissions.some(permission => permission === '*' || !held.includes(permission))) {
    const err = new Error('Cannot manage permissions beyond your own');
    err.status = 403;
    throw err;
  }
}

function assertManageableUser(req, id) {
  const { rows } = pool.query(
    'SELECT role, permissions FROM users WHERE id = $1 AND deleted_at IS NULL', [id]
  );
  if (rows[0]) assertDelegablePermissions(req, permissionsForUser(rows[0]));
}

function isActiveFullAdmin(user) {
  return !!user && user.active !== 0 && user.active !== false && !user.deleted_at &&
    parsePermissions(user.permissions).includes('*');
}

function activeFullAdminCount(exceptId = null) {
  const params = [];
  let sql = `SELECT id, permissions, active, deleted_at FROM users
             WHERE active = 1 AND deleted_at IS NULL`;
  if (exceptId != null) {
    params.push(exceptId);
    sql += ` AND id <> $${params.length}`;
  }
  const { rows } = pool.query(sql, params);
  return rows.filter(isActiveFullAdmin).length;
}

function assertKeepsFullAdmin(id, nextActive, nextPermissions) {
  const { rows } = pool.query(
    'SELECT id, permissions, active, deleted_at FROM users WHERE id = $1 AND deleted_at IS NULL',
    [id]
  );
  const existing = rows[0];
  if (!existing) return;
  const nextUser = { ...existing, active: nextActive, permissions: JSON.stringify(nextPermissions) };
  if (isActiveFullAdmin(existing) && !isActiveFullAdmin(nextUser) && activeFullAdminCount(id) === 0) {
    const err = new Error('Cannot remove the last active full administrator');
    err.status = 400;
    throw err;
  }
}

router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, display_name, role, permissions, active, last_login_at, created_at, updated_at
       FROM users
       WHERE deleted_at IS NULL
       ORDER BY username ASC`
    );
    res.json({
      ok: true,
      roles: ROLE_PERMISSIONS,
      data: rows.map(row => ({
        ...publicUser(row),
        permissions: parsePermissions(row.permissions),
        roleDefaults: ROLE_PERMISSIONS[row.role] || [],
        lastLoginAt: row.last_login_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  const username = normalizeUsername(req.body.username);
  const password = String(req.body.password || '');
  const displayName = String(req.body.displayName || req.body.display_name || '').trim() || username;
  const role = normalizeRole(req.body.role);
  const permissions = normalizePermissionsForRole(role, req.body);

  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (password.length < 4) return res.status(400).json({ error: 'Password must be at least 4 characters' });

  try {
    assertDelegablePermissions(req, permissions);
    const hash = await bcrypt.hash(password, 12);
    refreshMutationActor(req);
    assertDelegablePermissions(req, permissions);
    const { rows } = pool.query(
      `INSERT INTO users (username, password_hash, display_name, role, permissions, active, updated_at)
       VALUES ($1, $2, $3, $4, $5, 1, NOW())
       RETURNING id, username, display_name, role, permissions, active, last_login_at, created_at, updated_at`,
      [username, hash, displayName, role, JSON.stringify(permissions)]
    );
    res.status(201).json({ ok: true, data: publicUser(rows[0]) });
  } catch (err) {
    if (/unique/i.test(err.message || '')) {
      return res.status(409).json({ error: 'Username already exists' });
    }
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  const displayName = String(req.body.displayName || req.body.display_name || '').trim();
  const role = normalizeRole(req.body.role);
  const permissions = normalizePermissionsForRole(role, req.body);
  const active = req.body.active === false || req.body.active === 0 ? 0 : 1;

  try {
    refreshMutationActor(req);
    assertDelegablePermissions(req, permissions);
    assertManageableUser(req, id);
    assertKeepsFullAdmin(id, active, permissions);
    const { rows } = pool.query(
      `UPDATE users
       SET display_name = $2, role = $3, permissions = $4, active = $5, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, username, display_name, role, permissions, active, last_login_at, created_at, updated_at`,
      [id, displayName || null, role, JSON.stringify(permissions), active]
    );
    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    revokeUserCredentials(pool, id);
    res.json({ ok: true, data: publicUser(rows[0]) });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.put('/:id/password', async (req, res, next) => {
  const id = Number(req.params.id);
  const password = String(req.body.password || '');
  if (password.length < 4) return res.status(400).json({ error: 'Password must be at least 4 characters' });

  try {
    assertManageableUser(req, id);
    const hash = await bcrypt.hash(password, 12);
    // Both identities can change while hashing; check current credentials and rights.
    refreshMutationActor(req);
    assertManageableUser(req, id);
    const { rows, rowCount } = pool.query(
      `UPDATE users
       SET password_hash = $2, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, username`,
      [id, hash]
    );
    if (!rowCount) return res.status(404).json({ error: 'User not found' });
    revokeUserCredentials(pool, id);
    await pool.query(
      `INSERT INTO activity_log (action, entity_type, entity_id, user_id, detail)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        'user.password_reset',
        'user',
        String(id),
        req.session?.userId || req.session?.user?.id || null,
        JSON.stringify({
          targetUsername: rows[0].username,
          resetBy: req.session?.user?.username || null,
        }),
      ]
    );
    res.json({ ok: true, data: { id: rows[0].id, username: rows[0].username } });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  try {
    refreshMutationActor(req);
    assertManageableUser(req, id);
    assertKeepsFullAdmin(id, 0, []);
    const { rowCount } = pool.query(
      'UPDATE users SET active = 0, deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
      [id]
    );
    if (!rowCount) return res.status(404).json({ error: 'User not found' });
    revokeUserCredentials(pool, id);
    res.json({ ok: true });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

module.exports = router;
