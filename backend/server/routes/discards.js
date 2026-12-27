'use strict';
const express = require('express');
const pool    = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const { scopeWrite } = require('./site-scope');
const { normaliseInventoryEventMeta } = require('./sync-helpers');
const { appendCursorFilter, appendPagination, pageResult, parsePagination } = require('./list-pagination');
const router  = express.Router();

// GET /api/discards?item_id=&since=
router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const page = parsePagination(req.query);
    const { item_id, since, from, to, departmentId, reason } = req.query;
    const site_id = req.igsSiteId;
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'from must be YYYY-MM-DD' });
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) return res.status(400).json({ error: 'to must be YYYY-MM-DD' });
    const select = `SELECT inventory_events.*,
                        items.name AS item_name, items.sku AS item_sku, items.supplier AS item_supplier,
                        items.cost_price, items.retail_price, items.department_id,
                        departments.code AS department_code, departments.name AS department_name,
                        subdepartments.code AS subdepartment_code, subdepartments.name AS subdepartment_name,
                        COALESCE(inventory_events.expiry_date, inventory_lots.expiry_date) AS expiry_date,
                        COALESCE(inventory_events.received_date, inventory_lots.received_date) AS received_date,
                        COALESCE(inventory_events.batch_note, inventory_lots.notes) AS batch_note,
                        users.username AS user_username,
                        users.display_name AS user_display_name,
                        users.role AS user_role`;
    const fromSql = ` FROM inventory_events
              LEFT JOIN inventory_lots ON inventory_lots.id = inventory_events.batch_id
              LEFT JOIN users ON users.id = inventory_events.user_id
              LEFT JOIN items ON items.id = inventory_events.item_id
              LEFT JOIN departments ON departments.id = items.department_id
              LEFT JOIN departments AS subdepartments ON subdepartments.id = items.subdepartment_id`;
    const params = [];
    const where = ["inventory_events.deleted_at IS NULL", "inventory_events.type='discard'"];
    if (item_id) { params.push(item_id); where.push(`inventory_events.item_id = $${params.length}`); }
    if (site_id) { params.push(site_id); where.push(`inventory_events.site_id = $${params.length}`); }
    if (since)   { params.push(since);   where.push(`inventory_events.created_at > $${params.length}`); }
    if (from) { params.push(from); where.push(`inventory_events.created_at >= $${params.length}`); }
    if (to) { params.push(`${to}T23:59:59.999Z`); where.push(`inventory_events.created_at <= $${params.length}`); }
    if (departmentId) { params.push(departmentId); where.push(`items.department_id = $${params.length}`); }
    if (reason) { params.push(reason); where.push(`inventory_events.reason = $${params.length}`); }
    const filteredFrom = `${fromSql} WHERE ${where.join(' AND ')}`;
    let summary = null;
    if (page) {
      const totals = pool.query(`SELECT COUNT(*) total, COALESCE(SUM(ABS(inventory_events.quantity)),0) units,
        COALESCE(SUM(ABS(inventory_events.quantity)*COALESCE(items.cost_price,items.retail_price,0)),0) value ${filteredFrom}`, params).rows[0];
      const top = pool.query(`SELECT inventory_events.reason,COUNT(*) count ${filteredFrom}
        GROUP BY inventory_events.reason ORDER BY count DESC,inventory_events.reason ASC LIMIT 1`, params).rows[0];
      summary = { ...totals, top_reason: top?.reason || null };
    }
    const dataParams = [...params];
    let query = appendCursorFilter(`${select}${filteredFrom}`, dataParams, page, { sortColumn: 'inventory_events.created_at', idColumn: 'inventory_events.id' });
    query = appendPagination(`${query} ORDER BY inventory_events.created_at DESC, inventory_events.id DESC`, dataParams, page);
    const result = await pool.query(query, dataParams);
    res.json({ ok: true, ...pageResult(result.rows, page, row => row, { sortColumn: 'created_at' }), ...(summary ? { summary } : {}) });
  } catch (err) {
    next(err);
  }
});

// POST /api/discards
router.post('/', requirePermission('stock.count'), async (req, res, next) => {
  const { id, item_id, batch_id, site_id, quantity, reason, notes, expiry_date, received_date, batch_note, meta, updated_at } = req.body;
  if (!id || !item_id || quantity == null) {
    return res.status(400).json({ error: 'id, item_id, and quantity required' });
  }
  try {
    scopeWrite(pool, 'inventory_events', { ...req.body }, req.igsSiteId);
    const result = await pool.query(
      `INSERT INTO inventory_events (id, item_id, batch_id, site_id, type, quantity, reason, notes, expiry_date, received_date, batch_note, user_id, meta, updated_at)
       VALUES ($1,$2,$3,$4,'discard',$5,$6,$7,$8,$9,$10,$11,$12,COALESCE($13::timestamptz, NOW()))
       ON CONFLICT (id) DO NOTHING
       RETURNING *`,
      [id, item_id, batch_id, req.igsSiteId, -Math.abs(Number(quantity)), reason, notes, expiry_date || null, received_date || null, batch_note || null,
       req.session.userId, JSON.stringify(normaliseInventoryEventMeta(meta)), updated_at || null]
    );
    res.status(201).json({ ok: true, data: result.rows[0] || null });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/discards/:id  (soft delete)
router.delete('/:id', requirePermission('stock.count'), async (req, res, next) => {
  try {
    await pool.query(
      "UPDATE inventory_events SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND site_id = $2 AND type='discard'",
      [req.params.id, req.igsSiteId]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
