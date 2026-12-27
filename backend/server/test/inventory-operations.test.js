"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSqlitePool } = require("../db/sqlite/pool");
const { initializeSqliteDatabase } = require("../db/sqlite/initialize");
const { execute } = require("../routes/inventory-operations");

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-inventory-ops-"));
  const db = createSqlitePool({ filename: path.join(dir, "test.sqlite") });
  initializeSqliteDatabase(db);
  db.query(
    "INSERT INTO users (id, username, password_hash, role, permissions) VALUES ($1,$2,$3,$4,$5)",
    [1, "qa-admin", "test", "admin", "[]"]
  );
  try {
    return fn(db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function admin(overrides = {}) {
  return { id: 1, role: "admin", permissions: ["*"], ...overrides };
}

function count(db, table) {
  return db.query(`SELECT COUNT(*) AS count FROM ${table}`).rows[0].count;
}

function seedItemAndBatch(db) {
  db.query(
    "INSERT INTO items (id, name, sku, category) VALUES ($1,$2,$3,$4)",
    ["item-1", "QA Item", "QA-ITEM", "QA"]
  );
  db.query(
    "INSERT INTO inventory_lots (id, item_id, quantity, open_qty, remaining, status) VALUES ($1,$2,$3,$4,$5,$6)",
    ["batch-1", "item-1", 10, 10, 10, "open"]
  );
}

test('stock commands reject impossible dates, blank counts and stale discard baselines',()=>withDb(db=>{
  seedItemAndBatch(db);
  assert.throws(()=>execute(db,{operationId:'bad-date',action:'receive',batch:{itemId:'item-1',quantity:1,expiryDate:'2026-02-30'}},admin()),/Invalid/);
  assert.throws(()=>execute(db,{operationId:'blank-count',action:'count',batchId:'batch-1',quantity:null},admin()),/quantity/i);
  assert.throws(()=>execute(db,{operationId:'stale-discard',action:'discard',batchId:'batch-1',quantity:1,reason:'Expired',expectedQuantity:12},admin()),/changed/i);
  assert.equal(count(db,'inventory_events'),0);assert.equal(count(db,'inventory_lots'),1);
}));

test('a stale first-batch count cannot overwrite receipts or a concurrently created lot',()=>withDb(db=>{
  db.query("INSERT INTO items(id,name,sku) VALUES ('fresh','Fresh','FRESH')");
  db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('fresh','local-main-site',30)");
  assert.throws(()=>execute(db,{operationId:'stale-first-count',action:'count',itemId:'fresh',quantity:20,expectedUnallocatedQuantity:24},admin()),/changed/i);
  seedItemAndBatch(db);
  assert.throws(()=>execute(db,{operationId:'stale-empty',action:'count',itemId:'item-1',quantity:2,expectedNoActiveBatches:true},admin()),/changed/i);
  assert.equal(count(db,'inventory_events'),0);assert.equal(db.query("SELECT quantity FROM inventory_balances WHERE item_id='fresh'").rows[0].quantity,30);
}));

test('invoice duplicate protection is transactional across operation IDs and scoped by supplier and site', () => withDb(db => {
  const request = { operationId: 'invoice-first', action: 'invoice',
    invoice: { invoiceNo: 'DUP-1', invoiceDate: '2026-10-01', deliveryDate: '2026-10-03', supplierName: 'Supplier A' },
    rows: [{ name: 'Item', sku: 'DUP-SKU', upc: '001234567890', qty: 2, pack: 6, costPerCase: 12 }] };
  const saved = execute(db, request, admin());
  assert.deepEqual(execute(db, request, admin()), saved, 'uncertain response replay returns original result');
  assert.throws(() => execute(db, { ...request, operationId: 'invoice-second' }, admin()), /already imported/i);
  assert.equal(count(db, 'inventory_documents'), 1);
  assert.equal(db.query('SELECT quantity FROM inventory_balances').rows[0].quantity, 12);
  execute(db, { ...request, operationId: 'invoice-other-supplier', invoice: { ...request.invoice, supplierName: 'Supplier B' } }, admin());
  db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  execute(db, { ...request, operationId: 'invoice-other-site', siteId: 'other' }, admin());
  assert.equal(count(db, 'inventory_documents'), 3);
  assert.equal(saved.invoice.total_value, 24, 'returned header includes final totals');
  db.query('UPDATE inventory_documents SET supplier_name=$1 WHERE id=$2',['Edited supplier',saved.invoice.id]);
  assert.throws(() => execute(db, { ...request, operationId: 'invoice-after-supplier-edit' }, admin()), /already imported/i);
}));

test('invoice matches authoritative UPC before colliding SKU without a browser catalog or client hint', () => withDb(db => {
  db.query("INSERT INTO items(id,name,sku,barcode,dc_suggested_retail) VALUES ('upc','Original','OLD','00012345678905',2),('sku','Other','NEW','999999',8)");
  const result = execute(db, { operationId: 'server-upc', action: 'invoice', invoice: { invoiceNo: 'UPC' },
    rows: [{ name: 'Imported', sku: 'NEW', upc: '012345678905', qty: 1, pack: 6, costPerCase: 12, dcSuggestedRetail: 3 }] }, admin());
  assert.equal(result.updated, 1);
  assert.equal(result.priceChanges, 1);
  assert.deepEqual(result.labelQueueItems, ['upc']);
  assert.equal(db.query('SELECT item_id FROM inventory_document_lines').rows[0].item_id, 'upc');
  assert.equal(db.query("SELECT dc_suggested_retail FROM items WHERE id='sku'").rows[0].dc_suggested_retail, 8);
}));

test('invoice reuses its catalog index instead of reading each matched item again', () => withDb(db => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: `indexed-${index}`,
    name: `Indexed ${index}`,
    sku: `INDEXED-${index}`,
    barcode: `00000000${String(index).padStart(4, '0')}`,
  }));
  for (const item of rows) {
    db.query('INSERT INTO items(id,name,sku,barcode) VALUES($1,$2,$3,$4)', [item.id, item.name, item.sku, item.barcode]);
  }
  const query = db.query.bind(db);
  let matchedItemReads = 0;
  let catalogQuery;
  db.query = (sql, params) => {
    if (sql === 'SELECT * FROM items WHERE id=$1 AND deleted_at IS NULL') matchedItemReads++;
    if (sql.endsWith('FROM items WHERE deleted_at IS NULL ORDER BY id')) catalogQuery = sql;
    return query(sql, params);
  };

  const result = execute(db, {
    operationId: 'invoice-indexed-catalog', action: 'invoice', invoice: { invoiceNo: 'INDEXED' },
    rows: rows.map((item, index) => ({
      name: item.name, sku: item.sku, upc: item.barcode, qty: 1, pack: 1, costPerCase: index + 1,
    })),
  }, admin());

  assert.equal(result.updated, rows.length);
  assert.equal(matchedItemReads, 0, 'the catalog index supplies existing matched items');
  assert.equal(catalogQuery, 'SELECT id,sku,barcode FROM items WHERE deleted_at IS NULL ORDER BY id');
  assert.equal(count(db, 'inventory_document_lines'), rows.length);
}));

test('manual invoices receive selected items once and preserve their catalog pricing', () => withDb(db => {
  db.query("INSERT INTO suppliers(id,name) VALUES ('supplier','Manual Supplier')");
  db.query("INSERT INTO items(id,name,sku,barcode,retail_price,cost_price,cost_per_case,case_qty) VALUES ('item-1','Selected','SEL','12345',9,4,24,6),('item-2','Other','OTHER','12345',12,5,30,6)");
  const request = { operationId: 'manual-one', action: 'invoice', invoice: { source: 'manual', supplierId: 'supplier', supplierName: 'Manual Supplier', invoiceNo: 'M-1', invoiceDate: '2026-10-01', deliveryDate: '2026-10-02' },
    rows: [{ itemId: 'item-2', name: 'Other', sku: 'OTHER', upc: '12345', qty: 2, pack: 4, costPerCase: 16 }] };
  const result = execute(db, request, admin());
  assert.equal(result.invoice.total_value, 32);
  assert.deepEqual(execute(db, request, admin()), result);
  assert.equal(db.query('SELECT item_id,quantity FROM inventory_balances').rows[0].item_id, 'item-2');
  assert.equal(db.query('SELECT quantity FROM inventory_balances').rows[0].quantity, 8);
  const item = db.query("SELECT retail_price,cost_price,cost_per_case,case_qty FROM items WHERE id='item-2'").rows[0];
  assert.deepEqual(item, { retail_price: 12, cost_price: 5, cost_per_case: 30, case_qty: 6 });
  assert.throws(() => execute(db, { ...request, operationId: 'manual-duplicate' }, admin()), /already imported/i);
  assert.throws(() => execute(db, { ...request, operationId: 'manual-invalid', invoice: { ...request.invoice, invoiceNo: 'M-2' }, rows: [request.rows[0], request.rows[0]] }, admin()), /each item once/i);
  assert.throws(() => execute(db, { ...request, operationId: 'manual-stale', invoice: { ...request.invoice, invoiceNo: 'M-3' }, rows: [{ ...request.rows[0], sku: 'SEL' }] }, admin()), /changed or is unavailable/i);
  assert.throws(() => execute(db, { ...request, operationId: 'manual-bad-pack', invoice: { ...request.invoice, invoiceNo: 'M-4' }, rows: [{ ...request.rows[0], pack: 0 }] }, admin()), /invalid invoice quantity, pack, or cost/i);
  assert.throws(() => execute(db, { ...request, operationId: 'manual-bad-date', invoice: { ...request.invoice, invoiceNo: 'M-5', invoiceDate: '2026-02-30' } }, admin()), /invalid invoice date/i);
  assert.throws(() => execute(db, { ...request, operationId: 'manual-bad-supplier', invoice: { ...request.invoice, invoiceNo: 'M-6', supplierName: 'Spoofed' } }, admin()), /active supplier/i);
  assert.equal(count(db, 'inventory_documents'), 1);
}));

test('invoice persists pack and department snapshots and credit totals consistently', () => withDb(db => {
  const result = execute(db, { operationId: 'credit-detail', action: 'invoice', invoice: { invoiceNo: 'CREDIT' },
    rows: [{ name: 'Returned', sku: 'CREDIT', upc: '001234567890', qty: -2, pack: 6, costPerCase: -12, _department: 'Frozen' }] }, admin());
  const line = db.query('SELECT * FROM inventory_document_lines').rows[0];
  assert.equal(line.qty_received * line.unit_cost, -24);
  assert.equal(line.meta.pack, 6);
  assert.equal(line.meta.department, 'Frozen');
  assert.equal(result.invoice.total_value, -24);
}));

test('receiving persists shelf and level with batch location and supports replay', () => withDb(db => {
  seedItemAndBatch(db);
  db.query('INSERT INTO locations (id, name, label, zone, levels) VALUES ($1,$2,$3,$4,$5)', ['shelf', 'A2', 'A2', 'Dry Storage', 3]);
  const request = { operationId: 'receive-location', action: 'receive', batch: { itemId: 'item-1', quantity: 2 }, location: { shelfId: 'shelf', levelIndex: 2 } };
  const result = execute(db, request, admin());
  assert.equal(result.batch.location, 'Dry Storage > A2 > L3');
  assert.deepEqual(execute(db, request, admin()), result);
  const link = db.query('SELECT * FROM item_locations WHERE item_id=$1 AND deleted_at IS NULL', ['item-1']).rows[0];
  assert.equal(link.location_id, 'shelf');
  assert.equal(link.level_index, 2);
  assert.equal(db.query('SELECT location FROM inventory_lots WHERE id=$1', [result.batch.id]).rows[0].location, 'Dry Storage > A2 > L3');
  for (const location of [{ shelfId: 'missing', levelIndex: 0 }, { shelfId: 'shelf', levelIndex: 3 }]) {
    assert.throws(() => execute(db, { ...request, operationId: 'invalid-location', location }, admin()), /Shelf not found|Invalid shelf level/);
  }
  assert.throws(() => execute(db, { ...request, operationId: 'denied-location' }, { id: 1, role: 'custom', permissions: ['stock.receive'] }), /Missing permission: items.edit/);
  assert.equal(count(db, 'inventory_lots'), 2);
  assert.equal(count(db, 'inventory_events'), 1);
  assert.equal(count(db, 'inventory_operations'), 1);
  execute(db, { ...request, operationId: 'unassign-location', location: { shelfId: null } }, admin());
  assert.equal(db.query('SELECT * FROM item_locations WHERE item_id=$1 AND deleted_at IS NULL', ['item-1']).rows.length, 0);
}));

test("inventory item operation rolls back item, opening stock, and operation record on invalid location", () => withDb((db) => {
  assert.throws(
    () => execute(db, {
      operationId: "op-invalid-location",
      action: "item",
      item: { id: "item-bad", name: "Bad Location", sku: "BAD-LOC" },
      location: { shelfId: "missing-shelf", levelIndex: 0 },
      openingQuantity: 5,
    }, admin()),
    /Shelf not found/
  );

  assert.equal(count(db, "items"), 0);
  assert.equal(count(db, "inventory_lots"), 0);
  assert.equal(count(db, "inventory_events"), 0);
  assert.equal(count(db, "item_locations"), 0);
  assert.equal(count(db, "inventory_operations"), 0);
}));

test("inventory receive operation is idempotent for identical replay and rejects changed intent", () => withDb((db) => {
  db.query(
    "INSERT INTO items (id, name, sku, category) VALUES ($1,$2,$3,$4)",
    ["item-1", "Replay Item", "REPLAY", "QA"]
  );

  const request = {
    operationId: "op-receive-replay",
    action: "receive",
    batch: { itemId: "item-1", quantity: 3 },
    notes: "QA receive",
  };

  const first = execute(db, request, admin());
  const second = execute(db, request, admin());
  assert.deepEqual(second, first);
  assert.equal(count(db, "inventory_lots"), 1);
  assert.equal(count(db, "inventory_events"), 1);
  assert.equal(count(db, "inventory_operations"), 1);

  assert.throws(
    () => execute(db, { ...request, notes: "different note" }, admin()),
    /Operation ID already used/
  );
  assert.equal(count(db, "inventory_lots"), 1);
  assert.equal(count(db, "inventory_events"), 1);
}));

test("inventory operations enforce permissions before writing", () => withDb((db) => {
  db.query(
    "INSERT INTO items (id, name, sku, category) VALUES ($1,$2,$3,$4)",
    ["item-1", "Protected Item", "PROTECTED", "QA"]
  );

  assert.throws(
    () => execute(db, {
      operationId: "op-no-permission",
      action: "receive",
      batch: { itemId: "item-1", quantity: 2 },
    }, { id: "viewer-1", role: "viewer", permissions: "[]" }),
    /Missing permission: stock.receive/
  );

  assert.equal(count(db, "inventory_lots"), 0);
  assert.equal(count(db, "inventory_events"), 0);
  assert.equal(count(db, "inventory_operations"), 0);
}));

test("inventory item operation updates existing shelf assignment without duplicate constraint failure", () => withDb((db) => {
  db.query(
    "INSERT INTO items (id, name, sku, category) VALUES ($1,$2,$3,$4)",
    ["item-1", "Shelf Item", "SHELF-ITEM", "QA"]
  );
  db.query(
    "INSERT INTO locations (id, name, label, zone) VALUES ($1,$2,$3,$4)",
    ["shelf-1", "Shelf 1", "Shelf 1", "Dry"]
  );
  db.query(
    "INSERT INTO item_locations (id, item_id, location_id, level_index, qty) VALUES ($1,$2,$3,$4,$5)",
    ["link-1", "item-1", "shelf-1", 0, 4]
  );

  execute(db, {
    operationId: "op-item-same-shelf",
    action: "item",
    item: { id: "item-1", name: "Shelf Item Updated", sku: "SHELF-ITEM" },
    location: { shelfId: "shelf-1", levelIndex: 2 },
    openingQuantity: 0,
  }, admin());

  assert.equal(count(db, "item_locations"), 1);
  const link = db.query("SELECT id, item_id, location_id, level_index, qty, deleted_at FROM item_locations").rows[0];
  assert.equal(link.id, "link-1");
  assert.equal(link.item_id, "item-1");
  assert.equal(link.location_id, "shelf-1");
  assert.equal(link.level_index, 2);
  assert.equal(link.qty, 4);
  assert.equal(link.deleted_at, null);
}));

test("inventory count operation rejects stale expected quantity without overwriting newer count", () => withDb((db) => {
  seedItemAndBatch(db);

  const first = execute(db, {
    operationId: "op-count-first",
    action: "count",
    batchId: "batch-1",
    expectedQuantity: 10,
    quantity: 7,
  }, admin());

  assert.equal(first.batch.remaining, 7);
  assert.throws(
    () => execute(db, {
      operationId: "op-count-stale",
      action: "count",
      batchId: "batch-1",
      expectedQuantity: 10,
      quantity: 4,
    }, admin()),
    /Batch changed/
  );

  const batch = db.query("SELECT remaining FROM inventory_lots WHERE id=$1", ["batch-1"]).rows[0];
  assert.equal(batch.remaining, 7);
  assert.equal(count(db, "inventory_events"), 1);
  assert.equal(count(db, "inventory_operations"), 1);
}));

test("inventory count creates the first batch without recording a receipt", () => withDb((db) => {
  db.query("INSERT INTO items (id, name, sku) VALUES ($1,$2,$3)", ["item-empty", "Empty Item", "EMPTY"]);
  const request = {
    operationId: "op-first-count",
    action: "count",
    itemId: "item-empty",
    quantity: 6,
    batchPatch: { received_date: "2026-10-12", expiry_date: "2027-01-31" },
  };
  const result = execute(db, request, { id: 1, role: "custom", permissions: ["stock.count"] });
  assert.equal(result.batch.item_id, "item-empty");
  assert.equal(result.batch.remaining, 6);
  assert.equal(result.batch.received_date, "2026-10-12");
  assert.equal(result.batch.expiry_date, "2027-01-31");
  const log = db.query("SELECT type,quantity,variance FROM inventory_events WHERE batch_id=$1", [result.batch.id]).rows[0];
  assert.deepEqual(log, { type: "count_adjust", quantity: 6, variance: 6 });
  assert.deepEqual(execute(db, request, { id: 1, role: "custom", permissions: ["stock.count"] }), result);
  const second = execute(db, { ...request, operationId: "op-second-first-count", quantity: 2, batchPatch: { expiry_date: "2027-02-28" } }, admin());
  assert.notEqual(second.batch.id, result.batch.id);
  assert.equal(count(db, "inventory_lots"), 2);
  assert.equal(count(db, "inventory_events"), 2);
}));

test("inventory discard creates a depleted first batch with expiration history", () => withDb((db) => {
  db.query("INSERT INTO items (id, name, sku) VALUES ($1,$2,$3)", ["item-discard", "Discard Item", "DISCARD"]);
  db.query("INSERT INTO inventory_balances (item_id,site_id,quantity) VALUES ($1,$2,$3)", ["item-discard", "local-main-site", 3]);
  const request = {
    operationId: "op-first-discard", action: "discard", itemId: "item-discard",
    quantity: 3, reason: "Expired", batchPatch: { expiry_date: "2026-10-10" },
  };
  const result = execute(db, request, { id: 1, role: "custom", permissions: ["stock.count"] });
  assert.equal(result.batch.item_id, "item-discard");
  assert.equal(result.batch.quantity, 3);
  assert.equal(result.batch.remaining, 0);
  assert.equal(result.batch.status, "depleted");
  assert.equal(result.batch.expiry_date, "2026-10-10");
  const log = db.query("SELECT quantity,reason,expiry_date,received_date,batch_note FROM inventory_events WHERE batch_id=$1", [result.batch.id]).rows[0];
  assert.equal(log.quantity, -3);
  assert.equal(log.reason, "Expired");
  assert.equal(log.expiry_date, "2026-10-10");
  assert.match(log.received_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(log.batch_note, "Created during inventory discard");
  const snapshot = db.query("SELECT meta FROM inventory_events WHERE batch_id=$1", [result.batch.id]).rows[0];
  assert.deepEqual(snapshot.meta, { qtyBefore: 3, qtyAfter: 0 });
  assert.deepEqual(execute(db, request, { id: 1, role: "custom", permissions: ["stock.count"] }), result);
  const second = execute(db, { ...request, operationId: "op-second-first-discard", quantity: 2 }, admin());
  assert.notEqual(second.batch.id, result.batch.id);
  assert.equal(second.batch.remaining, 0);
  assert.equal(count(db, "inventory_lots"), 2);
  assert.equal(count(db, "inventory_events"), 2);
}));

test("discard preserves before and after balances across later stock changes and replay", () => withDb(db => {
  seedItemAndBatch(db);
  db.query("UPDATE inventory_lots SET quantity=240,open_qty=240,remaining=240 WHERE id=$1", ["batch-1"]);
  const request = { operationId: "discard-balances", action: "discard", batchId: "batch-1", quantity: 100, reason: "Expired" };
  const result = execute(db, request, admin());
  assert.equal(result.batch.remaining, 140);
  assert.deepEqual(execute(db, request, admin()), result);
  execute(db, { operationId: "later-count", action: "count", batchId: "batch-1", quantity: 80, expectedQuantity: 140 }, admin());
  const logs = db.query("SELECT meta FROM inventory_events WHERE batch_id=$1 AND type='discard'", ["batch-1"]).rows;
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0].meta, { qtyBefore: 240, qtyAfter: 140 });
}));

test("inventory count creates a fresh batch when only depleted history exists", () => withDb((db) => {
  db.query("INSERT INTO items (id, name, sku) VALUES ($1,$2,$3)", ["item-recount", "Recount Item", "RECOUNT"]);
  db.query(
    "INSERT INTO inventory_lots (id,item_id,quantity,open_qty,remaining,status) VALUES ($1,$2,$3,$4,$5,$6)",
    ["old-depleted", "item-recount", 4, 4, 0, "depleted"]
  );
  const result = execute(db, {
    operationId: "op-recount-after-depleted", action: "count", itemId: "item-recount", quantity: 3,
    batchPatch: { received_date: "2026-10-13" },
  }, admin());
  assert.notEqual(result.batch.id, "old-depleted");
  assert.equal(result.batch.remaining, 3);
  assert.equal(count(db, "inventory_lots"), 2);
}));

test('inventory transfer moves stock between sites with paired audit records', () => withDb(db => {
  seedItemAndBatch(db);
  db.query(
    'INSERT INTO sites (id, company_id, name, code) VALUES ($1,$2,$3,$4)',
    ['site-2', 'local-company', 'QA Site Two', 'QA2']
  );
  const result = execute(db, {
    operationId: 'transfer-qa',
    action: 'transfer',
    siteId: 'local-main-site',
    batchId: 'batch-1',
    targetSiteId: 'site-2',
    quantity: 4,
    notes: 'QA transfer',
  }, admin());

  assert.equal(result.sourceBatch.remaining, 6);
  assert.equal(result.targetBatch.remaining, 4);
  assert.equal(result.targetBatch.site_id, 'site-2');
  const logs = db.query('SELECT site_id, type, quantity FROM inventory_events ORDER BY type').rows;
  assert.deepEqual(logs, [
    { site_id: 'site-2', type: 'transfer_in', quantity: 4 },
    { site_id: 'local-main-site', type: 'transfer_out', quantity: -4 },
  ]);
  assert.deepEqual(execute(db, {
    operationId: 'transfer-qa', action: 'transfer', siteId: 'local-main-site', batchId: 'batch-1', targetSiteId: 'site-2', quantity: 4, notes: 'QA transfer',
  }, admin()), result);
  assert.throws(() => execute(db, {
    operationId: 'transfer-too-much', action: 'transfer', siteId: 'local-main-site', batchId: 'batch-1', targetSiteId: 'site-2', quantity: 7,
  }, admin()), /exceeds available/);
}));

test('site shelf changes keep the item assignment at other sites', () => withDb(db => {
  seedItemAndBatch(db);
  db.query('INSERT INTO sites (id, company_id, name, code) VALUES ($1,$2,$3,$4)', ['site-2', 'local-company', 'QA Site Two', 'QA2']);
  db.query('INSERT INTO locations (id, site_id, name, label, zone, levels) VALUES ($1,$2,$3,$4,$5,$6)', ['main-shelf', 'local-main-site', 'Main A1', 'A1', 'Main', 1]);
  db.query('INSERT INTO locations (id, site_id, name, label, zone, levels) VALUES ($1,$2,$3,$4,$5,$6)', ['other-shelf', 'site-2', 'Other B1', 'B1', 'Other', 1]);

  execute(db, {
    operationId: 'main-shelf-assignment', action: 'item', siteId: 'local-main-site',
    item: { id: 'item-1', name: 'QA Item', sku: 'QA-ITEM' }, location: { shelfId: 'main-shelf', levelIndex: 0 },
  }, admin());
  execute(db, {
    operationId: 'other-shelf-assignment', action: 'item', siteId: 'site-2',
    item: { id: 'item-1', name: 'QA Item', sku: 'QA-ITEM' }, location: { shelfId: 'other-shelf', levelIndex: 0 },
  }, admin());
  execute(db, {
    operationId: 'other-shelf-unassignment', action: 'item', siteId: 'site-2',
    item: { id: 'item-1', name: 'QA Item', sku: 'QA-ITEM' }, location: { shelfId: null },
  }, admin());

  const activeLinks = db.query('SELECT location_id FROM item_locations WHERE item_id=$1 AND deleted_at IS NULL', ['item-1']).rows;
  assert.deepEqual(activeLinks, [{ location_id: 'main-shelf' }]);
}));

test("native count edits quantity and metadata atomically and replays once", () => withDb(db => {
  seedItemAndBatch(db);
  const request = { operationId: "native-count", action: "count", batchId: "batch-1", expectedQuantity: 10, quantity: 8,
    batchPatch: { notes: "Counted shelf", expiry_date: "2026-12-01" } };
  const first = execute(db, request, admin());
  assert.equal(first.batch.remaining, 8);
  assert.equal(first.batch.notes, "Counted shelf");
  assert.equal(first.batch.expiry_date, "2026-12-01");
  assert.deepEqual(execute(db, request, admin()), first);
  assert.equal(count(db, "inventory_events"), 1);
  assert.throws(() => execute(db, { ...request, operationId: "stale-edit", batchPatch: { notes: "Must not save" } }, admin()), /Batch changed/);
  assert.equal(db.query("SELECT notes FROM inventory_lots WHERE id=$1", ["batch-1"]).rows[0].notes, "Counted shelf");
  for (const patch of [{ item_id: "other" }, { expiry_date: "bad-date" }, { notes: 123 }, []]) {
    assert.throws(() => execute(db, { ...request, operationId: "bad-edit", expectedQuantity: 8, batchPatch: patch }, admin()), /Invalid/);
  }
  assert.equal(count(db, "inventory_operations"), 1);
  execute(db, { ...request, operationId: "clear-edit", expectedQuantity: 8, batchPatch: { notes: "", expiry_date: null } }, admin());
  assert.equal(db.query("SELECT notes,expiry_date FROM inventory_lots WHERE id=$1", ["batch-1"]).rows[0].notes, "");
  assert.equal(db.query("SELECT expiry_date FROM inventory_lots WHERE id=$1", ["batch-1"]).rows[0].expiry_date, null);
}));

test("inventory invoice operation creates header, lines, stock, and zero-quantity rows atomically", () => withDb((db) => {
  const result = execute(db, {
    operationId: "op-invoice-import",
    action: "invoice",
    invoice: {
      supplierName: "QA Supplier",
      invoiceNo: "INV-QA-1",
      invoiceDate: "2026-10-03",
      source: "qa-test",
    },
    rows: [
      {
        name: "Invoice Item A",
        sku: "INV-A",
        upc: "0029000073241",
        qty: 2,
        pack: 6,
        costPerCase: 12,
        costPrice: 2,
        dcSuggestedRetail: 3.5,
        _department: "QA Imported Dry",
      },
      {
        name: "Invoice Item B",
        sku: "INV-B",
        qty: 0,
        pack: 12,
        costPerCase: 24,
        costPrice: 2,
        _department: "QA Imported Frozen",
      },
    ],
  }, admin());

  assert.equal(result.created, 2);
  assert.equal(result.updated, 0);
  assert.equal(result.zeroQty, 1);
  assert.equal(result.total, 2);
  assert.equal(count(db, "inventory_documents"), 1);
  assert.equal(count(db, "inventory_document_lines"), 2);
  assert.equal(count(db, "items"), 2);
  assert.equal(count(db, "inventory_lots"), 0);
  assert.equal(count(db, "inventory_events"), 2);
  assert.equal(count(db, "inventory_operations"), 1);

  const balances = db.query(
    "SELECT inventory_balances.quantity FROM inventory_balances JOIN items ON items.id = inventory_balances.item_id ORDER BY items.sku"
  ).rows;
  assert.deepEqual(balances.map(row => row.quantity), [12, 0]);

  const header = db.query(
    "SELECT supplier_name, invoice_no, invoice_date, delivery_date, source, total_lines, total_value, zero_qty_count FROM inventory_documents"
  ).rows[0];
  assert.equal(header.supplier_name, "QA Supplier");
  assert.equal(header.invoice_no, "INV-QA-1");
  assert.equal(header.invoice_date, "2026-10-03");
  assert.equal(header.delivery_date, "2026-10-03");
  assert.equal(header.source, "qa-test");
  assert.equal(header.total_lines, 2);
  assert.equal(header.total_value, 24);
  assert.equal(header.zero_qty_count, 1);

  assert.equal(count(db, "inventory_lots"), 0);

  const categories = db.query("SELECT value FROM settings WHERE key=$1", ["categories"]).rows[0].value;
  assert.deepEqual(categories, ["QA Imported Dry", "QA Imported Frozen"]);
}));

test("inventory item edit persists numeric fields exactly", () => withDb((db) => {
  execute(db, {
    operationId: "op-item-create",
    action: "item",
    item: {
      id: "item-edit",
      name: "Editable Item",
      sku: "EDIT-1",
      category: "QA",
      retailPrice: 1.23,
      lowStockThreshold: 10,
    },
    openingQuantity: 1,
  }, admin());

  execute(db, {
    operationId: "op-item-edit",
    action: "item",
    item: {
      id: "item-edit",
      name: "Editable Item Updated",
      sku: "EDIT-1",
      category: "QA",
      retailPrice: 2.34,
      lowStockThreshold: 2,
      notes: "numeric edit regression",
    },
    openingQuantity: 0,
  }, admin());

  const item = db.query(
    "SELECT name, retail_price, low_stock_threshold, notes FROM items WHERE id=$1",
    ["item-edit"]
  ).rows[0];
  assert.equal(item.name, "Editable Item Updated");
  assert.equal(item.retail_price, 2.34);
  assert.equal(item.low_stock_threshold, 2);
  assert.equal(item.notes, "numeric edit regression");
  assert.equal(count(db, "inventory_lots"), 1);
}));

test("inventory invoice operation records distributor credits as negative stock movements", () => withDb((db) => {
  const receipt = execute(db, {
    operationId: "op-invoice-receipt",
    action: "invoice",
    invoice: { supplierName: "QA Supplier", invoiceNo: "INV-RECEIPT" },
    rows: [{ name: "Returnable Item", sku: "RETURNABLE", qty: 2, pack: 12, costPerCase: 24 }],
  }, admin());
  const itemId = receipt.invoice ? db.query("SELECT item_id FROM inventory_document_lines WHERE invoice_id=$1", [receipt.invoice.id]).rows[0].item_id : null;
  const credit = execute(db, {
    operationId: "op-invoice-credit",
    action: "invoice",
    invoice: { supplierName: "QA Supplier", invoiceNo: "INV-CREDIT" },
    rows: [{ name: "Returnable Item", sku: "RETURNABLE", qty: -1, pack: 12, costPerCase: -24 }],
  }, admin());

  assert.equal(credit.created, 0);
  assert.equal(credit.updated, 1);
  assert.equal(db.query("SELECT quantity FROM inventory_balances WHERE item_id=$1 AND site_id=$2", [itemId, "local-main-site"]).rows[0].quantity, 12);
  assert.deepEqual(db.query("SELECT type, quantity FROM inventory_events WHERE item_id=$1 ORDER BY created_at DESC LIMIT 1", [itemId]).rows[0], { type: "invoice_return", quantity: -12 });
  assert.equal(db.query("SELECT total_value FROM inventory_documents WHERE id=$1", [credit.invoice.id]).rows[0].total_value, -24);
}));

test("inventory invoice import keeps an existing item identity when a distributor SKU collides", () => withDb((db) => {
  db.query("INSERT INTO items (id, name, sku, barcode) VALUES ($1,$2,$3,$4)", ["barcode-match", "Barcode Match", "OLD-SKU", "000111"]);
  db.query("INSERT INTO items (id, name, sku, barcode) VALUES ($1,$2,$3,$4)", ["sku-owner", "SKU Owner", "NEW-SKU", "000222"]);

  const result = execute(db, {
    operationId: "op-invoice-sku-collision",
    action: "invoice",
    invoice: { supplierName: "QA Supplier", invoiceNo: "INV-SKU-COLLISION" },
    rows: [{
      name: "Barcode Match", sku: "NEW-SKU", upc: "000111", qty: 1, pack: 1, costPerCase: 5,
      _existing: { id: "barcode-match" },
    }],
  }, admin());

  assert.equal(result.updated, 1);
  assert.deepEqual(
    db.query("SELECT id, sku, barcode FROM items ORDER BY id").rows,
    [
      { id: "barcode-match", sku: "OLD-SKU", barcode: "000111" },
      { id: "sku-owner", sku: "NEW-SKU", barcode: "000222" },
    ]
  );
}));

test("inventory invoice operation rolls back all rows when one invoice row is malformed", () => withDb((db) => {
  assert.throws(
    () => execute(db, {
      operationId: "op-invoice-invalid",
      action: "invoice",
      invoice: { supplierName: "QA Supplier", invoiceNo: "INV-BAD" },
      rows: [
        { name: "Good Item", sku: "GOOD", qty: 1, pack: 1, costPerCase: 1 },
        { name: "Bad Item", sku: "BAD", qty: 1, pack: 1, costPerCase: -1 },
      ],
    }, admin()),
    /Invalid invoice quantity/
  );

  assert.equal(count(db, "inventory_documents"), 0);
  assert.equal(count(db, "inventory_document_lines"), 0);
  assert.equal(count(db, "items"), 0);
  assert.equal(count(db, "inventory_lots"), 0);
  assert.equal(count(db, "inventory_events"), 0);
  assert.equal(count(db, "inventory_operations"), 0);
}));

test('inventory CSV commits opening lots, balances and events once and rolls back an invalid file', () => withDb(db => {
  db.query("INSERT INTO departments (id,code,name) VALUES ('dep','01','Drinks')");
  const row = { name: 'Milk', sku: 'MILK', barcode: '4006381333931', departmentId: 'dep', quantity: 6, costPrice: 1.5, retailPrice: 2.5, lowStockThreshold: 0 };
  const request = { action: 'catalog-import', operationId: 'csv-1', rows: [row, { ...row, sku: 'JUICE', barcode: '', quantity: 0 }] };
  const run = (change = {}, user = admin()) => execute(db, { ...request, ...change }, user);
  for (const change of [{ quantity: -1 }, { quantity: '6units' }, { sku: 'milk' }, { barcode: row.barcode }, { departmentId: 'unknown' }]) {
    assert.throws(() => run({ rows: [row, { ...request.rows[1], ...change }] }));
    for (const table of ['items','inventory_events','inventory_lots','inventory_balances','inventory_operations']) assert.equal(count(db,table),0);
  }
  for (const missing of ['invoices.import', 'items.create', 'stock.receive']) {
    const permissions = ['invoices.import', 'items.create', 'stock.receive'].filter(p => p !== missing);
    assert.throws(() => run({}, admin({ role: 'custom', permissions })), e => e.status === 403);
  }
  assert.deepEqual(run(), { imported: 2 });
  assert.deepEqual(run(), { imported: 2 });
  assert.throws(() => run({ operationId: 'csv-2' }), e => e.status === 409);
  assert.equal(count(db,'items'),2);
  assert.equal(count(db,'inventory_lots'),1);
  assert.equal(count(db,'inventory_events'),1);
  assert.equal(db.query('SELECT quantity FROM inventory_balances').rows[0].quantity,6);
  assert.deepEqual(db.query("SELECT cost_price, retail_price, low_stock_threshold FROM items WHERE sku='MILK'").rows[0],
    {cost_price:1.5,retail_price:2.5,low_stock_threshold:0});
}));
