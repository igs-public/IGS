'use strict';

const fs = require('fs');
const path = require('path');
const { migrateInventorySchema, TARGET_VERSION, ensureItemColumns } = require('./unify-inventory');
const { ensureDashboardIndexes } = require('./dashboard-indexes');

function verifyRequiredColumns(pool) {
  const columns = new Set(pool.query("SELECT name FROM pragma_table_info('items')").rows.map(row => row.name));
  const missing = ['department_id', 'subdepartment_id'].filter(name => !columns.has(name));
  if (missing.length) throw new Error(`SQLite upgrade incomplete: items is missing ${missing.join(', ')}`);
}

function initializeSqliteDatabase(pool) {
  if (!pool || !pool.filename) {
    throw new Error('initializeSqliteDatabase requires a SQLite pool created by db/sqlite/pool');
  }

  const version = Number(pool.query('SELECT * FROM pragma_user_version').rows[0]?.user_version || 0);
  if (version > TARGET_VERSION) throw new Error('Database requires a newer IGS server');
  // schema.sql is a bootstrap source for pre-v2 databases.  After conversion
  // it is deliberately not executed again: doing so would recreate removed
  // tables on every start.
  if (version < TARGET_VERSION) {
    const hasExistingDatabase = pool.query(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='items'"
    ).rows.length > 0;
    if (hasExistingDatabase) {
      // A checkpointed SQLite copy includes the committed WAL state and gives
      // operators a direct rollback point before the irreversible rename/drop.
      pool.checkpoint();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = `${pool.filename}.pre-unification-${stamp}`;
      fs.copyFileSync(pool.filename, backupPath, fs.constants.COPYFILE_EXCL);
      console.log(`[sqlite] pre-unification backup at ${backupPath}`);
      // Legacy databases retain their old items table when schema.sql runs.
      // Repair these columns first because schema.sql creates their indexes.
      ensureItemColumns(pool);
    }
    const schemaPath = path.join(__dirname, 'schema.sql');
    pool.exec(fs.readFileSync(schemaPath, 'utf8'));
    migrateInventorySchema(pool);
  } else {
    // Version 2 migrations also normalize physical names left behind by SQLite
    // table renames, such as legacy index names.
    migrateInventorySchema(pool);
  }
  verifyRequiredColumns(pool);
  pool.exec(`CREATE INDEX IF NOT EXISTS idx_latest_active_placement
    ON item_locations(item_id, updated_at DESC, id DESC, location_id)
    WHERE deleted_at IS NULL`);
  ensureDashboardIndexes(pool);
  pool.exec('PRAGMA optimize=0x10002');
  console.log(`[sqlite] database ready at ${pool.filename}`);
}

module.exports = { initializeSqliteDatabase };
