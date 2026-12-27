'use strict';
const { createCrudRouter } = require('./master-data');

module.exports = createCrudRouter({
  table: 'suppliers',
  publicName: 'Supplier',
  writePermission: 'settings.manage',
  columns: [
    'id', 'name', 'contact', 'email', 'phone', 'address', 'notes',
    'active', 'created_at', 'updated_at', 'deleted_at',
  ],
  orderBy: 'name ASC',
});
