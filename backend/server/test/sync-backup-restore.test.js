"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require('node:vm');
const { createSqlitePool } = require("../db/sqlite/pool");
const { initializeSqliteDatabase } = require("../db/sqlite/initialize");
const sync = require("../routes/sync");

function createDb(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const db = createSqlitePool({ filename: path.join(dir, "test.sqlite") });
  initializeSqliteDatabase(db);
  db.query("INSERT INTO users(id,username,password_hash,role,permissions) VALUES(1,'qa-admin','test-only','admin','[\"*\"]')");
  return { dir, db };
}

function closeDb(handle) {
  handle.db.close();
  fs.rmSync(handle.dir, { recursive: true, force: true });
}

function applyOps(db, ops) {
  const req = {
    method: "POST",
    url: "/push",
    originalUrl: "/push",
    headers: {},
    igsSiteId: 'local-main-site',
    body: { clientId: "qa-backup-restore", ops },
    session: { userId: 1, user: { id: 1, username: "qa-admin", role: "admin", permissions: ["*"] } },
    app: { locals: { db } },
  };
  return new Promise((resolve, reject) => {
    sync.handle(req, {
      json: resolve,
      status(code) {
        this.statusCode = code;
        return this;
      },
    }, reject);
  });
}

function backupOpsFrom(db) {
  const rows = [];
  for (const table of sync.TABLE_ORDER) {
    if (!sync.SYNCABLE_TABLES.has(table)) continue;
    const records = db.query(`SELECT * FROM ${table} ORDER BY ${sync.getPK(table)}`).rows;
    for (const record of records) {
      rows.push({
        operation: record.deleted_at ? "delete" : "upsert",
        table,
        recordId: record[sync.getPK(table)],
        updatedAt: record.updated_at || new Date().toISOString(),
        payload: record,
      });
    }
  }
  return rows;
}

test("sync export/import restores related records into a fresh SQLite database", async () => {
  const source = createDb("igs-sync-source-");
  const target = createDb("igs-sync-target-");
  try {
    source.db.query(
      "INSERT INTO settings (key, value, updated_at) VALUES ($1,$2,$3)",
      ["uiTheme", JSON.stringify({ mode: "dark" }), "2026-10-03T00:00:00.000Z"]
    );
    source.db.query(
      "INSERT INTO suppliers (id, name, contact, updated_at) VALUES ($1,$2,$3,$4)",
      ["sup-restore", "Restore Supplier", "Dana", "2026-10-03T00:00:01.000Z"]
    );
    source.db.query(
      "INSERT INTO items (id, name, sku, category, supplier_id, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
      ["item-restore", "Restore Item", "RESTORE-1", "QA", "sup-restore", "2026-10-03T00:00:02.000Z"]
    );
    source.db.query(
      "INSERT INTO inventory_lots (id, item_id, quantity, open_qty, remaining, status, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      ["batch-restore", "item-restore", 12, 12, 12, "open", "2026-10-03T00:00:03.000Z"]
    );
    source.db.query(
      "INSERT INTO inventory_documents (id, supplier_id, invoice_date, total_lines, total_value, status, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      ["invoice-restore", "sup-restore", "2026-10-03", 1, 12, "imported", "2026-10-03T00:00:04.000Z"]
    );
    source.db.query(
      "INSERT INTO inventory_document_lines (id, invoice_id, item_id, sku, name, qty_ordered, qty_received, unit_cost, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      ["line-restore", "invoice-restore", "item-restore", "RESTORE-1", "Restore Item", 12, 12, 1, "2026-10-03T00:00:05.000Z"]
    );
    source.db.query(
      "INSERT INTO print_queue (id, item_id, label_data, copies, status, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
      ["print-restore", "item-restore", JSON.stringify({ name: "Restore Item" }), 1, "pending", "2026-10-03T00:00:06.000Z"]
    );

    const result = await applyOps(target.db, backupOpsFrom(source.db));
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.deferred, 0);

    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM settings").rows[0].count, 2);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM suppliers").rows[0].count, 1);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM items").rows[0].count, 1);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM inventory_lots").rows[0].count, 1);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM inventory_documents").rows[0].count, 1);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM inventory_document_lines").rows[0].count, 1);
    assert.equal(target.db.query("SELECT COUNT(*) AS count FROM print_queue").rows[0].count, 1);
    assert.deepEqual(
      target.db.query("SELECT value FROM settings WHERE key=$1", ["uiTheme"]).rows[0].value,
      { mode: "dark" }
    );
    assert.deepEqual(
      target.db.query("SELECT value FROM settings WHERE key=$1", ["discardReasons"]).rows[0].value,
      ["Expired", "Damaged", "Recalled", "Spoiled", "In-house consumption", "Other"]
    );
    assert.deepEqual(
      target.db.query("SELECT label_data FROM print_queue WHERE id=$1", ["print-restore"]).rows[0].label_data,
      { name: "Restore Item" }
    );
    target.db.close();
    target.db = createSqlitePool({ filename: path.join(target.dir, 'test.sqlite') });
    initializeSqliteDatabase(target.db);
    assert.equal(target.db.query('SELECT remaining FROM inventory_lots WHERE id=$1', ['batch-restore']).rows[0].remaining, 12);
    assert.equal(target.db.query('SELECT invoice_id FROM inventory_document_lines WHERE id=$1', ['line-restore']).rows[0].invoice_id, 'invoice-restore');
    assert.deepEqual(target.db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
    assert.equal(target.db.query('SELECT * FROM pragma_integrity_check').rows[0].integrity_check, 'ok');
  } finally {
    closeDb(source);
    closeDb(target);
  }
});

test('Settings export/import preserves settings and operational records after restart', async () => {
  const source = createDb('igs-settings-export-');
  const target = createDb('igs-settings-import-');
  try {
    const fixtures = {
      settings: [{ key: 'categories', value: ['QA'], updated_at: '2026-10-04T00:00:00.000Z' },
        { key: 'customFutureSetting', value: { enabled: true }, updated_at: '2026-10-04T00:00:00.000Z' }],
      suppliers: [{ id: 'supplier', name: 'QA Supplier' }],
      items: [{ id: 'item', name: 'QA Item', supplier_id: 'supplier', category: 'QA', retail_price: 4.25 }],
      inventory_lots: [{ id: 'batch', item_id: 'item', quantity: 20, remaining: 17 }],
      inventory_documents: [{ id: 'invoice', supplier_id: 'supplier', invoice_date: '2026-10-04' }],
      inventory_document_lines: [{ id: 'line', invoice_id: 'invoice', item_id: 'item', qty_received: 20 }],
      inventory_events: [
        { id: 'movement', item_id: 'item', batch_id: 'batch', type: 'receive', quantity: 20 },
        { id: 'consumed', item_id: 'item', batch_id: 'batch', type: 'consumption', quantity: -2 },
        { id: 'discard', item_id: 'item', batch_id: 'batch', type: 'discard', quantity: -1 },
      ],
      pos_imports: [{ id: 'plu', filename: 'qa.csv', rows: [{ upc: '123', qty: 3 }] }],
      pos_sales: [{ id: 'sale', snapshot_id: 'plu', item_id: 'item', qty_sold: 3 }],
      reconciliations: [{ id: 'reconcile', rows: [{ itemId: 'item', variance: 0 }] }],
    };
    for (const [table, rows] of Object.entries(fixtures)) {
      for (const row of rows) {
        const columns = Object.keys(row);
        source.db.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_, i) => '$' + (i + 1)).join(',')})`,
          Object.values(row).map(value => typeof value === 'object' ? JSON.stringify(value) : value));
      }
    }
    let current = source.db;
    let exported;
    const read = table => async () => current.query(`SELECT * FROM ${table}`).rows;
    const status = {
      textContent: '',
      style: {},
      disabled: false,
      hidden: false,
      setAttribute() {},
      removeAttribute() {},
    };
    const toasts = [];
    const sandbox = {
      window: {
        DB: Object.fromEntries(Object.entries({
          getAllItems: 'items', getAllBatches: 'inventory_lots', getAllSuppliers: 'suppliers',
          getAllLocations: 'locations', getAllItemLocations: 'item_locations', getPrintQueue: 'print_queue',
          getAllInvoiceHeaders: 'inventory_documents', getAllOrders: 'order_history', getAllReconciliations: 'reconciliations',
        }).map(([method, table]) => [method, read(table)])),
        LogsDB: {
          getAllDiscards: async () => current.query("SELECT * FROM inventory_events WHERE type='discard'").rows,
          getAllConsumption: async () => current.query("SELECT * FROM inventory_events WHERE type='consumption'").rows,
          getAllStockLog: async () => current.query("SELECT * FROM inventory_events WHERE type NOT IN ('discard','consumption')").rows,
          getAllSyncLog: async () => [],
        },
        PosDB: { getAllSalesLog: read('pos_sales') },
        IGSDiagnostics: { capture() {} },
      },
      document: { createElement: () => ({ click() {} }) },
      URL: { createObjectURL: () => 'blob:qa', revokeObjectURL() {} },
      Blob: class { constructor(parts) { exported = JSON.parse(parts.join('')); } },
      FormData: class {},
      setTimeout: (fn) => { fn(); return 1; },
      fetch: async (url, options = {}) => {
        let data;
        if (url === '/api/settings') data = Object.fromEntries(current.query('SELECT key, value FROM settings').rows.map(row => [row.key, row.value]));
        else if (url === '/api/pos/snapshots') data = { snapshots: await read('pos_imports')() };
        else if (url.startsWith('/api/pos/snapshots/')) data = { snapshot: current.query('SELECT * FROM pos_imports WHERE id=$1', [url.split('/').pop()]).rows[0] };
        else if (url.startsWith('/api/invoices/')) data = { lines: current.query('SELECT * FROM inventory_document_lines WHERE invoice_id=$1', [url.split('/')[3]]).rows };
        else if (url === '/api/sync/push') data = await applyOps(current, JSON.parse(options.body).ops);
        else throw new Error('Unexpected URL: ' + url);
        return { ok: true, status: 200, json: async () => ({ ok: true, data }) };
      },
    };
    sandbox.window.DB.saveSetting = async (key, value) => current.query(
      'INSERT INTO settings (key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2', [key, JSON.stringify(value)]);
    const uiSource = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/ui.js'), 'utf8');
    const quotedEscape = uiSource.slice(uiSource.indexOf('function escapeHtmlQuoted('), uiSource.indexOf('/** Shorthand alias'));
    vm.runInNewContext(quotedEscape + '\n' + fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/core/api-json.js'), 'utf8') + '\n' + fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/settings-data.js'), 'utf8'), sandbox);
    const api = sandbox.window.IGSSettingsData.createApi({
      container: { querySelector: () => status }, confirmDialog: async () => true,
      showToast: (message, type) => toasts.push({ message, type }),
    });
    await api.exportData();
    assert.equal(toasts.at(-1).type, 'success', toasts.at(-1).message);
    assert.deepEqual(exported.settings.customFutureSetting, { enabled: true });
    assert.deepEqual(exported.settings.categories, ['QA']);
    current = target.db;
    await api.handleImportFile({ files: [{ text: async () => JSON.stringify(exported) }] });
    assert.equal(toasts.at(-1).type, 'success', toasts.at(-1).message);
    target.db.close();
    target.db = createSqlitePool({ filename: path.join(target.dir, 'test.sqlite') });
    initializeSqliteDatabase(target.db);
    for (const [table, rows] of Object.entries(fixtures)) {
      for (const row of rows) {
        const restored = target.db.query(`SELECT * FROM ${table} WHERE ${table === 'settings' ? 'key' : 'id'}=$1`, [row.key || row.id]).rows[0];
        assert.ok(restored, `${table} record restored`);
        for (const [key, value] of Object.entries(row)) {
          if (table === 'settings' && key === 'updated_at') continue;
          assert.deepEqual(restored[key], value, `${table}.${key}`);
        }
      }
    }
    assert.deepEqual(target.db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
    assert.equal(target.db.query('SELECT * FROM pragma_integrity_check').rows[0].integrity_check, 'ok');
  } finally {
    closeDb(source);
    closeDb(target);
  }
});
