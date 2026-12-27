'use strict';

const pool = require('../db/pool');
const { appendCursorFilter, appendPagination, pageResult, parsePagination } = require('./list-pagination');

module.exports = function listInventoryEvents(consumptionOnly = false) {
  return async (req, res, next) => {
    try {
      const page = parsePagination(req.query);
      const { item_id, since } = req.query;
      const site_id = req.igsSiteId;
      let query = `SELECT inventory_events.*,
                          items.name AS item_name, items.sku AS item_sku, items.supplier AS item_supplier,
                          departments.code AS department_code, departments.name AS department_name,
                          subdepartments.code AS subdepartment_code, subdepartments.name AS subdepartment_name,
                          users.username AS user_username,
                          users.display_name AS user_display_name,
                          users.role AS user_role
                     FROM inventory_events
                LEFT JOIN users ON users.id = inventory_events.user_id
                LEFT JOIN items ON items.id = inventory_events.item_id
                LEFT JOIN departments ON departments.id = items.department_id
                LEFT JOIN departments AS subdepartments ON subdepartments.id = items.subdepartment_id`;
      const params = [];
      const where = ['inventory_events.deleted_at IS NULL'];
      if (consumptionOnly) where.push("inventory_events.type='consumption'");
      if (item_id) { params.push(item_id); where.push(`inventory_events.item_id = $${params.length}`); }
      if (site_id) { params.push(site_id); where.push(`inventory_events.site_id = $${params.length}`); }
      if (since)   { params.push(since);   where.push(`inventory_events.created_at > $${params.length}`); }
      if (where.length) query += ' WHERE ' + where.join(' AND ');
      query = appendCursorFilter(query, params, page, { sortColumn: 'inventory_events.created_at', idColumn: 'inventory_events.id' });
      query = appendPagination(`${query} ORDER BY inventory_events.created_at DESC, inventory_events.id DESC`, params, page);
      const result = await pool.query(query, params);
      res.json({ ok: true, ...pageResult(result.rows, page, row => row, { sortColumn: 'created_at' }) });
    } catch (err) {
      next(err);
    }
  };
};
