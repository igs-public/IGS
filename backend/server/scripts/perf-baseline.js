"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const itemCount = Number(process.env.IGS_PERF_ITEMS || 250);
const salesNoiseCount = Number(process.env.IGS_PERF_SALES_NOISE || 500);
const salesBulkProbeCount = Number(process.env.IGS_PERF_SALES_BULK || 5000);
const snapshotRowCount = Number(process.env.IGS_PERF_SNAPSHOT_ROWS || salesBulkProbeCount);
const inventorySyncTables = [
  "settings",
  "suppliers",
  "locations",
  "items",
  "inventory_lots",
  "item_locations",
].join(",");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-perf-baseline-"));
const oldEnv = {
  SQLITE_DB_PATH: process.env.SQLITE_DB_PATH,
  SESSION_SECRET: process.env.SESSION_SECRET,
  DISABLE_AUTH: process.env.DISABLE_AUTH,
  IGS_PERF_LOG: process.env.IGS_PERF_LOG,
};

process.env.SQLITE_DB_PATH = path.join(dir, "igs.sqlite");
process.env.SESSION_SECRET = "perf-baseline-secret";
process.env.DISABLE_AUTH = "false";
process.env.IGS_PERF_LOG = "1";

const originalLog = console.log;
const perfEvents = [];
console.log = (...args) => {
  const line = args.join(" ");
  if (line.startsWith("[perf] ")) {
    try { perfEvents.push(JSON.parse(line.slice(7))); } catch {}
    if (!/^(1|true|yes|on)$/i.test(String(process.env.IGS_PERF_PRINT || ""))) return;
  }
  originalLog(...args);
};

function restoreEnv() {
  for (const [key, value] of Object.entries(oldEnv)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

async function request(base, route, options = {}) {
  const response = await fetch(base + route, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(`${options.method || "GET"} ${route} failed ${response.status}: ${text}`);
  return { response, body };
}

async function setup(base) {
  const { response } = await request(base, "/api/auth/setup", {
    method: "POST",
    body: JSON.stringify({ username: "admin", password: "admin-pass", displayName: "Admin" }),
  });
  return cookieFrom(response);
}

async function seedFixtures(base, cookie) {
  await request(base, "/api/suppliers", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({ id: "perf-supplier", name: "Performance Supplier" }),
  });
  await request(base, "/api/locations", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({ id: "perf-shelf", label: "Perf Shelf", zone: "Dry", levels: 4 }),
  });

  const items = Array.from({ length: itemCount }, (_, index) => {
    const padded = String(index).padStart(5, "0");
    return {
      id: `perf-item-${padded}`,
      name: `Performance Item ${padded}`,
      sku: `PERF-${padded}`,
      barcode: `00012345${padded}`,
      category: index % 2 ? "Cold" : "Dry",
      supplier: "Performance Supplier",
      supplierId: "perf-supplier",
      retailPrice: 4.99 + (index % 7),
      costPrice: 2.49 + (index % 5),
      lowStockThreshold: 6,
      tags: ["perf"],
      meta: { baseline: true, index },
    };
  });
  for (let index = 0; index < items.length; index += 1000) {
    await request(base, "/api/items/bulk?return=ids", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ items: items.slice(index, index + 1000) }),
    });
  }

  await request(base, "/api/items/bulk?return=ids", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({
      items: [{
        id: "perf-bulk-probe",
        name: "Performance Bulk Probe",
        sku: "PERF-BULK",
        barcode: "00012345BULK",
        category: "Dry",
        supplier: "Performance Supplier",
        supplierId: "perf-supplier",
        retailPrice: 4.99,
      }],
    }),
  });

  await request(base, "/api/inventory-operations", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({
      operationId: "perf-receive-00000",
      action: "receive",
      batch: { itemId: "perf-item-00000", quantity: 24, status: "open", supplier: "Performance Supplier" },
      location: { shelfId: "perf-shelf", levelIndex: 1 },
      notes: "Perf baseline receive",
    }),
  });

  await request(base, "/api/pos/snapshots", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({
      id: "perf-snapshot",
      filename: "perf-plu.txt",
      rows: Array.from({ length: snapshotRowCount }, (_, index) => ({
        upc: `77766655${String(index).padStart(6, "0")}`,
        quantity: index + 1,
        description: `Snapshot Item ${index}`,
        revenue: index * 1.23,
        cost: index * 0.42,
      })),
      reportDate: "2026-10-13",
    }),
  });
  const salesNoise = [{
    id: "perf-sale-1",
    snapshotId: "perf-snapshot",
    upc: "0001234500000",
    description: "Performance Item 00000",
    itemId: "perf-item-00000",
    itemName: "Performance Item 00000",
    qtySold: 3,
    cumulativeQty: 3,
    loggedAt: new Date().toISOString(),
  }].concat(Array.from({ length: salesNoiseCount }, (_, index) => ({
    id: `perf-sale-noise-${index}`,
    snapshotId: "perf-snapshot",
    upc: `99988877${String(index).padStart(6, "0")}`,
    description: `Unrelated Sale ${index}`,
    itemId: null,
    itemName: null,
    qtySold: 1,
    cumulativeQty: 1,
    loggedAt: new Date().toISOString(),
  })));
  for (let index = 0; index < salesNoise.length; index += 2000) {
    await request(base, "/api/pos/sales/batch", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ entries: salesNoise.slice(index, index + 2000) }),
    });
  }
  const bulkSales = Array.from({ length: salesBulkProbeCount }, (_, index) => ({
        id: `perf-sale-bulk-${index}`,
        snapshotId: "perf-snapshot",
        upc: `77766655${String(index).padStart(6, "0")}`,
        description: `Bulk Sale ${index}`,
        itemId: null,
        itemName: null,
        qtySold: 1,
        cumulativeQty: 1,
        loggedAt: new Date().toISOString(),
      }));
  for (let index = 0; index < bulkSales.length; index += 2000) {
    await request(base, "/api/pos/sales/batch?conflict=skip", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ entries: bulkSales.slice(index, index + 2000) }),
    });
  }
  await request(base, "/api/pos/sales/backfill", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({
      snapshotId: "perf-snapshot",
      mappings: Array.from({ length: Math.min(salesBulkProbeCount, 5000) }, (_, index) => ({
        upc: `77766655${String(index).padStart(6, "0")}`,
        itemId: "perf-item-00000",
        itemName: "Performance Item 00000",
      })),
    }),
  });
}

async function exercise(base, cookie) {
  const probes = [
    ["/api/health"],
    ["/api/items?view=list", { headers: { cookie } }],
    ["/api/items?view=list&since=1970-01-01T00:00:00.000Z", { headers: { cookie } }],
    ["/api/items", { headers: { cookie } }],
    ["/api/items/perf-item-00000/movements?range=1y", { headers: { cookie } }],
    ["/api/inventory-lots?item_id=perf-item-00000", { headers: { cookie } }],
    ["/api/item-locations?location_id=perf-shelf", { headers: { cookie } }],
    ["/api/sync/pull?since=1970-01-01T00:00:00.000Z", { headers: { cookie } }],
    ["/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=pos_sales", { headers: { cookie } }],
    ["/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=pos_sales&limit=1000", { headers: { cookie } }],
    [`/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=${encodeURIComponent(inventorySyncTables)}`, { headers: { cookie } }],
    [`/api/sync/pull?since=1970-01-01T00:00:00.000Z&tables=${encodeURIComponent(inventorySyncTables)}&itemView=list`, { headers: { cookie } }],
  ];
  for (const [route, options] of probes) await request(base, route, options);
  await request(base, "/api/inventory-operations", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify({
      operationId: "perf-count-00000",
      action: "count",
      itemId: "perf-item-00001",
      quantity: 10,
      batchPatch: { notes: "Perf baseline count" },
    }),
  });
}

function summarize() {
  const http = perfEvents.filter(event => event.type === "http");
  const sqlite = perfEvents.filter(event => event.type === "sqlite");
  const sortByDuration = events => [...events].sort((a, b) => b.durationMs - a.durationMs);
  const total = events => Number(events.reduce((sum, event) => sum + Number(event.durationMs || 0), 0).toFixed(1));

  console.log("\nPerformance baseline summary");
  console.log(`Data dir: ${dir}`);
  console.log(`Fixture items: ${itemCount}`);
  console.log(`Unrelated sales rows: ${salesNoiseCount}`);
  console.log(`Bulk sales probe rows: ${salesBulkProbeCount}`);
  console.log(`Snapshot rows: ${snapshotRowCount}`);
  console.log(`HTTP events: ${http.length}, total measured HTTP ms: ${total(http)}`);
  console.log(`SQLite events: ${sqlite.length}, total measured SQLite ms: ${total(sqlite)}`);
  console.log("\nSlowest HTTP events:");
  for (const event of sortByDuration(http).slice(0, 10)) {
    console.log(`${event.durationMs.toFixed(1).padStart(7)}ms ${event.method} ${event.path} ${event.status}`);
  }
  console.log("\nSlowest SQLite events:");
  for (const event of sortByDuration(sqlite).slice(0, 10)) {
    console.log(`${event.durationMs.toFixed(1).padStart(7)}ms ${event.operation} rows=${event.rows ?? "?"} ${event.sql}`);
  }
}

(async () => {
  let server;
  try {
    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${server.address().port}`;
    const cookie = await setup(base);
    await seedFixtures(base, cookie);
    await exercise(base, cookie);
    summarize();
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    try {
      const pool = require("../db/pool");
      if (pool && typeof pool.close === "function") pool.close();
    } catch {}
    restoreEnv();
  }
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
