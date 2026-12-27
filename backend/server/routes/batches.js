'use strict';
const express = require('express');
const pool    = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const { normalisePayload } = require('./sync-helpers');
const { scopeWrite } = require('./site-scope');
const { assertWritePermission } = require('./write-permissions');
const { appendCursorFilter, appendPagination, pageResult, parsePagination } = require('./list-pagination');
const router  = express.Router();

const BATCH_WRITE_COLS = [
  'id', 'item_id', 'site_id', 'quantity', 'open_qty', 'remaining', 'status',
  'unit_cost', 'cost_price', 'cost_per_case',
  'expiry_date', 'received_date', 'supplier', 'supplier_id',
  'location', 'notes', 'meta', 'created_at', 'updated_at', 'deleted_at',
];

function encodeJson(value, fallback) {
  if (value == null || value === '') return JSON.stringify(fallback);
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function normalizeBatchBody(body = {}) {
  const payload = normalisePayload('inventory_lots', body);
  if (Object.prototype.hasOwnProperty.call(payload, 'meta')) payload.meta = encodeJson(payload.meta, {});
  return payload;
}

function updateExpr(col, paramIndex) {
  if (col === 'updated_at') return `${col}=COALESCE($${paramIndex}::timestamptz, NOW())`;
  return `${col}=$${paramIndex}`;
}

// GET /api/inventory-lots?item_id=&since=&active_only=1
router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const page = parsePagination(req.query);
    const { item_id, since, active_only } = req.query;
    const site_id = req.igsSiteId;
    let query = 'SELECT * FROM inventory_lots WHERE deleted_at IS NULL';
    const params = [];
    if (active_only === '1' || active_only === 'true') {
      query += ' AND COALESCE(remaining, open_qty, quantity, 0) > 0';
    }
    if (item_id) {
      params.push(item_id);
      query += ` AND item_id = $${params.length}`;
    }
    if (site_id) {
      params.push(site_id);
      query += ` AND site_id = $${params.length}`;
    }
    if (since) {
      params.push(since);
      query += ` AND updated_at > $${params.length}`;
    }
    query = appendCursorFilter(query, params, page, { sortColumn: 'updated_at' });
    query = appendPagination(`${query} ORDER BY updated_at DESC, id DESC`, params, page);
    const result = await pool.query(query, params);
    res.json({ ok: true, ...pageResult(result.rows, page, row => row, { sortColumn: 'updated_at' }) });
  } catch (err) {
    next(err);
  }
});

// GET /api/inventory-lots/:id
router.get('/:id', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const result = await pool.query('SELECT * FROM inventory_lots WHERE id = $1 AND site_id = $2', [req.params.id, req.igsSiteId]);
    if (!result.rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory-lots
router.post('/', requirePermission('stock.receive'), async (req, res, next) => {
  try {
    const payload = normalizeBatchBody(req.body);
    if (!payload.id || !payload.item_id) return res.status(400).json({ error: 'id and item_id required' });
    scopeWrite(pool, 'inventory_lots', payload, req.igsSiteId);
    payload.site_id = req.igsSiteId;
    if (!Object.prototype.hasOwnProperty.call(payload, 'quantity')) payload.quantity = 0;
    if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
    const cols = BATCH_WRITE_COLS.filter(col => Object.prototype.hasOwnProperty.call(payload, col));
    const values = cols.map(col => payload[col]);
    const placeholders = cols.map((col, index) => (
      col === 'updated_at' ? `COALESCE($${index + 1}::timestamptz, NOW())` : `$${index + 1}`
    ));
    const updateCols = cols.filter(col => col !== 'id');
    const updates = updateCols.map(col => updateExpr(col, cols.indexOf(col) + 1));
    const result = pool.transaction(() => {
      assertWritePermission(pool, 'inventory_lots', payload, req.authUser || req.session?.user);
      scopeWrite(pool, 'inventory_lots', payload, req.igsSiteId);
      return pool.query(
      `INSERT INTO inventory_lots (${cols.join(', ')})
       VALUES (${placeholders.join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
       RETURNING *`,
      values
      );
    });
    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/inventory-lots/:id
router.put('/:id', requirePermission('stock.count'), async (req, res, next) => {
  try {
    const payload = normalizeBatchBody({ ...req.body, id: req.params.id });
    scopeWrite(pool, 'inventory_lots', payload, req.igsSiteId);
    delete payload.id;
    if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
    const cols = BATCH_WRITE_COLS.filter(col => col !== 'id' && Object.prototype.hasOwnProperty.call(payload, col));
    if (!cols.length) return res.status(400).json({ error: 'No batch fields supplied' });
    const values = [req.params.id, ...cols.map(col => payload[col])];
    const updates = cols.map((col, index) => updateExpr(col, index + 2));
    const result = await pool.query(
      `UPDATE inventory_lots SET ${updates.join(', ')}
       WHERE id=$1 AND site_id=$${values.length + 1} RETURNING *`,
      [...values, req.igsSiteId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/inventory-lots/:id  (soft delete)
router.delete('/:id', requirePermission('stock.count'), async (req, res, next) => {
  try {
    await pool.query(
      'UPDATE inventory_lots SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND site_id = $2',
      [req.params.id, req.igsSiteId]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
