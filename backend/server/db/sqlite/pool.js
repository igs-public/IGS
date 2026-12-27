'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const perf = require('../../performance');

const JSON_COLUMNS = new Set([
  'tags',
  'meta',
  'value',
  'detail',
  'payload',
  'label_data',
  'rows',
  'sess',
]);

function defaultDbPath() {
  const base = process.env.IGS_DATA_DIR || path.join(os.homedir(), '.igs-inventory');
  return path.join(base, 'igs-inventory.sqlite');
}

function normaliseSql(sql, params) {
  const compiled = compileSql(sql);
  return {
    sql: compiled.sql,
    values: compiled.positions.map(index => normaliseParam(params[index])),
  };
}

function compileSql(sql) {
  const positions = [];
  let out = sql
    .replace(/::jsonb/g, '')
    .replace(/::timestamptz/g, '')
    .replace(/\bNOW\(\)/g, "strftime('%Y-%m-%dT%H:%M:%fZ','now')");

  out = out.replace(/\$(\d+)/g, (_, n) => {
    positions.push(Number(n) - 1);
    return '?';
  });

  return { sql: out, positions };
}

function normaliseParam(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function parseJsonColumns(row) {
  if (!row || typeof row !== 'object') return row;
  const parsed = { ...row };
  for (const key of Object.keys(parsed)) {
    if (!JSON_COLUMNS.has(key) || typeof parsed[key] !== 'string') continue;
    try { parsed[key] = JSON.parse(parsed[key]); } catch {}
  }
  return parsed;
}

function createSqlitePool(options = {}) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch (err) {
    err.message = 'SQLite mode requires a Node.js runtime with node:sqlite support. ' + err.message;
    throw err;
  }

  const filename = options.filename || process.env.SQLITE_DB_PATH || defaultDbPath();
  fs.mkdirSync(path.dirname(filename), { recursive: true });

  const db = new DatabaseSync(filename, { readOnly: Boolean(options.readOnly) });
  require('./inventory-functions').install(db);
  if (!options.readOnly) db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 1500');

  // Reuse frequent parameterized queries. Never retain parameters or result rows.
  const statements = new Map();
  function prepare(sql) {
    if (/^\s*(?:CREATE|ALTER|DROP|REINDEX)\b/i.test(sql)) statements.clear();
    if (statements.has(sql)) return statements.get(sql);
    const compiled = compileSql(sql);
    compiled.statement = db.prepare(compiled.sql);
    compiled.returnsRows = /^\s*(?:SELECT|WITH)\b|\bRETURNING\b/i.test(compiled.sql);
    if (sql.length <= 8192) {
      if (statements.size >= 96) statements.delete(statements.keys().next().value);
      statements.set(sql, compiled);
    }
    return compiled;
  }

  return {
    filename,
    query(sql, params = [], options = {}) {
      const startMs = perf.isEnabled() ? perf.nowMs() : null;
      let count = 0, error;
      try {
        const { statement, positions, returnsRows } = prepare(sql);
        const values = positions.map(index => normaliseParam(params[index]));
        if (returnsRows) {
          const rows = statement.all(...values).map(row => options.raw ? { ...row } : parseJsonColumns(row));
          count = rows.length;
          return { rows, rowCount: rows.length };
        }

        const result = statement.run(...values);
        count = result.changes;
        return { rows: [], rowCount: result.changes, lastID: result.lastInsertRowid };
      } catch (err) {
        error = err.message;
        throw err;
      } finally {
        if (startMs !== null) perf.logQuery({
          operation: perf.operationFromSql(sql), sql: perf.compactSql(sql),
          params: params.length, durationMs: perf.durationMs(startMs), rows: count, error,
        });
      }
    },
    exec(sql) {
      const startMs = perf.nowMs();
      // Node 22 can retain old SELECT * column names across a migration.
      statements.clear();
      db.exec(sql);
      perf.logQuery({
        operation: 'EXEC',
        sql: perf.compactSql(sql),
        params: 0,
        durationMs: perf.durationMs(startMs),
        rows: 0,
      });
      return { rows: [], rowCount: 0 };
    },
    runBatch(sql, paramRows = []) {
      if (!Array.isArray(paramRows) || !paramRows.length) return { rows: [], rowCount: 0 };
      if (db.isTransaction) throw new Error('Nested transactions are not supported');

      const startMs = perf.nowMs();
      const compiled = compileSql(sql);
      const firstValues = compiled.positions.map(index => normaliseParam(paramRows[0][index]));
      const event = {
        operation: perf.operationFromSql(compiled.sql),
        sql: perf.compactSql(compiled.sql),
        params: firstValues.length,
        batchRows: paramRows.length,
      };

      db.exec('BEGIN IMMEDIATE');
      let rowCount = 0;
      try {
        const stmt = db.prepare(compiled.sql);
        for (const params of paramRows) {
          const values = compiled.positions.map(index => normaliseParam(params[index]));
          rowCount += Number(stmt.run(...values).changes || 0);
        }
        db.exec('COMMIT');
        perf.logQuery({ ...event, durationMs: perf.durationMs(startMs), rows: rowCount });
        return { rows: [], rowCount };
      } catch (err) {
        db.exec('ROLLBACK');
        perf.logQuery({ ...event, durationMs: perf.durationMs(startMs), error: err.message });
        throw err;
      }
    },
    transaction(fn, { deferred = false } = {}) {
      if (db.isTransaction) throw new Error('Nested transactions are not supported');
      if (fn.constructor.name === 'AsyncFunction') throw new Error('Transaction callback must be synchronous');
      db.exec(deferred ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const result = fn();
        if (result && typeof result.then === 'function') throw new Error('Transaction callback must be synchronous');
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
    close() {
      statements.clear();
      db.close();
    },
    checkpoint() {
      if (db.isTransaction) throw new Error('Cannot checkpoint while a transaction is active');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
  };
}

module.exports = { createSqlitePool, defaultDbPath, normaliseParam, normaliseSql };
