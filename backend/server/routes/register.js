'use strict';

module.exports = function registerRoutes(app, requireAuth) {
  const authRoutes = require('./auth');
  app.use('/api/auth', authRoutes);

  // Branding is deliberately readable before sign-in so the login and phone entry pages
  // can use the installation's identity. Changes remain protected inside the route.
  app.use('/api/branding', require('./branding'));

  // ── Auth guard — all /api/* routes below require login ─────────────────────────────────
  app.use('/api', requireAuth);
  app.use('/api', require('../middleware/site-context').attachSiteContext);

  if (app.locals.v3) return require('../v3/routes')(app, app.locals.v3);

  // ── REST API routes ──────────────────────────────────────────────────────────────────
  const requirePermission = require('../middleware/requirePermission');
  require('../services/inventory-events').installInventoryEvents(app, requirePermission);
  app.use('/api/site-context', require('./site-context'));
  app.use('/api/backup', require('./backup'));
  app.use('/api/api-tokens', requirePermission('*'), require('./api-tokens'));
  app.use('/api/users',           requirePermission('users.manage'), require('./users'));
  app.use('/api/inventory-operations', require('./inventory-operations'));
  app.use('/api/dashboard',       require('./dashboard'));
  app.use('/api/reports',         require('./reports'));
  app.use('/api/items',           require('./items'));
  app.use('/api/inventory-lots',          require('./batches'));
  app.use('/api/company',         require('./company'));
  app.use('/api/sites',           require('./sites'));
  app.use('/api/departments',     require('./departments'));
  app.use('/api/suppliers',       require('./suppliers'));
  app.use('/api/locations',       require('./locations'));
  app.use('/api/map',             require('./map'));
  app.use('/api/item-locations',  require('./item-locations'));
  app.use('/api/stock',           require('./stock'));
  app.use('/api/consumption',     require('./consumption'));
  app.use('/api/discards',        require('./discards'));
  app.use('/api/settings',        require('./settings'));
  app.use('/api/sync',            require('./sync'));
  app.use('/api/invoices',        require('./invoices'));  // Phase 6: on-demand invoice lines
  app.use('/api/orders',          require('./orders'));
  app.use('/api/print',           require('./print'));     // Phase 6: print queue watcher
  app.use('/api/pos',             require('./pos'));       // Phase 7: POS reconciliation
  app.use('/api/system',          requirePermission('settings.manage'), require('./system'));    // Diagnostics
};
