'use strict';

// Builds a data-identical, compact SQLite file from a version-2 IGS database.
// The caller decides whether and when to swap the result into place.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { TARGET_VERSION } = require('./unify-inventory');

const quote = name => '"' + name.replaceAll('"', '""') + '"';
const tableRows = db => db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY name").all();
const schemaRows = db => db.prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY CASE type WHEN 'index' THEN 0 ELSE 1 END, name").all();

function summary(db) {
  const tables = tableRows(db).map(row => row.name);
  return {
    userVersion: db.prepare('PRAGMA user_version').get().user_version,
    pageCount: db.prepare('PRAGMA page_count').get().page_count,
    freePages: db.prepare('PRAGMA freelist_count').get().freelist_count,
    pageSize: db.prepare('PRAGMA page_size').get().page_size,
    integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
    foreignKeyViolations: db.prepare('PRAGMA foreign_key_check').all(),
    rowCounts: Object.fromEntries(tables.map(name => [name, db.prepare(`SELECT COUNT(*) AS count FROM ${quote(name)}`).get().count])),
  };
}

function compactUnifiedDatabase({ sourcePath, outputPath }) {
  if (!sourcePath || !outputPath) throw new Error('sourcePath and outputPath are required');
  if (path.resolve(sourcePath) === path.resolve(outputPath)) throw new Error('Output path must differ from source path');
  if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite existing output: ${outputPath}`);
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  let target;
  try {
    const before = summary(source);
    if (before.userVersion !== TARGET_VERSION) throw new Error(`Expected schema version ${TARGET_VERSION}, found ${before.userVersion}`);
    if (before.integrity !== 'ok' || before.foreignKeyViolations.length) throw new Error('Source database integrity check failed');
    const tables = tableRows(source);
    const secondarySchema = schemaRows(source);
    target = new DatabaseSync(outputPath);
    target.exec(`PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF; ATTACH DATABASE ${JSON.stringify(path.resolve(sourcePath))} AS source_db; BEGIN IMMEDIATE;`);
    try {
      for (const table of tables) target.exec(table.sql);
      for (const table of tables) {
        const name = quote(table.name);
        target.exec(`INSERT INTO main.${name} SELECT * FROM source_db.${name}`);
      }
      for (const row of secondarySchema) target.exec(row.sql);
      target.exec(`PRAGMA user_version = ${TARGET_VERSION}; COMMIT; DETACH DATABASE source_db; PRAGMA foreign_keys = ON;`);
    } catch (error) {
      try { target.exec('ROLLBACK'); } catch {}
      throw error;
    }
    target.exec('VACUUM');
    const after = summary(target);
    if (after.integrity !== 'ok') throw new Error(`Output integrity check failed: ${after.integrity}`);
    if (after.foreignKeyViolations.length) throw new Error('Output foreign-key check failed');
    if (JSON.stringify(after.rowCounts) !== JSON.stringify(before.rowCounts)) throw new Error('Output row counts differ from source');
    return { before, after, sourceBytes: fs.statSync(sourcePath).size, outputBytes: fs.statSync(outputPath).size };
  } finally {
    try { target?.close(); } catch {}
    source.close();
  }
}

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : '';
}

if (require.main === module) {
  const sourcePath = arg('--source');
  const outputPath = arg('--output');
  const reportPath = arg('--report');
  const report = compactUnifiedDatabase({ sourcePath, outputPath });
  if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

module.exports = { compactUnifiedDatabase, summary };
