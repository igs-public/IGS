'use strict';

// A file-backed, synthetic catalog. Never open the configured inventory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');
const { inventoryPage } = require('../routes/inventory-page');
const { TABLES } = require('../services/recovery');

function measure(run, validate) {
  validate(run());
  const samples = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const result = run();
    samples.push(performance.now() - start);
    validate(result);
  }
  return Math.round(samples.sort((a,b) => a-b)[2] * 10) / 10;
}

function audit(db) {
  const rows = sql => db.query(sql).rows;
  const tables = rows("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(t => t.name);
  assert.deepEqual(tables.sort(), [...TABLES, 'session'].sort());
  assert.equal(rows('SELECT * FROM pragma_integrity_check')[0].integrity_check, 'ok');
  assert.equal(rows('SELECT * FROM pragma_foreign_key_check').length, 0);
  assert.equal(rows("SELECT COUNT(*) AS n FROM inventory_balances b LEFT JOIN inventory_lots l ON l.item_id=b.item_id AND l.site_id=b.site_id WHERE l.remaining IS NULL OR l.remaining<>b.quantity")[0].n, 0);
  const duplicateIndexes = rows(`SELECT tbl_name, group_concat(name) AS names FROM sqlite_schema
    WHERE type='index' AND sql IS NOT NULL GROUP BY tbl_name, substr(sql,instr(sql,'(')),
    sql LIKE 'CREATE UNIQUE%' HAVING count(*)>1`);
  const fields = rows("SELECT count(*) n FROM sqlite_schema t, pragma_table_info(t.name) WHERE t.type='table' AND t.name NOT LIKE 'sqlite_%'")[0].n;
  const foreignKeys = rows("SELECT count(*) n FROM sqlite_schema t, pragma_foreign_key_list(t.name) WHERE t.type='table'")[0].n;
  return { tables: tables.length, fields, foreignKeys, duplicateIndexes };
}

function baseline(size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-scale-'));
  const filename = path.join(dir, 'scale.sqlite');
  const site = 'local-main-site';
  let db = createSqlitePool({ filename });
  try {
    initializeSqliteDatabase(db);
    const rows = Array.from({ length: size }, (_, i) => [String(i).padStart(6, '0')]);
    db.query("INSERT INTO locations(id,name,site_id) VALUES ('shelf','Scale',$1)", [site]);
    db.runBatch("INSERT INTO items(id,name,sku,barcode) VALUES ($1,'Scale ' || $1,$1,'1234567'||$1)", rows);
    db.runBatch("INSERT INTO inventory_lots(id,item_id,site_id,open_qty,remaining) VALUES ('lot'||$1,$1,'local-main-site',3,3)", rows);
    db.runBatch("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ($1,'local-main-site',3)", rows);
    db.runBatch("INSERT INTO item_locations(id,item_id,location_id) VALUES ('link'||$1,$1,'shelf')", rows);
    db.close();
    db = createSqlitePool({ filename });
    initializeSqliteDatabase(db);
    const result = audit(db);
    const validate = data => {
      assert.equal(data.total, size);
      assert.equal(data.items.length, 10);
      assert.equal(data.items[0]._totalQty, 3);
    };
    const firstMs = measure(() => inventoryPage(db, site, { includeMeta: '1' }), validate);
    const pageMs = measure(() => inventoryPage(db, site, { page: '5' }), validate);
    const searchMs = measure(() => inventoryPage(db, site, { q: 'Scale 017992' }), data =>
      assert.ok(data.items.some(item => item.id === '017992')));
    console.log(JSON.stringify({ size, ...result, firstMs, pageMs, searchMs }));
    // Broad CI ceilings catch pathological query plans on shared runners.
    assert.ok(Math.max(firstMs, pageMs) < 1200, 'Inventory page exceeded 1.2 s');
    assert.ok(searchMs < 5000, 'Inventory search exceeded 5 s');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
for (const size of [50000, 100000]) baseline(size);
