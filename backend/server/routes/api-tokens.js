'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { activeSite } = require('../middleware/site-context');

const ALLOWED_PERMISSIONS = new Set(['inventory.read', 'reports.view', 'inventory.receive']);
const DEFAULT_TTL_DAYS = 90;
const MAX_TTL_DAYS = 365;
const DEFAULT_RETENTION_DAYS = 30;
const router = express.Router();

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function configuredDays(name, fallback, maximum) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1 && value <= maximum ? value : fallback;
}

function tokenExpiry(body = {}) {
  const defaultDays = configuredDays('IGS_API_TOKEN_DEFAULT_TTL_DAYS', DEFAULT_TTL_DAYS, MAX_TTL_DAYS);
  const maxDays = configuredDays('IGS_API_TOKEN_MAX_TTL_DAYS', MAX_TTL_DAYS, 3650);
  const supplied = body.expiresAt ?? body.expires_at;
  const expiry = supplied == null || supplied === ''
    ? new Date(Date.now() + defaultDays * 24 * 60 * 60 * 1000)
    : new Date(supplied);
  if (Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()) {
    const error = new Error('Token expiry must be a future ISO timestamp');
    error.status = 400;
    throw error;
  }
  if (expiry.getTime() > Date.now() + maxDays * 24 * 60 * 60 * 1000) {
    const error = new Error(`Token expiry cannot exceed ${maxDays} days`);
    error.status = 400;
    throw error;
  }
  return expiry.toISOString();
}

function tokenState(row, now = Date.now()) {
  if (row.revoked_at) return 'revoked';
  const expires = row.expires_at ? new Date(row.expires_at).getTime() : null;
  if (expires != null && expires <= now) return 'expired';
  if (expires != null && expires <= now + 14 * 24 * 60 * 60 * 1000) return 'expiring-soon';
  return 'active';
}

function publicToken(row) {
  return {
    id: row.id,
    name: row.name,
    permissions: typeof row.permissions === 'string' ? JSON.parse(row.permissions) : row.permissions,
    siteId: row.site_id,
    createdByUserId: row.user_id,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    status: tokenState(row),
  };
}

function retentionDays(value) {
  if (value == null || value === '') return configuredDays('IGS_API_TOKEN_RETENTION_DAYS', DEFAULT_RETENTION_DAYS, 3650);
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) {
    const error = new Error('retainDays must be an integer from 1 to 3650');
    error.status = 400;
    throw error;
  }
  return days;
}

router.get('/', async (req, res, next) => {
  try {
    const { rows } = await req.app.locals.db.query(
      `SELECT id, name, permissions, site_id, user_id, last_used_at, expires_at, created_at, revoked_at
         FROM api_tokens ORDER BY created_at DESC`
    );
    res.json({ ok: true, data: rows.map(publicToken), allowedPermissions: [...ALLOWED_PERMISSIONS] });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const permissions = [...new Set((Array.isArray(req.body?.permissions) ? req.body.permissions : [])
      .map(String).filter(permission => ALLOWED_PERMISSIONS.has(permission)))];
    const site = await activeSite(req.app.locals.db, req.body?.siteId || req.body?.site_id || req.igsSiteId);
    if (!name) return res.status(400).json({ error: 'Token name required' });
    if (!permissions.length) return res.status(400).json({ error: 'Select at least one allowed permission' });
    if (!site) return res.status(404).json({ error: 'Token site not found' });
    const id = crypto.randomUUID();
    const secret = `igs_${id}.${crypto.randomBytes(32).toString('base64url')}`;
    const { rows } = await req.app.locals.db.query(
      `INSERT INTO api_tokens (id, name, token_hash, permissions, site_id, user_id, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, permissions, site_id, user_id, last_used_at, expires_at, created_at, revoked_at`,
      [id, name, tokenHash(secret), JSON.stringify(permissions), site.id, req.authUserId || req.session.userId, tokenExpiry(req.body)]
    );
    res.status(201).json({ ok: true, data: { ...publicToken(rows[0]), token: secret } });
  } catch (err) { next(err); }
});

router.post('/purge', async (req, res, next) => {
  try {
    const days = retentionDays(req.body?.retainDays);
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const result = await req.app.locals.db.query(
      `DELETE FROM api_tokens
        WHERE (revoked_at IS NOT NULL AND revoked_at < $1)
           OR (expires_at IS NOT NULL AND expires_at < $1)`,
      [cutoff]
    );
    res.json({ ok: true, data: { removed: Number(result.rowCount || 0), retainDays: days } });
  } catch (err) { next(err); }
});

router.delete('/:id', async (req, res, next) => {
  try {
    const result = await req.app.locals.db.query(
      'UPDATE api_tokens SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
      [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'API token not found' });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
