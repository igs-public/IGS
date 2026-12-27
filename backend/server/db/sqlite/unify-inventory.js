'use strict';

// Version 2 is intentionally a one-way conversion.  It replaces the old
// parallel stock histories with one ledger, and gives documents and POS input
// names that describe what they contain.  We keep a file-level SQLite backup
// before this is invoked; this module never creates compatibility views.
const TARGET_VERSION = 2;
const DEFAULT_SITE_ID = 'local-main-site';

function hasTable(db, name) {
  return db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=$1", [name]).rows.length > 0;
}

function addColumn(db, table, definition) {
  const name = definition.trim().split(/\s+/)[0];
  const columns = new Set(db.query(`SELECT name FROM pragma_table_info('${table}')`).rows.map(row => row.name));
  if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
}

function quoteIdentifier(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

function normaliseLegacyIndexNames(db) {
  const prefixes = [
    ['idx_batches_', 'idx_inventory_lots_'],
    ['idx_stock_balances_', 'idx_inventory_balances_'],
    ['idx_stock_log_', 'idx_inventory_events_'],
    ['idx_invoice_headers_', 'idx_inventory_documents_'],
    ['idx_invoice_lines_', 'idx_inventory_document_lines_'],
    ['idx_pos_snapshots_', 'idx_pos_imports_'],
    ['idx_sales_log_', 'idx_pos_sales_'],
  ];
  const indexes = db.query("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL").rows;
  const existing = new Set(indexes.map(index => index.name));
  for (const index of indexes) {
    const mapping = prefixes.find(([from]) => index.name.startsWith(from));
    if (!mapping) continue;
    const nextName = index.name.replace(mapping[0], mapping[1]);
    if (!existing.has(nextName)) {
      db.exec(index.sql.replace(index.name, nextName));
      existing.add(nextName);
    }
    db.exec(`DROP INDEX ${quoteIdentifier(index.name)}`);
  }
}

function migrateInventorySchema(db) {
  const version = Number(db.query('SELECT * FROM pragma_user_version').rows[0]?.user_version || 0);
  if (version >= TARGET_VERSION) {
    db.transaction(() => {
      normaliseLegacyIndexNames(db);
      ensureItemColumns(db);
      addColumn(db, 'inventory_document_lines', "meta TEXT NOT NULL DEFAULT '{}'");
      ensurePosColumns(db);
      ensureOrderColumns(db);
      ensurePrintColumns(db);
    });
    return { migrated: false, version };
  }

  db.transaction(() => {
    // Renames retain stable record IDs and foreign keys while removing the
    // old table vocabulary from the resulting database.
    if (hasTable(db, 'batches')) db.exec('ALTER TABLE batches RENAME TO inventory_lots');
    if (hasTable(db, 'stock_balances')) db.exec('ALTER TABLE stock_balances RENAME TO inventory_balances');
    if (hasTable(db, 'stock_log')) db.exec('ALTER TABLE stock_log RENAME TO inventory_events');
    if (hasTable(db, 'invoice_headers')) db.exec('ALTER TABLE invoice_headers RENAME TO inventory_documents');
    if (hasTable(db, 'invoice_lines')) db.exec('ALTER TABLE invoice_lines RENAME TO inventory_document_lines');
    if (hasTable(db, 'pos_snapshots')) db.exec('ALTER TABLE pos_snapshots RENAME TO pos_imports');
    if (hasTable(db, 'sales_log')) db.exec('ALTER TABLE sales_log RENAME TO pos_sales');

    if (!hasTable(db, 'inventory_events')) {
      db.exec(`CREATE TABLE inventory_events (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        batch_id TEXT REFERENCES inventory_lots(id) ON DELETE SET NULL,
        site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
        type TEXT NOT NULL,
        quantity REAL NOT NULL,
        variance REAL,
        reason TEXT,
        notes TEXT,
        expiry_date TEXT,
        received_date TEXT,
        batch_note TEXT,
        user_id INTEGER REFERENCES users(id),
        meta TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        deleted_at TEXT
      )`);
    }
    for (const definition of ['expiry_date TEXT', 'received_date TEXT', 'batch_note TEXT']) addColumn(db, 'inventory_events', definition);
    addColumn(db, 'pos_imports', 'site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT');
    addColumn(db, 'pos_sales', 'site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT');
    addColumn(db, 'inventory_documents', 'source_key TEXT');
    addColumn(db, 'inventory_document_lines', "meta TEXT NOT NULL DEFAULT '{}'");
    ensurePosColumns(db);
    ensureItemColumns(db);
    ensureOrderColumns(db);
    ensurePrintColumns(db);

    db.query('UPDATE pos_imports SET site_id=$1 WHERE site_id IS NULL', [DEFAULT_SITE_ID]);
    db.query('UPDATE pos_sales SET site_id=$1 WHERE site_id IS NULL', [DEFAULT_SITE_ID]);

    // Consumption and discards become signed ledger events.  We preserve the
    // original event IDs, actor, audit timestamps and frozen lot details.
    if (hasTable(db, 'consumption_log')) {
      db.exec(`INSERT INTO inventory_events
        (id,item_id,batch_id,site_id,type,quantity,reason,notes,user_id,meta,created_at,updated_at,deleted_at)
        SELECT id,item_id,batch_id,site_id,'consumption',-ABS(quantity),reason,notes,user_id,meta,created_at,updated_at,deleted_at
        FROM consumption_log`);
      db.exec('DROP TABLE consumption_log');
    }
    if (hasTable(db, 'discard_log')) {
      db.exec(`INSERT INTO inventory_events
        (id,item_id,batch_id,site_id,type,quantity,reason,notes,expiry_date,received_date,batch_note,user_id,meta,created_at,updated_at,deleted_at)
        SELECT id,item_id,batch_id,site_id,'discard',-ABS(quantity),reason,notes,expiry_date,received_date,batch_note,user_id,meta,created_at,updated_at,deleted_at
        FROM discard_log`);
      db.exec('DROP TABLE discard_log');
    }

    db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_events_item_created ON inventory_events (item_id, created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_events_site_created ON inventory_events (site_id, created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_lots_item_site ON inventory_lots (item_id, site_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_inventory_documents_source_key ON inventory_documents (source_key) WHERE source_key IS NOT NULL AND deleted_at IS NULL');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pos_imports_site_date ON pos_imports (site_id, report_date)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_pos_sales_site_item_date ON pos_sales (site_id, item_id, logged_at)');
    normaliseLegacyIndexNames(db);
    db.exec(`PRAGMA user_version = ${TARGET_VERSION}`);
  });
  return { migrated: true, version: TARGET_VERSION };
}

function ensurePosColumns(db) {
  addColumn(db, 'pos_imports', 'source_key TEXT');
  addColumn(db, 'reconciliations', 'site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT');
  db.query('UPDATE reconciliations SET site_id=$1 WHERE site_id IS NULL', [DEFAULT_SITE_ID]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_pos_imports_source ON pos_imports(site_id,source_key) WHERE source_key IS NOT NULL');
}

function ensureItemColumns(db) {
  // Older installed databases can have the v2 table names and user_version
  // while still carrying the pre-department items shape. Keep this repair
  // idempotent so startup upgrades those databases before any route queries.
  addColumn(db, 'items', 'department_id TEXT REFERENCES departments(id) ON DELETE RESTRICT');
  addColumn(db, 'items', 'subdepartment_id TEXT REFERENCES departments(id) ON DELETE RESTRICT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_department ON items (department_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_items_subdepartment ON items (subdepartment_id)');
}

function ensureOrderColumns(db) {
  addColumn(db,'order_history','site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT');
  db.query('UPDATE order_history SET site_id=$1 WHERE site_id IS NULL',[DEFAULT_SITE_ID]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_order_history_site_supplier ON order_history(site_id,supplier_id,ordered_at)');
}

function ensurePrintColumns(db) {
  addColumn(db,'print_queue','site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT');
  db.query('UPDATE print_queue SET site_id=$1 WHERE site_id IS NULL',[DEFAULT_SITE_ID]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_print_queue_site ON print_queue(site_id,deleted_at,enqueued_at,id)');
}

module.exports = { TARGET_VERSION, migrateInventorySchema, ensureItemColumns };
