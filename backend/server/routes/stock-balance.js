'use strict';

const crypto = require('crypto');

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function balanceFor(db, itemId, siteId) {
  const row = db.query(
    'SELECT quantity FROM inventory_balances WHERE item_id=$1 AND site_id=$2',
    [itemId, siteId]
  ).rows[0];
  return number(row?.quantity);
}

function adjustBalance(db, itemId, siteId, delta) {
  const next = balanceFor(db, itemId, siteId) + number(delta);
  db.query(
    `INSERT INTO inventory_balances (item_id, site_id, quantity, updated_at)
     VALUES ($1,$2,$3,NOW())
     ON CONFLICT(item_id, site_id) DO UPDATE SET quantity=excluded.quantity, updated_at=NOW()`,
    [itemId, siteId, next]
  );
  return next;
}

function datedQuantity(db, itemId, siteId) {
  return number(db.query(
    `SELECT COALESCE(SUM(COALESCE(remaining, open_qty, quantity, 0)), 0) AS quantity
       FROM inventory_lots
      WHERE item_id=$1 AND site_id=$2 AND deleted_at IS NULL`,
    [itemId, siteId]
  ).rows[0]?.quantity);
}

function unallocatedQuantity(db, itemId, siteId) {
  return balanceFor(db, itemId, siteId) - datedQuantity(db, itemId, siteId);
}

function allocateSaleFefo(db, itemId, siteId, quantity, note = 'PLU sale', context = {}) {
  let remaining = number(quantity);
  if (remaining <= 0) return [];
  const inventory_lots = db.query(
    `SELECT * FROM inventory_lots
      WHERE item_id=$1 AND site_id=$2 AND deleted_at IS NULL
        AND COALESCE(remaining, open_qty, quantity, 0) > 0
      ORDER BY CASE WHEN expiry_date IS NULL THEN 1 ELSE 0 END, expiry_date ASC, created_at ASC, id ASC`,
    [itemId, siteId]
  ).rows;
  const allocations = [];
  for (const batch of inventory_lots) {
    if (remaining <= 0) break;
    const available = number(batch.remaining ?? batch.open_qty ?? batch.quantity);
    const used = Math.min(available, remaining);
    const next = available - used;
    db.query(
      'UPDATE inventory_lots SET remaining=$2, status=$3, updated_at=NOW() WHERE id=$1',
      [batch.id, next, next === 0 ? 'depleted' : 'open']
    );
    db.query(
      `INSERT INTO inventory_events (id,item_id,batch_id,site_id,type,quantity,notes,meta,user_id)
       VALUES ($1,$2,$3,$4,'plu_out',$5,$6,$7,$8)`,
      [crypto.randomUUID(), itemId, batch.id, siteId, -used, note, JSON.stringify({ allocation: 'fefo', snapshotId:context.snapshotId,reportDate:context.reportDate }),context.userId||null]
    );
    allocations.push({ batchId: batch.id, quantity: used });
    remaining -= used;
  }
  if (remaining > 0) {
    db.query(
      `INSERT INTO inventory_events (id,item_id,site_id,type,quantity,notes,meta,user_id)
       VALUES ($1,$2,$3,'plu_out',$4,$5,$6,$7)`,
      [crypto.randomUUID(), itemId, siteId, -remaining, note, JSON.stringify({ allocation: 'unallocated',snapshotId:context.snapshotId,reportDate:context.reportDate }),context.userId||null]
    );
  }
  adjustBalance(db, itemId, siteId, -quantity);
  return allocations;
}

module.exports = { adjustBalance, allocateSaleFefo, balanceFor, datedQuantity, number, unallocatedQuantity };
