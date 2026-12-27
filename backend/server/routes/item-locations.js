'use strict';
const { createCrudRouter } = require('./master-data');

module.exports = createCrudRouter({
  table: 'item_locations',
  publicName: 'Item location',
  writePermission: 'items.edit',
  columns: [
    'id', 'item_id', 'location_id', 'batch_id', 'level_index', 'qty',
    'updated_at', 'deleted_at',
  ],
  siteFilter: parameter => `location_id IN (
    SELECT id FROM locations
    WHERE COALESCE(site_id, $${parameter}) = $${parameter} AND deleted_at IS NULL
  )`,
  orderBy: 'updated_at DESC',
});
