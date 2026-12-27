'use strict';

const { hasPermission } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');

// Site-aware pages need context even when they cannot read the catalogue.
module.exports = function requireSiteAccess(req, res, next) {
  if (isAuthDisabled()) return next();
  const user = req.authUser || req.session?.user;
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if ([
    'inventory.read', 'items.create', 'items.edit', 'items.delete',
    'stock.receive', 'stock.count', 'invoices.import', 'orders.manage',
    'pos.manage', 'reports.view', 'print.manage', 'settings.manage',
  ].some(permission => hasPermission(user, permission))) return next();
  return res.status(403).json({ error: 'Missing permission to access stock sites' });
};
