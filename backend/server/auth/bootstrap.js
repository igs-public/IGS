'use strict';

const { tokensMatch } = require('../middleware/csrf');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Only the local Docker override mounts this directory. Never send the token
// over HTTP or log it. Each API process owns its own first-run token.
function createLocalSetup(db, directory) {
  if (process.env.IGS_BOOTSTRAP_TOKEN) throw new Error('Choose either local or configured setup tokens');
  const file = path.join(directory, 'token.txt');
  fs.rmSync(file, { force: true });
  if (db.query('SELECT 1 FROM users LIMIT 1').rowCount) return;
  const token = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(file, token, { flag: 'wx', mode: 0o600 });
  return {
    matches: supplied => tokensMatch(token, supplied),
    remove() {
      try { fs.rmSync(file, { force: true }); }
      catch { console.warn('[setup] Could not remove the expired local setup token file.'); }
    },
  };
}

function requiresBootstrapToken(req) {
  if (req.app?.locals?.localSetup || process.env.IGS_BOOTSTRAP_TOKEN) return true;
  const peer = req.socket?.remoteAddress;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer);
  const localHost = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(req.hostname);
  return !loopback || !localHost || Boolean(req.get('x-forwarded-for') || req.get('x-forwarded-host'));
}

function authorizeBootstrap(req) {
  if (!requiresBootstrapToken(req)) return;
  const local = req.app.locals.localSetup;
  const supplied = req.body?.bootstrapToken;
  const expected = process.env.IGS_BOOTSTRAP_TOKEN;
  if (!(local ? local.matches(supplied) : expected && tokensMatch(expected, supplied))) {
    throw Object.assign(new Error('Initial setup requires a valid bootstrap token'), { status: 403 });
  }
}

module.exports = { createLocalSetup, requiresBootstrapToken, authorizeBootstrap };
