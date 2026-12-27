'use strict';

const crypto = require('node:crypto');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isCsrfProtectionEnabled() {
  if (process.env.IGS_CSRF_PROTECTION === 'true') return true;
  if (process.env.IGS_CSRF_PROTECTION === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

function ensureCsrfToken(req) {
  if (!req.session) return null;
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('base64url');
  return req.session.csrfToken;
}

function tokensMatch(expected, supplied) {
  if (typeof expected !== 'string' || typeof supplied !== 'string') return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && crypto.timingSafeEqual(expectedBytes, suppliedBytes);
}

async function csrfProtection(req, res, next) {
  if (!isCsrfProtectionEnabled() || SAFE_METHODS.has(req.method)) return next();
  const bearer = String(req.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (bearer) {
    try {
      const hash = crypto.createHash('sha256').update(bearer[1]).digest('hex');
      const row = req.app?.locals?.db?.query(
        `SELECT api_tokens.id FROM api_tokens JOIN users ON users.id=api_tokens.user_id
          WHERE api_tokens.token_hash=$1 AND api_tokens.revoked_at IS NULL
            AND (api_tokens.expires_at IS NULL OR api_tokens.expires_at > NOW())
            AND users.active=1 AND users.deleted_at IS NULL`, [hash]).rows[0];
      if (row) return next();
    } catch (err) { return next(err); }
    return res.status(401).json({ error: 'Invalid API token' });
  }
  const expected = req.session?.csrfToken;
  const supplied = req.get('x-csrf-token');
  if (tokensMatch(expected, supplied)) return next();
  return res.status(403).json({ error: 'Invalid CSRF token' });
}

module.exports = { csrfProtection, ensureCsrfToken, isCsrfProtectionEnabled, tokensMatch };
