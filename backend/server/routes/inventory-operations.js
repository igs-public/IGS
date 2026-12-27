'use strict';

const router = require('express').Router();
const { hasPermission } = require('../auth/permissions');
const { execute } = require('../services/inventory-operations');

router.post('/', (req, res, next) => {
  try {
    const user = req.authUser || req.session.user;
    if (req.apiToken) {
      if (!hasPermission(user, 'inventory.receive')) return res.status(403).json({ error: 'Missing permission: inventory.receive' });
      if (req.body?.action !== 'receive' || req.body?.location != null) {
        return res.status(403).json({ error: 'Integration tokens may only receive stock without changing shelf assignments' });
      }
      // This virtual permission is deliberately local to the atomic receive path.
      // The bearer token never receives raw batch or item write permissions.
      user.permissions = [...new Set([...(user.permissions || []), 'stock.receive'])];
    }
    res.json({ ok: true, data: execute(req.app.locals.db, req.body, user, req.igsSiteId) });
  }
  catch (err) { next(err); }
});
module.exports = router;
module.exports.execute = execute;
