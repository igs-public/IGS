'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');

test('existing v2 databases gain Dashboard indexes on restart without changing stock or schema version', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-dashboard-indexes-'));
  const filename = path.join(dir, 'test.sqlite');
  let db = createSqlitePool({ filename });
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  initializeSqliteDatabase(db);
  db.query("INSERT INTO items(id,name) VALUES ('milk','Milk')");
  db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('milk','local-main-site',3)");
  db.query("INSERT INTO inventory_lots(id,item_id,site_id,remaining,expiry_date) VALUES ('lot','milk','local-main-site',3,'2030-01-01')");
  db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity) VALUES ('use','milk','local-main-site','consumption',-2)");
  const names = ['idx_dashboard_lots_expiry', 'idx_dashboard_usage', 'idx_dashboard_pos_usage', 'idx_dashboard_receipts', 'idx_dashboard_discards', 'idx_dashboard_pos_imports'];
  for (const name of names) db.exec(`DROP INDEX ${name}`);
  const snapshot = () => ['items', 'inventory_balances', 'inventory_lots', 'inventory_events'].map(table => db.query(`SELECT * FROM ${table} ORDER BY 1`).rows);
  const before = snapshot();
  db.close(); db = createSqlitePool({ filename });
  initializeSqliteDatabase(db);
  initializeSqliteDatabase(db);
  for (const name of names) assert.equal(db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name=$1", [name]).rows[0].n, 1);
  assert.equal(db.query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_dashboard_lots_fefo'").rows[0].n, 0);
  assert.deepEqual(snapshot(), before);
  assert.equal(db.query('SELECT * FROM pragma_user_version').rows[0].user_version, 2);
  assert.deepEqual(db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
  assert.equal(fs.readdirSync(dir).filter(name => name.includes('pre-unification')).length, 0);
});
