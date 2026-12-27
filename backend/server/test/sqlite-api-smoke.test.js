"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function clearServerModules() {
  for (const relative of [
    "../db/sqlite/pool",
    "../db/pool",
    "../db/initialize",
    "../middleware/session",
    "../routes/auth",
    "../routes/settings",
    "../routes/master-data",
    "../routes/suppliers",
    "../routes/locations",
    "../routes/items",
    "../routes/inventory_lots",
    "../routes/stock",
    "../routes/consumption",
    "../routes/discards",
    "../routes/sync",
    "../index",
  ]) {
    try { delete require.cache[require.resolve(relative)]; } catch {}
  }
}

function closeSqlitePool() {
  try {
    const poolPath = require.resolve("../db/pool");
    const pool = require.cache[poolPath]?.exports;
    if (pool && typeof pool.close === "function") pool.close();
  } catch {}
}

async function jsonRequest(base, path, options = {}) {
  const res = await fetch(base + path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const body = await res.json();
  assert.equal(res.ok, true, `${options.method || "GET"} ${path}: ${JSON.stringify(body)}`);
  return body;
}

function getCookie(setCookie) {
  return String(setCookie || '').split(';')[0];
}

async function setupAdmin(base, password = "admin-pass") {
  const res = await fetch(base + "/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password, displayName: "Admin" }),
  });
  const body = await res.json();
  assert.equal(res.status, 201, JSON.stringify(body));
  return getCookie(res.headers.get("set-cookie"));
}

test("sqlite server supports core inventory API flows", async () => {
  const oldSqlitePath = process.env.SQLITE_DB_PATH;
  const oldSecret = process.env.SESSION_SECRET;
  const oldDisableAuth = process.env.DISABLE_AUTH;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-api-smoke-"));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, "igs.sqlite");
    process.env.SESSION_SECRET = "test-secret";
    process.env.DISABLE_AUTH = "false";
    clearServerModules();

    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${server.address().port}`;
    const health = await jsonRequest(base, "/api/health");
    assert.equal(health.app_version, require("../package.json").version);
    for (const page of ['/app.html', '/phone.html']) {
      const response = await fetch(base + page, { redirect: 'manual' });
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { ok: false, error: 'Not found' });
    }

    const unauthSync = await fetch(base + "/api/sync/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: "test-client", ops: [] }),
      redirect: "manual",
    });
    assert.equal(unauthSync.status, 401);
    assert.match(unauthSync.headers.get("content-type") || "", /^application\/json/);
    const unauthRequestId = unauthSync.headers.get("x-request-id");
    assert.match(unauthRequestId, /^[0-9a-f-]{36}$/i);
    const unauthBody = await unauthSync.json();
    assert.equal(unauthBody.ok, false);
    assert.equal(unauthBody.requestId, unauthRequestId);

    const cookie = await setupAdmin(base);
    assert.match(cookie, /^connect\.sid=/);

    const department = await jsonRequest(base, "/api/departments", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ code: "900", name: "Grocery" }),
    });
    const subdepartment = await jsonRequest(base, "/api/departments", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ code: "901", name: "Pantry", parentId: department.data.id }),
    });
    assert.equal(subdepartment.data.parent_id, department.data.id);
    const duplicateCode = await fetch(base + "/api/departments", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ code: "901", name: "Duplicate code" }),
    });
    assert.equal(duplicateCode.status, 409);
    assert.equal((await jsonRequest(base, "/api/departments", { headers: { cookie } })).data.length, 2);

    const meRes = await fetch(base + "/api/auth/me", {
      headers: { cookie },
    });
    const meBody = await meRes.json();
    assert.equal(meRes.status, 200);
    assert.equal(meBody.authenticated, true);

    assert.deepEqual(await jsonRequest(base, "/api/settings", { headers: { cookie } }), {
      ok: true,
      data: { discardReasons: ["Expired", "Damaged", "Recalled", "Spoiled", "In-house consumption", "Other"] },
    });

    const savedSetting = await jsonRequest(base, "/api/settings/uiTheme", {
      method: "PUT",
      headers: { cookie },
      body: JSON.stringify({ value: { mode: "dark" } }),
    });
    assert.deepEqual(savedSetting.data.value, { mode: "dark" });

    const settings = await jsonRequest(base, "/api/settings", { headers: { cookie } });
    assert.deepEqual(settings.data.uiTheme, { mode: "dark" });

    const supplier = await jsonRequest(base, "/api/suppliers", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "sup-1",
        name: "Acme",
        contactName: "Sam Buyer",
        email: "sam@example.test",
        phone: "555-0100",
        notes: "primary dry goods",
      }),
    });
    assert.equal(supplier.data.id, "sup-1");
    assert.equal(supplier.data.contact, "Sam Buyer");

    const suppliers = await jsonRequest(base, "/api/suppliers", { headers: { cookie } });
    assert.equal(suppliers.data.length, 1);
    assert.equal(suppliers.data[0].name, "Acme");

    const location = await jsonRequest(base, "/api/locations", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "loc-1",
        label: "Shelf A",
        zone: "Dry",
        x: 10,
        y: 20,
        w: 30,
        h: 40,
        levels: 5,
        barcode: "LOC-A",
      }),
    });
    assert.equal(location.data.id, "loc-1");
    assert.equal(location.data.name, "Shelf A");
    assert.equal(location.data.zone, "Dry");

    assert.deepEqual(await jsonRequest(base, "/api/items", { headers: { cookie } }), { ok: true, data: [] });

    const created = await jsonRequest(base, "/api/items", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "item-1",
        name: "Widget",
        sku: "W-1",
        barcode: "001234567890",
        caseBarcode: "10012345678907",
        caseQty: 12,
        category: "Test",
        departmentId: department.data.id,
        subdepartmentId: subdepartment.data.id,
        supplier: "Acme",
        supplierId: "sup-1",
        retailPrice: 4.99,
        costPrice: 2.49,
        lowStockThreshold: 6,
        notes: "keep cold",
        tags: ["a"],
        meta: { source: "api-test" },
      }),
    });
    assert.equal(created.data.id, "item-1");
    assert.deepEqual(created.data.tags, ["a"]);
    assert.deepEqual(created.data.meta, { source: "api-test" });
    assert.equal(created.data.case_barcode, "10012345678907");
    assert.equal(created.data.case_qty, 12);
    assert.equal(created.data.retail_price, 4.99);
    assert.equal(created.data.cost_price, 2.49);
    assert.equal(created.data.low_stock_threshold, 6);
    assert.equal(created.data.department_id, department.data.id);
    assert.equal(created.data.subdepartment_id, subdepartment.data.id);

    const items = await jsonRequest(base, "/api/items", { headers: { cookie } });
    assert.equal(items.data.length, 1);
    assert.equal(items.data[0].name, "Widget");
    assert.equal(items.data[0].supplier, "Acme");
    assert.equal(items.data[0].supplier_id, "sup-1");
    assert.equal(items.data[0].notes, "keep cold");

    const listItems = await jsonRequest(base, "/api/items?view=list", { headers: { cookie } });
    assert.equal(listItems.data.length, 1);
    assert.equal(listItems.data[0].name, "Widget");
    assert.equal(listItems.data[0].barcode, "001234567890");
    assert.equal(listItems.data[0].low_stock_threshold, 6);
    assert.equal(listItems.data[0].department_code, "900");
    assert.equal(listItems.data[0].subdepartment_code, "901");
    assert.equal(Object.prototype.hasOwnProperty.call(listItems.data[0], "notes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(listItems.data[0], "meta"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(listItems.data[0], "tags"), false);

    const lookupByBarcode = await jsonRequest(base, "/api/items/lookup?q=001234567890&exact=1", { headers: { cookie } });
    assert.equal(lookupByBarcode.data.length, 1);
    assert.equal(lookupByBarcode.data[0].id, "item-1");
    assert.equal(lookupByBarcode.data[0].on_hand, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(lookupByBarcode.data[0], "notes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(lookupByBarcode.data[0], "meta"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(lookupByBarcode.data[0], "tags"), false);
    assert.equal(JSON.stringify(lookupByBarcode).length < 5000, true);

    const lookupByCaseBarcode = await jsonRequest(base, "/api/items/lookup?q=10012345678907&exact=1", { headers: { cookie } });
    assert.equal(lookupByCaseBarcode.data[0].id, "item-1");
    const lookupByScannerVariant = await jsonRequest(base, "/api/items/lookup?q=0001234567890&exact=1", { headers: { cookie } });
    assert.equal(lookupByScannerVariant.data[0].id, "item-1");
    const lookupByNormalizedSku = await jsonRequest(base, "/api/items/lookup?q=w1&exact=1", { headers: { cookie } });
    assert.equal(lookupByNormalizedSku.data[0].id, "item-1");
    const lookupByName = await jsonRequest(base, "/api/items/lookup?q=widget", { headers: { cookie } });
    assert.equal(lookupByName.data[0].id, "item-1");
    const lookupByPartialBarcode = await jsonRequest(base, "/api/items/lookup?q=23456789", { headers: { cookie } });
    assert.equal(lookupByPartialBarcode.data[0].id,"item-1");
    assert.deepEqual((await jsonRequest(base, "/api/items/lookup?q=23456789&exact=1", { headers: { cookie } })).data,[]);
    assert.deepEqual((await jsonRequest(base, "/api/items/lookup?q=%25_", { headers: { cookie } })).data,[],'LIKE metacharacters are literal');
    assert.deepEqual((await jsonRequest(base, "/api/items/lookup?q=no-such-item&exact=1", { headers: { cookie } })).data, []);

    const bulkItems = await jsonRequest(base, "/api/items/bulk", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        items: [{
          id: "item-bulk-1",
          name: "Bulk Widget",
          barcode: "001234567899",
          category: "Bulk Category",
          lowStockThreshold: 3,
        }],
      }),
    });
    assert.equal(bulkItems.data.length, 1);
    assert.equal(bulkItems.data[0].id, "item-bulk-1");
    assert.equal(bulkItems.data[0].low_stock_threshold, 3);

    const pagedItems = await jsonRequest(base, "/api/items?view=list&limit=1&offset=0", { headers: { cookie } });
    assert.equal(pagedItems.data.length, 1);
    assert.deepEqual(pagedItems.pagination, { limit: 1, offset: 0, count: 1, hasMore: true });
    assert.equal((await fetch(base + "/api/items?limit=501", { headers: { cookie } })).status, 400);
    const cursorPageOne = await jsonRequest(base, "/api/items?view=list&limit=1&cursor=", { headers: { cookie } });
    assert.equal(cursorPageOne.data.length, 1);
    assert.equal(cursorPageOne.pagination.hasMore, true);
    assert.ok(cursorPageOne.pagination.nextCursor);
    const cursorPageTwo = await jsonRequest(base, `/api/items?view=list&limit=1&cursor=${encodeURIComponent(cursorPageOne.pagination.nextCursor)}`, { headers: { cookie } });
    assert.equal(cursorPageTwo.data.length, 1);
    assert.notEqual(cursorPageTwo.data[0].id, cursorPageOne.data[0].id);
    assert.equal((await fetch(base + "/api/items?limit=1&offset=0&cursor=", { headers: { cookie } })).status, 400);

    const bulkIds = await jsonRequest(base, "/api/items/bulk?return=ids", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        items: [{
          id: "item-bulk-id-1",
          name: "Bulk ID Widget",
          barcode: "001234567898",
        }],
      }),
    });
    assert.deepEqual(bulkIds.data, ["item-bulk-id-1"]);

    const batch = await jsonRequest(base, "/api/inventory-lots", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "batch-1",
        itemId: "item-1",
        quantity: 10,
        openQty: 10,
        remaining: 10,
        status: "open",
        unitCost: 2.5,
        expiryDate: "2026-12-31",
        supplier: "Acme",
        location: "Shelf A",
        meta: { source: "receive" },
      }),
    });
    assert.equal(batch.data.id, "batch-1");
    assert.equal(batch.data.quantity, 10);
    assert.equal(batch.data.item_id, "item-1");
    assert.equal(batch.data.open_qty, 10);
    assert.equal(batch.data.unit_cost, 2.5);
    assert.equal(batch.data.expiry_date, "2026-12-31");
    assert.deepEqual(batch.data.meta, { source: "receive" });

    const inventory_lots = await jsonRequest(base, "/api/inventory-lots?item_id=item-1", { headers: { cookie } });
    assert.equal(inventory_lots.data.length, 1);
    const pagedBatches = await jsonRequest(base, "/api/inventory-lots?item_id=item-1&limit=1", { headers: { cookie } });
    assert.deepEqual(pagedBatches.pagination, { limit: 1, offset: 0, count: 1, hasMore: false });

    const itemLocation = await jsonRequest(base, "/api/item-locations", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "item-loc-1",
        itemId: "item-1",
        locationId: "loc-1",
        batchId: "batch-1",
        levelIndex: 2,
        qty: 7,
      }),
    });
    assert.equal(itemLocation.data.item_id, "item-1");
    assert.equal(itemLocation.data.location_id, "loc-1");
    assert.equal(itemLocation.data.level_index, 2);

    const links = await jsonRequest(base, "/api/item-locations?location_id=loc-1", { headers: { cookie } });
    assert.equal(links.data.length, 1);

    const invoice = await jsonRequest(base, "/api/invoices", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "inv-1",
        supplierId: "sup-1",
        invoiceDate: "2026-09-29",
        totalLines: 1,
        totalValue: 24.9,
        status: "imported",
      }),
    });
    assert.equal(invoice.data.id, "inv-1");
    assert.equal(invoice.data.supplier_id, "sup-1");
    assert.equal(invoice.data.invoice_date, "2026-09-29");
    const pagedInvoices = await jsonRequest(base, "/api/invoices?limit=1", { headers: { cookie } });
    assert.deepEqual(pagedInvoices.pagination, { limit: 1, offset: 0, count: 1, hasMore: false });

    const invoiceLines = await jsonRequest(base, "/api/invoices/inv-1/lines", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        lines: [{
          id: "line-1",
          invoiceId: "inv-1",
          itemId: "item-1",
          sku: "W-1",
          name: "Widget",
          qtyOrdered: 10,
          qtyReceived: 10,
          unitCost: 2.49,
        }],
      }),
    });
    assert.equal(invoiceLines.applied, 1);

    const readLines = await jsonRequest(base, "/api/invoices/inv-1/lines", { headers: { cookie } });
    assert.equal(readLines.lines.length, 1);
    assert.equal(readLines.lines[0].item_id, "item-1");

    const order = await jsonRequest(base, "/api/orders", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "order-1",
        supplierId: "sup-1",
        supplierName: "Acme",
        orderDate: "2026-09-30",
        qty: 10,
        unitCost: 2.49,
        lines: [{ itemId: "item-1", qty: 10 }],
        status: "pending",
      }),
    });
    assert.equal(order.data.id, "order-1");
    assert.equal(order.data.supplier_id, "sup-1");
    assert.deepEqual(order.data.lines, [{ itemId: "item-1", qty: 10 }]);

    const printJob = await jsonRequest(base, "/api/print", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "print-1",
        itemId: "item-1",
        labelData: { name: "Widget", barcode: "001234567890" },
        copies: 2,
        requestedBy: "test",
      }),
    });
    assert.equal(printJob.data.id, "print-1");
    assert.deepEqual(printJob.data.label_data, { name: "Widget", barcode: "001234567890" });

    const printQueue = await jsonRequest(base, "/api/print?status=pending", { headers: { cookie } });
    assert.equal(printQueue.data.length, 1);

    const reconciliation = await jsonRequest(base, "/api/pos/reconciliations", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "rec-1",
        date_from: "2026-09-01",
        date_to: "2026-09-30",
        period_days: 30,
        rows: [{ itemId: "item-1", variance: 0 }],
      }),
    });
    assert.equal(reconciliation.id, "rec-1");

    const reconciliationRead = await jsonRequest(base, "/api/pos/reconciliations/rec-1", { headers: { cookie } });
    assert.equal(reconciliationRead.reconciliation.id, "rec-1");

    const stock = await jsonRequest(base, "/api/stock", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "stock-1",
        item_id: "item-1",
        batch_id: "batch-1",
        type: "receive",
        quantity: 10,
      }),
    });
    assert.equal(stock.data.id, "stock-1");
    assert.equal(stock.data.user_id, 1);

    const countStock = await jsonRequest(base, "/api/stock", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "stock-count-1",
        item_id: "item-1",
        batch_id: "batch-1",
        type: "count_adjust",
        quantity: 3,
      }),
    });
    assert.equal(countStock.data.id, "stock-count-1");

    const consumption = await jsonRequest(base, "/api/consumption", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "consumption-1",
        item_id: "item-1",
        batch_id: "batch-1",
        quantity: 2,
      }),
    });
    assert.equal(consumption.data.id, "consumption-1");
    assert.equal(consumption.data.user_id, 1);

    const discard = await jsonRequest(base, "/api/discards", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "discard-1",
        item_id: "item-1",
        batch_id: "batch-1",
        quantity: 1,
        reason: "damaged",
      }),
    });
    assert.equal(discard.data.id, "discard-1");
    assert.equal(discard.data.user_id, 1);

    const stockAudit = await jsonRequest(base, "/api/stock", { headers: { cookie } });
    const stockRow = stockAudit.data.find(row => row.id === "stock-1");
    assert.equal(stockRow.user_id, 1);
    assert.equal(stockRow.user_username, "admin");
    assert.equal(stockRow.user_display_name, "Admin");
    assert.equal(stockRow.user_role, "admin");
    const pagedStock = await jsonRequest(base, "/api/stock?limit=1", { headers: { cookie } });
    assert.equal(pagedStock.pagination.limit, 1);
    assert.equal(pagedStock.pagination.hasMore, true);

    const consumptionAudit = await jsonRequest(base, "/api/consumption", { headers: { cookie } });
    const consumptionRow = consumptionAudit.data.find(row => row.id === "consumption-1");
    assert.equal(consumptionRow.user_username, "admin");
    assert.equal(consumptionRow.user_display_name, "Admin");

    const discardAudit = await jsonRequest(base, "/api/discards", { headers: { cookie } });
    const discardRow = discardAudit.data.find(row => row.id === "discard-1");
    assert.equal(discardRow.user_username, "admin");
    assert.equal(discardRow.user_display_name, "Admin");
    assert.equal(discardRow.expiry_date, "2026-12-31");

    const itemDiscards = await jsonRequest(base, "/api/discards?item_id=item-1", { headers: { cookie } });
    assert.equal(itemDiscards.data.find(row => row.id === "discard-1").expiry_date, "2026-12-31");

    await jsonRequest(base, "/api/pos/snapshots", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "snap-1",
        filename: "plu.txt",
        rows: [{ upc: "001234567890", quantity: 1, description: "Widget", revenue: 20 }],
        reportDate: "2026-09-30",
      }),
    });
    const snapshotRead = await jsonRequest(base, "/api/pos/snapshots/snap-1", { headers: { cookie } });
    assert.deepEqual(snapshotRead.snapshot.rows, [{ upc: "001234567890", quantity: 1 }]);
    assert.equal(snapshotRead.snapshot.site_id, "local-main-site");

    const salesBatch = await jsonRequest(base, "/api/pos/sales/batch", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        entries: [{
          id: "sale-1",
          snapshotId: "snap-1",
          upc: "001234567890",
          description: "Widget",
          itemId: "item-1",
          itemName: "Widget",
          qtySold: 1,
          cumulativeQty: 1,
          loggedAt: "2026-09-30T12:00:00.000Z",
        }, {
          id: "sale-2",
          snapshotId: "snap-1",
          upc: "\"00000000001234567890\"",
          description: "Widget padded PLU",
          itemId: null,
          itemName: null,
          qtySold: 7,
          cumulativeQty: 7,
          loggedAt: new Date().toISOString(),
        }, {
          id: "sale-unrelated",
          snapshotId: "snap-1",
          upc: "999999999999",
          description: "Unrelated",
          itemId: null,
          itemName: null,
          qtySold: 99,
          cumulativeQty: 99,
          loggedAt: new Date().toISOString(),
        }],
      }),
    });
    assert.equal(salesBatch.inserted, 3, JSON.stringify(salesBatch.errors || []));

    const fastSalesBatch = await jsonRequest(base, "/api/pos/sales/batch?conflict=skip", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        entries: [{
          id: "sale-fast-1",
          snapshotId: "snap-1",
          upc: "001234567890",
          description: "Widget",
          itemId: "item-1",
          itemName: "Widget",
          qtySold: 2,
          cumulativeQty: 10,
          loggedAt: new Date().toISOString(),
        }],
      }),
    });
    assert.equal(fastSalesBatch.inserted, 1, JSON.stringify(fastSalesBatch.errors || []));

    const backfillSales = await jsonRequest(base, "/api/pos/sales/backfill", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        snapshotId: "snap-1",
        mappings: [{ upc: "999999999999", itemId: "item-1", itemName: "Widget" }],
      }),
    });
    assert.equal(backfillSales.updated, 1);
    const backfilledSales = await jsonRequest(base, "/api/pos/sales?snapshotId=snap-1", { headers: { cookie } });
    assert.equal(backfilledSales.sales.find(row => row.id === "sale-unrelated").item_id, "item-1");

    const reconciliationReport = await jsonRequest(base, "/api/pos/reconciliation/report", { headers: { cookie } });
    const reconciliationRow = reconciliationReport.data.rows.find(row => row.itemId === "item-1");
    assert.ok(reconciliationRow, JSON.stringify(reconciliationReport.data));
    assert.equal(reconciliationRow.received, 10, 'receive ledger entries contribute to reconciliation');
    assert.equal(reconciliationRow.sold, 102);
    assert.equal(reconciliationRow.adjustments, -3, 'known consumption and discard reduce expected stock');
    assert.equal(reconciliationRow.expected, -95);
    assert.equal(reconciliationReport.data.unmatched.find(row => row.upc === "\"00000000001234567890\"").qtySold, 7);
    assert.equal(Object.prototype.hasOwnProperty.call(reconciliationReport.data.snapshots[0], "rows"), false);

    const movements = await jsonRequest(base, "/api/items/item-1/movements?range=1y", { headers: { cookie } });
    assert.equal(movements.data.totals.received, 10);
    assert.equal(movements.data.totals.counted, 3);
    assert.equal(movements.data.totals.discarded, 1);
    assert.equal(movements.data.totals.sold, 109);
    assert.equal(movements.data.events.length, 0);
    assert.equal(movements.data.points.some(point => Number(point.sold) > 0), true);

    const detailedMovements = await jsonRequest(base, "/api/items/item-1/movements?range=1y&includeEvents=1&eventsLimit=2", { headers: { cookie } });
    assert.equal(detailedMovements.data.events.length, 2);
    assert.equal(detailedMovements.data.eventsTotal >= 6, true);
    assert.equal(detailedMovements.data.eventsTruncated, true);

    await jsonRequest(base, "/api/stock/stock-1", { method: "DELETE", headers: { cookie } });
    await jsonRequest(base, "/api/stock/stock-count-1", { method: "DELETE", headers: { cookie } });
    await jsonRequest(base, "/api/consumption/consumption-1", { method: "DELETE", headers: { cookie } });
    await jsonRequest(base, "/api/discards/discard-1", { method: "DELETE", headers: { cookie } });
    await jsonRequest(base, "/api/print/print-1", { method: "DELETE", headers: { cookie } });
    await jsonRequest(base, "/api/pos/sales/by-snapshot/snap-1", { method: "DELETE", headers: { cookie } });

    const stockAfterDelete = await jsonRequest(base, "/api/stock", { headers: { cookie } });
    assert.equal(stockAfterDelete.data.some(row => row.id === "stock-1"), false);
    const consumptionAfterDelete = await jsonRequest(base, "/api/consumption", { headers: { cookie } });
    assert.equal(consumptionAfterDelete.data.some(row => row.id === "consumption-1"), false);
    const discardsAfterDelete = await jsonRequest(base, "/api/discards", { headers: { cookie } });
    assert.equal(discardsAfterDelete.data.some(row => row.id === "discard-1"), false);
    const printAfterDelete = await jsonRequest(base, "/api/print?status=pending", { headers: { cookie } });
    assert.equal(printAfterDelete.data.some(row => row.id === "print-1"), false);
    const salesAfterDelete = await jsonRequest(base, "/api/pos/sales?snapshotId=snap-1", { headers: { cookie } });
    assert.equal(salesAfterDelete.sales.some(row => row.id === "sale-1"), false);

    const syncPush = await jsonRequest(base, "/api/sync/push", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        clientId: "test-client",
        ops: [
          {
            operation: "upsert",
            table: "settings",
            recordId: "syncTheme",
            updatedAt: "2026-09-24T10:00:00.000Z",
            payload: {
              key: "syncTheme",
              value: { mode: "light" },
              updatedAt: "2026-09-24T10:00:00.000Z",
            },
          },
          {
            operation: "upsert",
            table: "items",
            recordId: "item-sync-1",
            updatedAt: "2026-09-24T10:00:01.000Z",
            payload: {
              id: "item-sync-1",
              name: "Synced Widget",
              sku: "SYNC-1",
              category: "Sync",
              updatedAt: "2026-09-24T10:00:01.000Z",
            },
          },
          {
            operation: "upsert",
            table: "inventory_documents",
            recordId: "invoice-sync-1",
            updatedAt: "2026-09-24T10:00:02.000Z",
            payload: {
              id: "invoice-sync-1",
              supplierId: null,
              invoiceDate: "2026-09-24",
              importedAt: "2026-09-24T10:00:02.000Z",
              totalLines: 1,
              totalValue: 12.5,
              status: "imported",
              updatedAt: "2026-09-24T10:00:02.000Z",
            },
          },
          {
            operation: "upsert",
            table: "inventory_document_lines",
            recordId: "invoice-line-sync-1",
            updatedAt: "2026-09-24T10:00:03.000Z",
            payload: {
              id: "invoice-line-sync-1",
              invoiceId: "invoice-sync-1",
              itemId: "item-sync-1",
              sku: "SYNC-1",
              name: "Synced Widget",
              qtyOrdered: 5,
              qtyReceived: 5,
              unitCost: 2.5,
              updatedAt: "2026-09-24T10:00:03.000Z",
            },
          },
        ],
      }),
    });
    assert.equal(syncPush.applied, 4);
    assert.equal(syncPush.errors.length, 0);

    const syncPull = await jsonRequest(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z", { headers: { cookie } });
    assert.equal(syncPull.ok, true);
    assert.equal(syncPull.data.settings.some(row => row.key === "syncTheme"), true);
    assert.equal(syncPull.data.items.some(row => row.id === "item-sync-1"), true);
    assert.equal(syncPull.data.inventory_documents.some(row => row.id === "invoice-sync-1"), true);
    assert.equal(syncPull.data.inventory_document_lines.some(row => row.id === "invoice-line-sync-1"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(syncPull.data, "pos_sales"), false);

    const salesSyncPull = await jsonRequest(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=pos_sales", { headers: { cookie } });
    assert.equal(salesSyncPull.ok, true);
    assert.equal(salesSyncPull.data.pos_sales.some(row => row.id === "sale-1"), true);

    const pagedSalesSyncPull = await jsonRequest(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=pos_sales&limit=1&offset=1", { headers: { cookie } });
    assert.equal(pagedSalesSyncPull.ok, true);
    assert.equal(pagedSalesSyncPull.data.pos_sales.length, 1);
    assert.deepEqual(pagedSalesSyncPull.pagination.pos_sales, { limit: 1, offset: 1, count: 1, hasMore: true });

    const badPagedSyncPull = await fetch(base + "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=items,pos_sales&limit=1", { headers: { cookie } });
    assert.equal(badPagedSyncPull.status, 400);

    const inventorySyncPull = await jsonRequest(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=settings,items,item_locations", { headers: { cookie } });
    assert.equal(inventorySyncPull.ok, true);
    assert.deepEqual(Object.keys(inventorySyncPull.data), ["settings", "items", "item_locations"]);
    assert.equal(inventorySyncPull.data.items.some(row => row.id === "item-sync-1"), true);

    const inventoryListSyncPull = await jsonRequest(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=items&itemView=list", { headers: { cookie } });
    assert.equal(inventoryListSyncPull.data.items.some(row => row.id === "item-sync-1"), true);
    assert.equal(Object.prototype.hasOwnProperty.call(inventoryListSyncPull.data.items[0], "notes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(inventoryListSyncPull.data.items[0], "meta"), false);

    const badSyncPull = await fetch(base + "/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=items,bogus", { headers: { cookie } });
    assert.equal(badSyncPull.status, 400);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    closeSqlitePool();
    process.env.SQLITE_DB_PATH = oldSqlitePath;
    process.env.SESSION_SECRET = oldSecret;
    process.env.DISABLE_AUTH = oldDisableAuth;
    clearServerModules();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("settings category and supplier API writes survive a server restart", async () => {
  const oldSqlitePath = process.env.SQLITE_DB_PATH;
  const oldSecret = process.env.SESSION_SECRET;
  const oldDisableAuth = process.env.DISABLE_AUTH;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-settings-api-restart-"));
  const dbPath = path.join(dir, "igs.sqlite");
  let server;

  async function start() {
    clearServerModules();
    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });
    return `http://127.0.0.1:${server.address().port}`;
  }

  async function stop() {
    if (server) await new Promise(resolve => server.close(resolve));
    server = null;
    closeSqlitePool();
  }

  try {
    process.env.SQLITE_DB_PATH = dbPath;
    process.env.SESSION_SECRET = "settings-restart-secret";
    process.env.DISABLE_AUTH = "false";

    let base = await start();
    let cookie = await setupAdmin(base);

    await jsonRequest(base, "/api/settings/categories", {
      method: "PUT",
      headers: { cookie },
      body: JSON.stringify({ value: ["Restart API Category"] }),
    });
    await jsonRequest(base, "/api/suppliers", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({
        id: "restart-api-supplier",
        name: "Restart API Supplier",
        contactName: "QA Contact",
      }),
    });

    let settings = await jsonRequest(base, "/api/settings", { headers: { cookie } });
    let suppliers = await jsonRequest(base, "/api/suppliers", { headers: { cookie } });
    assert.deepEqual(settings.data.categories, ["Restart API Category"]);
    assert.equal(suppliers.data.some(row => row.id === "restart-api-supplier"), true);

    await stop();
    base = await start();
    const login = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin-pass" }),
    });
    cookie = getCookie(login.headers.get("set-cookie"));
    assert.equal(login.status, 200);

    settings = await jsonRequest(base, "/api/settings", { headers: { cookie } });
    suppliers = await jsonRequest(base, "/api/suppliers", { headers: { cookie } });
    assert.deepEqual(settings.data.categories, ["Restart API Category"]);
    assert.equal(suppliers.data.some(row => row.id === "restart-api-supplier"), true);
  } finally {
    await stop();
    process.env.SQLITE_DB_PATH = oldSqlitePath;
    process.env.SESSION_SECRET = oldSecret;
    process.env.DISABLE_AUTH = oldDisableAuth;
    clearServerModules();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
