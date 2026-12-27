'use strict';
const session   = require('express-session');
const SqliteSessionStore = require('./sqlite-session-store');

const configuredSameSite = String(process.env.SESSION_COOKIE_SAME_SITE || 'lax').toLowerCase();
const sameSite = ['lax', 'strict', 'none'].includes(configuredSameSite) ? configuredSameSite : 'lax';

function createSessionMiddleware({ secure = process.env.SESSION_COOKIE_SECURE === 'true' } = {}) {
  const middleware = session({
    ...(process.env.IGS_V3 === '1' ? { name: 'igs.v3.sid' } : {}),
    store:             new SqliteSessionStore(require('../db/pool')),
    secret:            process.env.SESSION_SECRET,
    resave:            false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite,
      secure,
    },
  });
  if (secure !== 'auto') return middleware;
  return (req, res, next) => middleware(req, res, err => {
    // express-session's auto policy otherwise only applies to newly created sessions.
    // req.secure respects Express TRUST_PROXY; do not trust forwarding headers ourselves.
    if (!err && req.session) req.session.cookie.secure = Boolean(req.socket.encrypted || req.secure);
    next(err);
  });
}

module.exports = createSessionMiddleware();
module.exports.createSessionMiddleware = createSessionMiddleware;
