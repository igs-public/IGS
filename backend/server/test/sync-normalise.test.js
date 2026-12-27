"use strict";
/**
 * Sync payload contract tests.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalisePayload, normaliseInventoryEventMeta, getPK } = require("../routes/sync-helpers");
const syncRouter = require("../routes/sync");

// ── items ────────────────────────────────────────────────────────────────

test("items: maps every known camelCase field to its snake_case column", () => {
  const payload = {
    name: "Widget",
    sku: "SKU-1",
    barcode: "012345",
    caseBarcode: "099999",
    caseQty: 12,
    category: "Hardware",
    supplier: "Acme Co",
    retailPrice: 4.99,
    pricePerCase: 48.00,
    costPrice: 2.10,
    costPerCase: 20.00,
    dcSuggestedRetail: 5.49,
    grossMargin: 32.5,
    calcSuggestedRetail: 5.25,
    retailPriceOverride: true,
    lowStockThreshold: 5,
    notes: "fragile",
  };

  const out = normalisePayload("items", payload);

  assert.equal(out.name, "Widget");
  assert.equal(out.case_barcode, "099999");
  assert.equal(out.case_qty, 12);
  assert.equal(out.retail_price, 4.99);
  assert.equal(out.price_per_case, 48.00);
  assert.equal(out.cost_price, 2.10);
  assert.equal(out.cost_per_case, 20.00);
  assert.equal(out.dc_suggested_retail, 5.49);
  assert.equal(out.gross_margin, 32.5);
  assert.equal(out.calc_suggested_retail, 5.25);
  assert.equal(out.retail_price_override, true);
  assert.equal(out.low_stock_threshold, 5);
  assert.equal(out.notes, "fragile");
});

test("items: preserves metadata for SQLite persistence", () => {
  const out = normalisePayload("items", {
    name: "Widget",
    meta: { legacyField: "should survive" },
  });

  assert.deepEqual(out.meta, { legacyField: "should survive" });
  assert.ok(!("legacyField" in out));
});

test("items: drops an inline location object instead of persisting it on the item", () => {
  const out = normalisePayload("items", {
    name: "Widget",
    location: { zone: "A", shelf: "1", level: 2 },
  });

  assert.equal(out.location, undefined);
});

test("items: drops unknown/unsupported keys silently rather than storing them", () => {
  const out = normalisePayload("items", {
    name: "Widget",
    totallyMadeUpField: "ghost data",
  });

  assert.equal(out.totallyMadeUpField, undefined);
  assert.ok(!("totallyMadeUpField" in out));
});

test("items: empty-string date-like values coerce to null", () => {
  const out = normalisePayload("items", {
    name: "Widget",
    deletedAt: "",
  });

  assert.equal(out.deleted_at, null);
});

test("items: normalise nominal numeric fields and reject markup", () => {
  const out = normalisePayload("items", { caseQty: "12", lowStockThreshold: "5" });
  assert.equal(out.case_qty, 12);
  assert.equal(out.low_stock_threshold, 5);
  assert.throws(() => normalisePayload("items", { caseQty: "<img src=x>" }), /case_qty must be a finite number/);
});

// ── inventory_lots ──────────────────────────────────────────────────────────────

test("inventory_lots: maps itemId and flattened batch fields to their columns", () => {
  const out = normalisePayload("inventory_lots", {
    itemId: "item-123",
    expiryDate: "2026-12-01",
    receivedDate: "2026-08-01",
    openQty: 10,
    remaining: 7,
    costPrice: 3.25,
    costPerCase: 30.00,
    supplierId: "sup-1",
    batchNote: "handle with care",
  });

  assert.equal(out.item_id, "item-123");
  assert.equal(out.expiry_date, "2026-12-01");
  assert.equal(out.received_date, "2026-08-01");
  assert.equal(out.open_qty, 10);
  assert.equal(out.remaining, 7);
  assert.equal(out.cost_price, 3.25);
  assert.equal(out.cost_per_case, 30.00);
  assert.equal(out.supplier_id, "sup-1");
  assert.equal(out.notes, "handle with care");
});

test("inventory lots and events reject malformed sync dates", () => {
  assert.throws(() => normalisePayload("inventory_lots", { expiryDate: "2026-02-30" }), /expiry_date must be a valid date/);
  assert.throws(() => normalisePayload("inventory_lots", { expiryDate: "<img src=x>" }), /expiry_date must be YYYY-MM-DD/);
  assert.throws(() => normalisePayload("inventory_events", { receivedDate: "<img src=x>" }), /received_date must be YYYY-MM-DD/);
});

test("inventory event snapshot metadata is numeric or rejected", () => {
  assert.deepEqual(normaliseInventoryEventMeta({ qtyBefore: "5", qtyAfter: 3, note: "count" }), { qtyBefore: 5, qtyAfter: 3, note: "count" });
  assert.throws(() => normaliseInventoryEventMeta({ qtyBefore: "<img src=x>" }), /meta.qtyBefore must be a finite number/);
});

test("inventory_lots: itemId survives a partial edit payload (regression guard for d8cbfbc)", () => {
  const out = normalisePayload("inventory_lots", {
    itemId: "item-123",
    quantity: 4,
  });

  assert.equal(out.item_id, "item-123");
  assert.equal(out.quantity, 4);
});

test("inventory_lots: preserves metadata for SQLite persistence", () => {
  const out = normalisePayload("inventory_lots", {
    itemId: "item-123",
    meta: { extra: "kept" },
  });

  assert.deepEqual(out.meta, { extra: "kept" });
});

// ── item_locations ───────────────────────────────────────────────────────

test("item_locations: maps itemId, locationId, and levelIndex correctly", () => {
  const out = normalisePayload("item_locations", {
    itemId: "item-123",
    locationId: "loc-1",
    batchId: "batch-9",
    levelIndex: 2,
    qty: 5,
  });

  assert.equal(out.item_id, "item-123");
  assert.equal(out.location_id, "loc-1");
  assert.equal(out.batch_id, "batch-9");
  assert.equal(out.level_index, 2);
  assert.equal(out.qty, 5);
});

test("item_locations: level_index of 0 is preserved, not treated as falsy/missing", () => {
  const out = normalisePayload("item_locations", {
    itemId: "item-123",
    locationId: "loc-1",
    levelIndex: 0,
  });

  assert.equal(out.level_index, 0);
});

// ── inventory_document_lines ───────────────────────────────────────────────────────

test("inventory_documents: maps imported invoice metadata to durable columns", () => {
  const out = normalisePayload("inventory_documents", {
    id: "invoice-1",
    supplierId: "supplier-1",
    supplierName: "QA Supplier",
    invoiceNo: "INV-123",
    invoiceDate: "2026-10-03",
    deliveryDate: "2026-10-04",
    source: "qa-import",
    rowCount: 3,
    totalCost: 42.5,
    zeroQtyCount: 1,
  });

  assert.equal(out.supplier_id, "supplier-1");
  assert.equal(out.supplier_name, "QA Supplier");
  assert.equal(out.invoice_no, "INV-123");
  assert.equal(out.invoice_date, "2026-10-03");
  assert.equal(out.delivery_date, "2026-10-04");
  assert.equal(out.source, "qa-import");
  assert.equal(out.total_lines, 3);
  assert.equal(out.total_value, 42.5);
  assert.equal(out.zero_qty_count, 1);
});

test("inventory_document_lines: maps invoice detail fields and deletedAt to server columns", () => {
  const out = normalisePayload("inventory_document_lines", {
    id: "line-1",
    invoiceId: "invoice-1",
    itemId: "item-1",
    sku: "SKU-1",
    name: "Widget",
    qtyOrdered: 3,
    qtyReceived: 2,
    unitCost: 4.25,
    deletedAt: "2026-09-25T10:00:00.000Z",
  });

  assert.equal(out.id, "line-1");
  assert.equal(out.invoice_id, "invoice-1");
  assert.equal(out.item_id, "item-1");
  assert.equal(out.qty_ordered, 3);
  assert.equal(out.qty_received, 2);
  assert.equal(out.unit_cost, 4.25);
  assert.equal(out.deleted_at, "2026-09-25T10:00:00.000Z");
});

// ── settings ─────────────────────────────────────────────────────────────

test("settings: getPK returns 'key', not 'id' (regression guard for 2026-07-24 bug)", () => {
  assert.equal(getPK("settings"), "key");
});

test("settings: all other tables default to 'id' as their primary key", () => {
  assert.equal(getPK("items"), "id");
  assert.equal(getPK("inventory_lots"), "id");
  assert.equal(getPK("item_locations"), "id");
});

test("pull table filter preserves dependency order and rejects unknown tables", () => {
  assert.equal(syncRouter.requestedSyncTables({}).includes("pos_sales"), false);
  assert.equal(syncRouter.requestedSyncTables({}).includes("pos_imports"), false);

  assert.deepEqual(
    syncRouter.requestedSyncTables({ tables: "items,settings,item_locations" }),
    ["settings", "items", "item_locations"]
  );

  assert.throws(
    () => syncRouter.requestedSyncTables({ tables: "items,not_a_table" }),
    /Invalid sync table/
  );
});

test("pull item list view uses the trimmed item column set only when requested", () => {
  assert.equal(syncRouter.syncSelectColumns("suppliers", { itemView: "list" }), "*");
  assert.equal(syncRouter.syncSelectColumns("items", {}), "*");
  assert.match(syncRouter.syncSelectColumns("items", { itemView: "list" }), /low_stock_threshold/);
  assert.doesNotMatch(syncRouter.syncSelectColumns("items", { itemView: "list" }), /notes/);
  assert.doesNotMatch(syncRouter.syncSelectColumns("items", { itemView: "list" }), /meta/);
});

test("settings: normalisePayload keeps key/value, drops unknown keys", () => {
  const out = normalisePayload("settings", {
    key: "lowStockDefaultThreshold",
    value: { enabled: true, threshold: 5 },
    bogusField: "should be dropped",
  });

  assert.equal(out.key, "lowStockDefaultThreshold");
  assert.deepEqual(out.value, { enabled: true, threshold: 5 });
  assert.ok(!("bogusField" in out));
});

test("settings: maps camelCase updatedAt to updated_at", () => {
  const out = normalisePayload("settings", {
    key: "lowStockDefaultThreshold",
    value: { enabled: true },
    updatedAt: "2026-08-15T00:00:00.000Z",
  });

  assert.equal(out.updated_at, "2026-08-15T00:00:00.000Z");
  assert.ok(!("updatedAt" in out));
});

// ── browser field preservation ─────────────────────────────────────────

test("suppliers: maps browser contactName to server contact", () => {
  const out = normalisePayload("suppliers", {
    name: "Acme",
    contactName: "Dana",
    phone: "555-0100",
  });

  assert.equal(out.name, "Acme");
  assert.equal(out.contact, "Dana");
  assert.equal(out.phone, "555-0100");
});

test("locations: preserves shelf-map geometry and derives required name from label", () => {
  const out = normalisePayload("locations", {
    id: "loc-1",
    label: "Walk-in A",
    zone: "Cooler",
    x: 10,
    y: 20,
    w: 120,
    h: 60,
    levels: 4,
    barcode: "SHELF-1",
    color: "#22c55e",
    notes: "Top shelf",
  });

  assert.equal(out.name, "Walk-in A");
  assert.equal(out.label, "Walk-in A");
  assert.equal(out.zone, "Cooler");
  assert.equal(out.x, 10);
  assert.equal(out.levels, 4);
  assert.equal(out.barcode, "SHELF-1");
  assert.equal(out.color, "#22c55e");
  assert.equal(out.notes, "Top shelf");
});

test("logs: maps browser qty and timestamps to server columns", () => {
  const stock = normalisePayload("inventory_events", {
    itemId: "item-1",
    batchId: "batch-1",
    type: "count_adjust",
    qty: 3,
    variance: -2,
    reason: "Count",
    loggedAt: "2026-09-24T01:00:00.000Z",
  });
  const discard = normalisePayload("inventory_events", {
    itemId: "item-1",
    qty: 1,
    discardedAt: "2026-09-24T02:00:00.000Z",
  });

  assert.equal(stock.item_id, "item-1");
  assert.equal(stock.batch_id, "batch-1");
  assert.equal(stock.quantity, 3);
  assert.equal(stock.variance, -2);
  assert.equal(stock.reason, "Count");
  assert.equal(stock.created_at, "2026-09-24T01:00:00.000Z");
  assert.equal(discard.quantity, 1);
  assert.equal(discard.created_at, "2026-09-24T02:00:00.000Z");
});

test("print_queue and pos snapshots preserve local module fields", () => {
  const job = normalisePayload("print_queue", {
    id: "job-1",
    itemId: "item-1",
    labelData: { name: "Widget" },
    status: "printed",
    copies: 2,
  });
  const snapshot = normalisePayload("pos_imports", {
    id: "snap-1",
    filename: "plu.csv",
    rowCount: 1,
    rows: [{ upc: "123" }],
  });

  assert.equal(job.item_id, "item-1");
  assert.deepEqual(job.label_data, { name: "Widget" });
  assert.equal(job.status, "printed");
  assert.equal(snapshot.row_count, 1);
  assert.deepEqual(snapshot.rows, [{ upc: "123" }]);
});

test("order_history preserves full weekly order documents", () => {
  const out = normalisePayload("order_history", {
    id: "order-1",
    supplierId: "sup-1",
    supplierName: "Acme",
    orderDate: "2026-09-24",
    lines: [{ itemId: "item-1", orderTotal: 12 }],
    status: "pending",
  });

  assert.equal(out.supplier_id, "sup-1");
  assert.equal(out.supplier_name, "Acme");
  assert.equal(out.order_date, "2026-09-24");
  assert.deepEqual(out.lines, [{ itemId: "item-1", orderTotal: 12 }]);
  assert.equal(out.status, "pending");
});
