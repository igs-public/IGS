'use strict';
const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const { normalisePayload } = require('./sync-helpers');
const { scopeWrite } = require('./site-scope');
const { appendPagination, pageResult, parsePagination } = require('./list-pagination');

function createCrudRouter({ table, publicName, writePermission, readPermission = 'inventory.read', columns, orderBy = 'updated_at DESC', jsonColumns = [], siteFilter }) {
  const router = express.Router();
  const jsonColumnSet = new Set(jsonColumns);

  function normalize(body = {}) {
    const payload = normalisePayload(table, body);
    for (const col of jsonColumnSet) {
      if (!Object.prototype.hasOwnProperty.call(payload, col)) continue;
      if (payload[col] == null || payload[col] === '') payload[col] = JSON.stringify(col === 'lines' ? [] : {});
      else if (typeof payload[col] !== 'string') payload[col] = JSON.stringify(payload[col]);
    }
    return payload;
  }

  function decodeRow(row) {
    if (!row || !jsonColumnSet.size) return row;
    const out = { ...row };
    for (const col of jsonColumnSet) {
      if (typeof out[col] !== 'string') continue;
      try { out[col] = JSON.parse(out[col]); } catch {}
    }
    return out;
  }

  function updateExpr(col, paramIndex) {
    if (col === 'updated_at') return `${col}=COALESCE($${paramIndex}::timestamptz, NOW())`;
    return `${col}=$${paramIndex}`;
  }

  function scopedWhere(parameter) {
    if (columns.includes('site_id')) return ` AND site_id = $${parameter}`;
    if (siteFilter) return ` AND ${siteFilter(parameter)}`;
    return '';
  }

  router.get('/', requirePermission(readPermission), async (req, res, next) => {
    try {
      const page = parsePagination(req.query);
      if (page?.cursor !== undefined) {
        const error = new Error('Cursor pagination is not available for this resource');
        error.status = 400;
        throw error;
      }
      let query = `SELECT * FROM ${table} WHERE deleted_at IS NULL`;
      const params = [];
      if (req.query.since) {
        params.push(req.query.since);
        query += ` AND updated_at > $${params.length}`;
      }
      if (req.query.item_id && columns.includes('item_id')) {
        params.push(req.query.item_id);
        query += ` AND item_id = $${params.length}`;
      }
      if (req.query.location_id && columns.includes('location_id')) {
        params.push(req.query.location_id);
        query += ` AND location_id = $${params.length}`;
      }
      if (columns.includes('site_id')) {
        params.push(req.igsSiteId);
        query += ` AND site_id = $${params.length}`;
      } else if (siteFilter) {
        params.push(req.igsSiteId);
        query += ` AND ${siteFilter(params.length)}`;
      }
      query = appendPagination(`${query} ORDER BY ${orderBy}`, params, page);
      const result = await pool.query(query, params);
      res.json({ ok: true, ...pageResult(result.rows, page, decodeRow) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', requirePermission(readPermission), async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT * FROM ${table} WHERE id = $1${scopedWhere(2)}`,
        scopedWhere(2) ? [req.params.id, req.igsSiteId] : [req.params.id]
      );
      if (!result.rows.length) return res.status(404).json({ error: `${publicName} not found` });
      res.json({ ok: true, data: decodeRow(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requirePermission(writePermission), async (req, res, next) => {
    const payload = normalize(req.body);
    if (!payload.id) return res.status(400).json({ error: 'id required' });
    if ((table === 'suppliers' || table === 'locations') && !payload.name) return res.status(400).json({ error: 'name required' });
    if (table === 'item_locations' && (!payload.item_id || !payload.location_id)) {
      return res.status(400).json({ error: 'item_id and location_id required' });
    }
    try {
      scopeWrite(pool, table, payload, req.igsSiteId);
      if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
      const cols = columns.filter(col => Object.prototype.hasOwnProperty.call(payload, col));
      const values = cols.map(col => payload[col]);
      const placeholders = cols.map((col, index) => (
        col === 'updated_at' ? `COALESCE($${index + 1}::timestamptz, NOW())` : `$${index + 1}`
      ));
      const updates = cols
        .filter(col => col !== 'id')
        .map(col => updateExpr(col, cols.indexOf(col) + 1));
      const result = await pool.query(
        `INSERT INTO ${table} (${cols.join(', ')})
         VALUES (${placeholders.join(', ')})
         ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
         RETURNING *`,
        values
      );
      res.status(201).json({ ok: true, data: decodeRow(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id', requirePermission(writePermission), async (req, res, next) => {
    try {
      const payload = normalize({ ...req.body, id: req.params.id });
      scopeWrite(pool, table, payload, req.igsSiteId);
      delete payload.id;
      if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
      const cols = columns.filter(col => col !== 'id' && Object.prototype.hasOwnProperty.call(payload, col));
      if (!cols.length) return res.status(400).json({ error: `No ${publicName} fields supplied` });
      const values = [req.params.id, ...cols.map(col => payload[col])];
      const updates = cols.map((col, index) => updateExpr(col, index + 2));
      const result = await pool.query(
        `UPDATE ${table} SET ${updates.join(', ')}
         WHERE id=$1${scopedWhere(values.length + 1)} RETURNING *`,
        scopedWhere(values.length + 1) ? [...values, req.igsSiteId] : values
      );
      if (!result.rows.length) return res.status(404).json({ error: `${publicName} not found` });
      res.json({ ok: true, data: decodeRow(result.rows[0]) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requirePermission(writePermission), async (req, res, next) => {
    try {
      await pool.query(
        `UPDATE ${table} SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1${scopedWhere(2)}`,
        scopedWhere(2) ? [req.params.id, req.igsSiteId] : [req.params.id]
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = {
  createCrudRouter,
};
