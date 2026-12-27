'use strict';

// Bounded report queries.  Do not use the general-purpose log endpoints here:
// report pages must not download a site's complete ledger just to render one page.
const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const { appendPagination, pageResult, parsePagination } = require('./list-pagination');
const router = express.Router();

function date(value, name) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const error = new Error(`${name} must be YYYY-MM-DD`); error.status = 400; throw error;
  }
  return value;
}

function filters(query, params, where) {
  const from = date(query.from, 'from');
  const to = date(query.to, 'to');
  if (from) { params.push(from); where.push(`e.created_at >= $${params.length}`); }
  if (to) { params.push(`${to}T23:59:59.999Z`); where.push(`e.created_at <= $${params.length}`); }
  if (query.departmentId) { params.push(query.departmentId); where.push(`i.department_id = $${params.length}`); }
  if (query.reason) { params.push(query.reason); where.push(`e.reason = $${params.length}`); }
  if (query.supplier) { params.push(`%${String(query.supplier).toLowerCase()}%`); where.push(`LOWER(COALESCE(e.reason, i.supplier, '')) LIKE $${params.length}`); }
  if (query.type) { params.push(query.type); where.push(`e.type = $${params.length}`); }
  if (query.search) {
    params.push(`%${String(query.search).toLowerCase()}%`);
    where.push(`(LOWER(COALESCE(i.name,'')) LIKE $${params.length} OR LOWER(COALESCE(i.sku,'')) LIKE $${params.length})`);
  }
  if (query.user) {
    params.push(`%${String(query.user).toLowerCase()}%`);
    where.push(`(LOWER(COALESCE(u.username,'')) LIKE $${params.length} OR LOWER(COALESCE(u.display_name,'')) LIKE $${params.length})`);
  }
}

router.get('/activity', requirePermission('reports.view'), async (req, res, next) => {
  try {
    const page = parsePagination(req.query) || { limit: 25, offset: 0 };
    const params = [req.igsSiteId];
    const where = ['e.site_id = $1', 'e.deleted_at IS NULL'];
    filters(req.query, params, where);
    const from = ` FROM inventory_events e
      LEFT JOIN items i ON i.id = e.item_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN departments sd ON sd.id = i.subdepartment_id
      LEFT JOIN users u ON u.id = e.user_id
      WHERE ${where.join(' AND ')}`;
    const summary = await pool.query(`SELECT
      COALESCE(SUM(CASE WHEN e.type IN ('batch_in','invoice_in') THEN ABS(e.quantity) ELSE 0 END),0) AS units_in,
      COALESCE(SUM(CASE WHEN e.type IN ('use','plu_out','consumption') THEN ABS(e.quantity) ELSE 0 END),0) AS units_used,
      COALESCE(SUM(CASE WHEN e.type='discard' THEN ABS(e.quantity) ELSE 0 END),0) AS units_discarded,
      COALESCE(SUM(CASE WHEN e.type='count_adjust' THEN 1 ELSE 0 END),0) AS count_events,
      COUNT(*) AS total ${from}`, params);
    const dataParams = [...params];
    const query = appendPagination(`SELECT e.*, i.name AS item_name, i.sku, i.category,
      d.code AS department_code, d.name AS department_name, sd.code AS subdepartment_code, sd.name AS subdepartment_name,
      u.username AS user_username, u.display_name AS user_display_name, u.role AS user_role
      ${from} ORDER BY e.created_at DESC, e.id DESC`, dataParams, page);
    const rows = await pool.query(query, dataParams);
    res.json({ ok: true, ...pageResult(rows.rows, page), summary: summary.rows[0] });
  } catch (err) { next(err); }
});

// Shared paginated source for the two Reports tabs.  It deliberately returns
// display fields with the ledger row so the renderer never needs all items.
router.get('/list', requirePermission('reports.view'), async (req, res, next) => {
  try {
    const kind = req.query.kind;
    if (!['discard', 'received'].includes(kind)) {
      const error = new Error('kind must be discard or received'); error.status = 400; throw error;
    }
    const page = parsePagination(req.query) || { limit: 25, offset: 0 };
    const params = [req.igsSiteId];
    const where = ['e.site_id = $1', 'e.deleted_at IS NULL'];
    if (kind === 'discard') where.push("e.type = 'discard'");
    else where.push("e.type IN ('batch_in','invoice_in')");
    filters(req.query, params, where);
    const from = ` FROM inventory_events e
      LEFT JOIN items i ON i.id = e.item_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN departments sd ON sd.id = i.subdepartment_id
      WHERE ${where.join(' AND ')}`;
    const summary = await pool.query(`SELECT COUNT(*) AS total,
      COALESCE(SUM(ABS(e.quantity)),0) AS units,
      COALESCE(SUM(ABS(e.quantity) * COALESCE(i.cost_price, i.retail_price, 0)),0) AS value ${from}`, params);
    const dataParams = [...params];
    const sql = appendPagination(`SELECT e.*, i.name AS item_name, i.sku AS item_sku, i.supplier AS item_supplier,
      i.cost_price, i.retail_price, d.code AS department_code, d.name AS department_name,
      sd.code AS subdepartment_code, sd.name AS subdepartment_name
      ${from} ORDER BY e.created_at DESC, e.id DESC`, dataParams, page);
    const rows = await pool.query(sql, dataParams);
    res.json({ ok: true, ...pageResult(rows.rows, page), summary: summary.rows[0] });
  } catch (err) { next(err); }
});

module.exports = router;
