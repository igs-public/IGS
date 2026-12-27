'use strict';

const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const router = express.Router();
const RECEIPT_TYPES = "'batch_in','stock_in','invoice_in','receive','transfer_in'";

function warningDays(value) {
  if (value == null) return 7;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw Object.assign(new Error('Invalid expiryWarningDays'), { status: 400 });
  }
  return days;
}

router.get('/summary', requirePermission('inventory.read'), (req, res, next) => {
  try {
    const days = Math.max(30, warningDays(req.query.expiryWarningDays));
    const siteId = req.igsSiteId;
    const stock = pool.query(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN COALESCE(balance.quantity,0)<=COALESCE(items.low_stock_threshold,0) THEN 1 ELSE 0 END),0) AS low_stock,
      COALESCE(SUM(CASE WHEN COALESCE(balance.quantity,0)=0 THEN 1 ELSE 0 END),0) AS out_of_stock,
      COALESCE(SUM(CASE WHEN balance.quantity<0 THEN 1 ELSE 0 END),0) AS negative_stock
      FROM items
      LEFT JOIN inventory_balances balance ON balance.item_id=items.id AND balance.site_id=$1
      WHERE items.deleted_at IS NULL`, [siteId]).rows[0];
    const expiry = pool.query(`SELECT COUNT(*) AS total FROM inventory_lots lots
      JOIN items ON items.id=lots.item_id AND items.deleted_at IS NULL
      WHERE lots.site_id=$1 AND lots.deleted_at IS NULL AND COALESCE(lots.remaining,lots.quantity,0)>0
        AND lots.expiry_date IS NOT NULL AND lots.expiry_date<>''
        AND date(lots.expiry_date)<=date('now','localtime','+' || $2 || ' days')`, [siteId, days]).rows[0];

    // POS rows may include unmatched/review-only sales. Count stock-ledger
    // deductions only. The two fixed branches retain their partial indexes.
    const usage = pool.query(`WITH usage AS (
        SELECT 'manual' AS kind, event.item_id, SUM(ABS(event.quantity)) AS units
          FROM inventory_events event
         WHERE event.site_id=$1 AND event.deleted_at IS NULL AND event.type='consumption'
           AND datetime(event.created_at)>datetime('now','-7 days')
         GROUP BY event.item_id
        UNION ALL
        SELECT 'pos' AS kind, event.item_id, SUM(ABS(event.quantity)) AS units
          FROM inventory_events event
         WHERE event.site_id=$1 AND event.deleted_at IS NULL AND event.type='plu_out'
           AND datetime(event.created_at)>datetime('now','-7 days')
         GROUP BY event.item_id
      ), totals AS (
        SELECT COALESCE(SUM(CASE WHEN kind='manual' THEN units END),0) AS manual_units,
          COALESCE(SUM(CASE WHEN kind='pos' THEN units END),0) AS pos_units FROM usage
      ), top_item AS (
        SELECT item_id, SUM(units) AS units FROM usage
         GROUP BY item_id HAVING SUM(units)>0 ORDER BY units DESC,item_id ASC LIMIT 1
      ) SELECT totals.manual_units, totals.pos_units, top_item.units AS top_units,
        items.name AS top_name
        FROM totals LEFT JOIN top_item ON 1=1
        LEFT JOIN items ON items.id=top_item.item_id AND items.deleted_at IS NULL`, [siteId]).rows[0];
    const received = pool.query(`SELECT COALESCE(SUM(event.quantity),0) AS units FROM inventory_events event
      WHERE event.site_id=$1 AND event.deleted_at IS NULL AND event.type IN (${RECEIPT_TYPES})
        AND event.quantity>0 AND datetime(event.created_at)>datetime('now','-7 days')`, [siteId]).rows[0];
    const discarded = pool.query(`SELECT COALESCE(SUM(ABS(event.quantity)),0) AS units FROM inventory_events event
      WHERE event.site_id=$1 AND event.deleted_at IS NULL AND event.type='discard'
        AND datetime(event.created_at)>datetime('now','-7 days')`, [siteId]).rows[0];
    const lastPosImport = pool.query(`SELECT MAX(imported_at) AS imported_at FROM pos_imports
      WHERE site_id=$1 AND deleted_at IS NULL`, [siteId]).rows[0];
    const topItem = usage.top_units == null ? null : {
      itemName: usage.top_name || 'Unknown item', totalQty: Number(usage.top_units),
    };
    res.json({ ok: true, data: { totalItems: Number(stock.total),
      lowStockCount: Number(stock.low_stock), outOfStockCount: Number(stock.out_of_stock), negativeStockCount: Number(stock.negative_stock),
      expiry: { total: Number(expiry.total), days },
      consumption: { weekUnits: Number(usage.manual_units) + Number(usage.pos_units), topItem },
      received: { weekUnits: Number(received.units) }, discarded: { weekUnits: Number(discarded.units) },
      posImport: { lastImportedAt: lastPosImport?.imported_at || null } } });
  } catch (err) { next(err); }
});

module.exports = router;
