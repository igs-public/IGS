"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSqlitePool, normaliseParam, normaliseSql } = require("../db/sqlite/pool");
const { initializeSqliteDatabase } = require("../db/sqlite/initialize");

test("sqlite normaliseSql converts pg placeholders in occurrence order", () => {
  const out = normaliseSql(
    "UPDATE items SET name=$2, sku=$3 WHERE id=$1 RETURNING *",
    ["item-1", "Widget", "SKU-1"]
  );

  assert.equal(out.sql, "UPDATE items SET name=?, sku=? WHERE id=? RETURNING *");
  assert.deepEqual(out.values, ["Widget", "SKU-1", "item-1"]);
});

test("sqlite normaliseSql duplicates repeated pg placeholders", () => {
  const out = normaliseSql(
    "INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value=$2::jsonb",
    ["uiTheme", "{\"mode\":\"dark\"}"]
  );

  assert.equal(
    out.sql,
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value=?"
  );
  assert.deepEqual(out.values, ["uiTheme", "{\"mode\":\"dark\"}", "{\"mode\":\"dark\"}"]);
});

test("sqlite normaliseParam converts undefined params to null", () => {
  const out = normaliseSql("INSERT INTO items (id, sku) VALUES ($1, $2)", ["item-1", undefined]);

  assert.deepEqual(out.values, ["item-1", null]);
});

test("sqlite normaliseParam converts Date params to ISO strings", () => {
  assert.equal(
    normaliseParam(new Date("2026-09-24T10:00:00.000Z")),
    "2026-09-24T10:00:00.000Z"
  );
});

test("sqlite normaliseParam converts booleans to integer flags", () => {
  assert.equal(normaliseParam(true), 1);
  assert.equal(normaliseParam(false), 0);
});

test("sqlite normaliseSql maps NOW() to SQLite timestamp expression", () => {
  const out = normaliseSql("SELECT NOW() AS time", []);

  assert.equal(out.sql, "SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS time");
  assert.deepEqual(out.values, []);
});

test("sqlite pool returns rows from common-table expressions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-sqlite-cte-"));
  const pool = createSqlitePool({ filename: path.join(dir, "test.sqlite") });
  try {
    assert.deepEqual(pool.query("WITH value AS (SELECT 7 AS n) SELECT n FROM value").rows, [{ n: 7 }]);
  } finally {
    pool.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sqlite initializer creates the complete current schema and local site", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-sqlite-test-"));
  const pool = createSqlitePool({ filename: path.join(dir, "test.sqlite") });

  try {
    initializeSqliteDatabase(pool);
    initializeSqliteDatabase(pool);

    pool.query(
      "INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())",
      ["uiTheme", JSON.stringify({ mode: "dark" })]
    );

    const settings = pool.query("SELECT key, value FROM settings WHERE key = $1", ["uiTheme"]);
    assert.equal(settings.rowCount, 1);
    assert.deepEqual(settings.rows[0].value, { mode: "dark" });
    assert.deepEqual(
      pool.query("SELECT id, company_id, is_default FROM sites WHERE id=$1", ["local-main-site"]).rows,
      [{ id: "local-main-site", company_id: "local-company", is_default: 1 }]
    );
    assert.deepEqual(
      pool.query("SELECT value FROM settings WHERE key=$1", ["discardReasons"]).rows[0].value,
      ["Expired", "Damaged", "Recalled", "Spoiled", "In-house consumption", "Other"]
    );

    const indexes = pool.query("SELECT name FROM sqlite_master WHERE type = 'index'").rows.map(row => row.name);
    for (const index of [
      "idx_pos_sales_item_logged",
      "idx_inventory_events_item_created",
      "idx_items_department",
      "idx_items_sku_compact",
      "idx_items_case_barcode",
      "idx_inventory_documents_site_id",
      "idx_app_logs_request_id",
    ]) assert.equal(indexes.includes(index), true);
    assert.deepEqual(pool.query("SELECT * FROM pragma_foreign_key_check").rows, []);
    assert.equal(pool.query("SELECT * FROM pragma_integrity_check").rows[0].integrity_check, "ok");
  } finally {
    pool.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reused statements rebind values, respect raw mode and survive rollback and schema changes", t => {
  const pool = createSqlitePool({ filename: ":memory:" });
  t.after(() => pool.close());
  pool.exec("CREATE TABLE sample(id INTEGER PRIMARY KEY, value TEXT)");
  const insert = "INSERT INTO sample VALUES ($1,$2)";
  const select = "SELECT * FROM sample WHERE id=$1 OR id=$1";
  pool.query(insert, [1, "true"]);
  assert.deepEqual(pool.query(select, [1]).rows, [{ id: 1, value: true }]);
  assert.throws(() => pool.transaction(() => {
    pool.query(insert, [2, "false"]);
    pool.query(insert, [1, "false"]);
  }), /UNIQUE/);
  assert.equal(pool.query(select, [2]).rowCount, 0);
  pool.query(insert, [2, "false"]);
  assert.equal(pool.query(select, [2], { raw: true }).rows[0].value, "false");
  pool.exec("ALTER TABLE sample ADD COLUMN extra INTEGER DEFAULT 7");
  assert.equal(pool.query(select, [1]).rows[0].extra, 7);
});
