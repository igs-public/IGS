'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');
const { adjustBalance, allocateSaleFefo, balanceFor } = require('../routes/stock-balance');

test('PLU allocation consumes the earliest expiry batch first and then unallocated stock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-stock-balance-'));
  const db = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
  try {
    initializeSqliteDatabase(db);
    db.query('INSERT INTO items (id,name,sku) VALUES ($1,$2,$3)', ['item-1', 'Milk', 'MILK']);
    db.query('INSERT INTO inventory_lots (id,item_id,site_id,quantity,open_qty,remaining,status,expiry_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', ['nov', 'item-1', 'local-main-site', 5, 5, 5, 'open', '2026-11-10']);
    db.query('INSERT INTO inventory_lots (id,item_id,site_id,quantity,open_qty,remaining,status,expiry_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', ['dec', 'item-1', 'local-main-site', 7, 7, 7, 'open', '2026-12-10']);
    adjustBalance(db, 'item-1', 'local-main-site', 12);

    const allocations = allocateSaleFefo(db, 'item-1', 'local-main-site', 8);

    assert.deepEqual(allocations, [{ batchId: 'nov', quantity: 5 }, { batchId: 'dec', quantity: 3 }]);
    assert.equal(balanceFor(db, 'item-1', 'local-main-site'), 4);
    assert.deepEqual(db.query('SELECT id,remaining,status FROM inventory_lots ORDER BY expiry_date').rows, [
      { id: 'nov', remaining: 0, status: 'depleted' },
      { id: 'dec', remaining: 4, status: 'open' },
    ]);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
