'use strict';
const express = require('express');
const pool    = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const { scopeWrite } = require('./site-scope');
const { normaliseInventoryEventMeta } = require('./sync-helpers');
const listInventoryEvents = require('./inventory-event-list');
const router  = express.Router();

// GET /api/consumption?item_id=&since=
router.get('/', requirePermission('inventory.read'), listInventoryEvents(true));

// POST /api/consumption
router.post('/', requirePermission('stock.count'), async (req, res, next) => {
  const { id, item_id, batch_id, site_id, quantity, notes, meta, updated_at } = req.body;
  if (!id || !item_id || quantity == null) {
    return res.status(400).json({ error: 'id, item_id, and quantity required' });
  }
  try {
    scopeWrite(pool, 'inventory_events', { ...req.body }, req.igsSiteId);
    const result = await pool.query(
      `INSERT INTO inventory_events (id, item_id, batch_id, site_id, type, quantity, notes, user_id, meta, updated_at)
       VALUES ($1,$2,$3,$4,'consumption',$5,$6,$7,$8,COALESCE($9::timestamptz, NOW()))
       ON CONFLICT (id) DO NOTHING
       RETURNING *`,
      [id, item_id, batch_id, req.igsSiteId, -Math.abs(Number(quantity)), notes,
       req.session.userId, JSON.stringify(normaliseInventoryEventMeta(meta)), updated_at || null]
    );
    res.status(201).json({ ok: true, data: result.rows[0] || null });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/consumption/:id  (soft delete)
router.delete('/:id', requirePermission('stock.count'), async (req, res, next) => {
  try {
    await pool.query(
      "UPDATE inventory_events SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND site_id = $2 AND type='consumption'",
      [req.params.id, req.igsSiteId]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
