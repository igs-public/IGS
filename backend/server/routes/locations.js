'use strict';
const { createCrudRouter } = require('./master-data');

module.exports = createCrudRouter({
  table: 'locations',
  publicName: 'Location',
  writePermission: 'settings.manage',
  columns: [
    'id', 'site_id', 'name', 'description', 'label', 'zone', 'x', 'y', 'w', 'h',
    'levels', 'barcode', 'color', 'notes', 'active',
    'created_at', 'updated_at', 'deleted_at',
  ],
  orderBy: 'zone ASC, label ASC, name ASC',
});
