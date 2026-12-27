'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');

test('existing v2 orders gain repeatable site ownership without losing saved lines',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-orders-upgrade-')),db=createSqlitePool({filename:path.join(dir,'test.sqlite')});
  try{initializeSqliteDatabase(db);db.exec("INSERT INTO order_history(id,lines) VALUES ('legacy','[{\"itemId\":\"old\",\"orderTotal\":24}]'); DROP INDEX idx_order_history_site_supplier; ALTER TABLE order_history DROP COLUMN site_id;");
    initializeSqliteDatabase(db);initializeSqliteDatabase(db);
    const row=db.query("SELECT site_id,lines FROM order_history WHERE id='legacy'").rows[0];assert.equal(row.site_id,'local-main-site');assert.equal(JSON.parse(row.lines)[0].orderTotal,24);assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows,[]);
  }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('existing v2 POS data gains duplicate identity and reconciliation site columns without invented history',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-pos-upgrade-')),db=createSqlitePool({filename:path.join(dir,'test.sqlite')});
  try{
    initializeSqliteDatabase(db);
    db.exec("INSERT INTO pos_imports(id,filename,site_id,rows) VALUES ('old-pos','old.ttx','local-main-site','[]'); INSERT INTO reconciliations(id,rows) VALUES ('old-recon','[]'); DROP INDEX idx_pos_imports_source; ALTER TABLE pos_imports DROP COLUMN source_key; ALTER TABLE reconciliations DROP COLUMN site_id;");
    initializeSqliteDatabase(db);initializeSqliteDatabase(db);
    assert.equal(db.query("SELECT filename,source_key FROM pos_imports WHERE id='old-pos'").rows[0].source_key,null);
    assert.equal(db.query("SELECT site_id FROM reconciliations WHERE id='old-recon'").rows[0].site_id,'local-main-site');
    assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows,[]);
  }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('existing v2 invoices receive snapshot metadata without losing historical lines on restart', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-invoice-upgrade-'));
  let db=createSqlitePool({filename:path.join(dir,'test.sqlite')});
  try {
    initializeSqliteDatabase(db);
    db.query("INSERT INTO inventory_documents(id,invoice_no) VALUES ('old','OLD')");
    db.query("INSERT INTO inventory_document_lines(id,invoice_id,name,qty_received,unit_cost) VALUES ('old-line','old','Historical',2,12)");
    db.exec('ALTER TABLE inventory_document_lines DROP COLUMN meta');
    db.close();db=createSqlitePool({filename:path.join(dir,'test.sqlite')});
    initializeSqliteDatabase(db);initializeSqliteDatabase(db);
    const line=db.query("SELECT * FROM inventory_document_lines WHERE id='old-line'").rows[0];
    assert.equal(line.name,'Historical');assert.equal(line.qty_received*line.unit_cost,24);assert.deepEqual(line.meta,{});
    assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows,[]);
  } finally {db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('migration backs up existing catalog and accounts even without stock history, and restarts safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-unify-catalog-'));
  const filename = path.join(dir, 'inventory.sqlite');
  const db = createSqlitePool({ filename });
  try {
    db.exec(fs.readFileSync(path.join(__dirname, '../db/sqlite/schema.sql'), 'utf8'));
    db.query("INSERT INTO users(id,username,password_hash,permissions) VALUES(1,'admin','hash','[\"*\"]')");
    db.query("INSERT INTO items(id,name,sku) VALUES('catalog','Catalog only','CAT-1')");
    initializeSqliteDatabase(db);
    const backups = fs.readdirSync(dir).filter(name => name.includes('.pre-unification-'));
    assert.equal(backups.length, 1);
    const backup = createSqlitePool({ filename: path.join(dir, backups[0]) });
    try {
      assert.equal(backup.query("SELECT name FROM items WHERE id='catalog'").rows[0].name, 'Catalog only');
      assert.equal(backup.query("SELECT password_hash FROM users WHERE id=1").rows[0].password_hash, 'hash');
      assert.equal(backup.query('SELECT * FROM pragma_user_version').rows[0].user_version, 0);
      assert.equal(backup.query("SELECT 1 FROM sqlite_master WHERE name='batches'").rows.length, 1);
    } finally { backup.close(); }
    initializeSqliteDatabase(db);
    assert.equal(fs.readdirSync(dir).filter(name => name.includes('.pre-unification-')).length, 1);
    assert.equal(db.query("SELECT name FROM items WHERE id='catalog'").rows[0].name, 'Catalog only');
    assert.equal(db.query("SELECT 1 FROM sqlite_master WHERE name='batches'").rows.length, 0);
    assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 migration preserves old inventory records and removes every replaced table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-unify-'));
  const filename = path.join(dir, 'inventory.sqlite');
  const db = createSqlitePool({ filename });
  try {
    // Build the previous on-disk shape without running the v2 initializer.
    const oldSchema = fs.readFileSync(path.join(__dirname, '../db/sqlite/schema.sql'), 'utf8');
    db.exec(oldSchema);
    db.query("INSERT INTO users(id,username,password_hash,permissions) VALUES(1,'admin','x','[\"*\"]')");
    db.query("INSERT INTO items(id,name,sku) VALUES('item','Migration Item','MIG-1')");
    db.query("INSERT INTO batches(id,item_id,site_id,quantity,open_qty,remaining,status) VALUES('lot','item','local-main-site',10,10,7,'open')");
    db.query("INSERT INTO stock_balances(item_id,site_id,quantity) VALUES('item','local-main-site',7)");
    db.query("INSERT INTO stock_log(id,item_id,batch_id,site_id,type,quantity) VALUES('stock','item','lot','local-main-site','batch_in',10)");
    db.query("INSERT INTO consumption_log(id,item_id,batch_id,site_id,quantity) VALUES('use','item','lot','local-main-site',2)");
    db.query("INSERT INTO discard_log(id,item_id,batch_id,site_id,quantity,reason) VALUES('waste','item','lot','local-main-site',1,'Expired')");
    db.query("INSERT INTO invoice_headers(id,site_id,invoice_no) VALUES('doc','local-main-site','INV-1')");
    db.query("INSERT INTO invoice_lines(id,invoice_id,item_id,name) VALUES('line','doc','item','Migration Item')");
    db.query("INSERT INTO pos_snapshots(id,filename,report_date,rows) VALUES('import','day.ttx','2026-10-20','[]')");
    db.query("INSERT INTO sales_log(id,snapshot_id,item_id,qty_sold) VALUES('sale','import','item',3)");

    initializeSqliteDatabase(db);

    const names = new Set(db.query("SELECT name FROM sqlite_master WHERE type='table'").rows.map(row => row.name));
    for (const oldName of ['batches', 'stock_balances', 'stock_log', 'consumption_log', 'discard_log', 'invoice_headers', 'invoice_lines', 'pos_snapshots', 'sales_log']) {
      assert.equal(names.has(oldName), false, `${oldName} must be gone`);
    }
    for (const newName of ['inventory_lots', 'inventory_balances', 'inventory_events', 'inventory_documents', 'inventory_document_lines', 'pos_imports', 'pos_sales']) {
      assert.equal(names.has(newName), true, `${newName} must exist`);
    }
    assert.deepEqual(db.query("SELECT id,remaining FROM inventory_lots WHERE id='lot'").rows[0], { id: 'lot', remaining: 7 });
    assert.deepEqual(db.query("SELECT quantity FROM inventory_balances WHERE item_id='item'").rows[0], { quantity: 7 });
    assert.deepEqual(db.query("SELECT id,type,quantity FROM inventory_events WHERE id IN ('stock','use','waste') ORDER BY id").rows, [
      { id: 'stock', type: 'batch_in', quantity: 10 },
      { id: 'use', type: 'consumption', quantity: -2 },
      { id: 'waste', type: 'discard', quantity: -1 },
    ]);
    assert.equal(db.query("SELECT id FROM inventory_documents WHERE id='doc'").rows.length, 1);
    assert.equal(db.query("SELECT id FROM inventory_document_lines WHERE id='line'").rows.length, 1);
    assert.equal(db.query("SELECT id,site_id FROM pos_imports WHERE id='import'").rows[0].site_id, 'local-main-site');
    assert.equal(db.query("SELECT id,site_id FROM pos_sales WHERE id='sale'").rows[0].site_id, 'local-main-site');
    assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
    assert.equal(db.query('SELECT * FROM pragma_user_version').rows[0].user_version, 2);
    assert.ok(fs.readdirSync(dir).some(name => name.includes('.pre-unification-')), 'pre-migration backup');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('existing v2 print jobs gain main-site ownership without changing copies or completion',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-print-upgrade-')),db=createSqlitePool({filename:path.join(dir,'test.sqlite')});
 try{initializeSqliteDatabase(db);db.exec("INSERT INTO print_queue(id,copies,status,printed_at,label_data) VALUES('legacy',3,'pending','2026-01-01','{\"barcode\":\"00123\"}'); DROP INDEX idx_print_queue_site; ALTER TABLE print_queue DROP COLUMN site_id;");initializeSqliteDatabase(db);initializeSqliteDatabase(db);const row=db.query("SELECT * FROM print_queue WHERE id='legacy'").rows[0];assert.equal(row.site_id,'local-main-site');assert.equal(row.copies,3);assert.equal(row.printed_at,'2026-01-01');assert.equal(row.label_data.barcode,'00123');assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows,[]);}finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

test('existing v2 catalogs gain department columns on restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-item-department-upgrade-'));
  const db = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
  try {
    initializeSqliteDatabase(db);
    db.exec('DROP INDEX idx_items_department; DROP INDEX idx_items_subdepartment; ALTER TABLE items DROP COLUMN department_id; ALTER TABLE items DROP COLUMN subdepartment_id;');
    assert.throws(() => db.query('SELECT department_id FROM items'), /no such column/);
    initializeSqliteDatabase(db);
    assert.equal(db.query("SELECT department_id,subdepartment_id FROM items WHERE id='missing'").rows.length, 0);
    assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pre-v2 catalogs gain department columns before bootstrap indexes run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-pre-v2-department-upgrade-'));
  const db = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
  try {
    db.exec(fs.readFileSync(path.join(__dirname, '../db/sqlite/schema.sql'), 'utf8'));
    db.exec('DROP INDEX idx_items_department; DROP INDEX idx_items_subdepartment; ALTER TABLE items DROP COLUMN department_id; ALTER TABLE items DROP COLUMN subdepartment_id;');
    initializeSqliteDatabase(db);
    assert.equal(db.query("SELECT name FROM pragma_table_info('items') WHERE name='department_id'").rows.length, 1);
    assert.equal(db.query('SELECT * FROM pragma_user_version').rows[0].user_version, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
