'use strict';

const { hasPermission } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');

function requirePermission(permission) {
  return function permissionGuard(req, res, next) {
    if (isAuthDisabled()) return next();
    const user = req.authUser || req.session?.user;
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    if (hasPermission(user, permission)) return next();
    return res.status(403).json({ error: `Missing permission: ${permission}` });
  };
}

module.exports = requirePermission;
