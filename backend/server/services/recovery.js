'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const TABLES = ['companies', 'sites', 'users', 'suppliers', 'departments', 'items', 'locations', 'inventory_lots', 'inventory_balances', 'item_locations',
  'settings', 'branding_assets', 'inventory_documents', 'inventory_document_lines', 'order_history', 'print_queue',
  'pos_imports', 'pos_sales', 'reconciliations', 'inventory_events',
  'activity_log', 'app_logs', 'sync_queue', 'inventory_operations', 'api_tokens'];
const FORMAT = 'igs-recovery';
const ARCHIVE_FORMAT = 'igs-recovery-archive';
const ARCHIVE_MAGIC = Buffer.from('IGSB2');
const ARCHIVE_SALT_BYTES = 16;
const ARCHIVE_IV_BYTES = 12;
const ARCHIVE_TAG_BYTES = 16;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = message => Object.assign(new Error(message), { status: 400 });
const safeImageName = name => typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== '.' && name !== '..';

// Recovery files from releases before the unified inventory schema remain
// usable. Verify their original checksum before translating any records.
function upgradeLegacyTables(tables) {
  if (!tables || !Object.prototype.hasOwnProperty.call(tables, 'batches')) return tables;
  const renamed = {
    inventory_lots: 'batches', inventory_balances: 'stock_balances',
    inventory_events: 'stock_log', inventory_documents: 'invoice_headers',
    inventory_document_lines: 'invoice_lines', pos_imports: 'pos_snapshots', pos_sales: 'sales_log',
  };
  const expected = [...TABLES.map(table => renamed[table] || table), 'consumption_log', 'discard_log'];
  if (Object.keys(tables).length !== expected.length || expected.some(table => !Array.isArray(tables[table]))) {
    throw invalid('Incomplete legacy recovery tables');
  }
  const upgraded = Object.fromEntries(TABLES.map(table => [table, tables[renamed[table] || table]]));
  const eventRows = (rows, type) => rows.map(row => {
    if (!row || !Number.isFinite(Number(row.quantity))) throw invalid('Invalid legacy recovery quantity');
    return { ...row, type, quantity: -Math.abs(Number(row.quantity)) };
  });
  upgraded.inventory_events = [
    ...upgraded.inventory_events,
    ...eventRows(tables.consumption_log, 'consumption'),
    ...eventRows(tables.discard_log, 'discard'),
  ];
  for (const table of ['pos_imports', 'pos_sales']) {
    upgraded[table] = upgraded[table].map(row => ({ ...row, site_id: row.site_id || 'local-main-site' }));
  }
  return upgraded;
}

function exportRecovery(db, dataDir) {
  return db.transaction(() => {
    const unknown = db.query("SELECT name FROM sqlite_master WHERE type='table'").rows
      .map(row => row.name).filter(name => !name.startsWith('sqlite_') && !TABLES.includes(name) && name !== 'session');
    if (unknown.length) throw new Error('Recovery export does not cover tables: ' + unknown.join(', '));
    // Preserve JSON text exactly, including scalar strings, booleans, and malformed legacy text.
    const tables = Object.fromEntries(TABLES.map(table => [table, db.query(`SELECT * FROM ${table}`, [], { raw: true }).rows]));
    const images = {};
    for (const item of tables.items) {
      if (!item.image_path) continue;
      if (!safeImageName(item.image_path)) throw new Error('Invalid stored image path');
      const filename = path.join(dataDir, 'item-images', item.image_path);
      if (fs.lstatSync(filename).isSymbolicLink()) throw new Error('Image symlinks are not supported');
      images[item.image_path] = fs.readFileSync(filename).toString('base64');
    }
    const content = { format: FORMAT, version: 1, schemaVersion: 2, exportedAt: new Date().toISOString(), tables, images };
    const backup = { ...content, checksum: digest(content) };
    if (Buffer.byteLength(JSON.stringify(backup)) > 200 * 1024 * 1024) throw new Error('Recovery backup exceeds the 200 MB restore limit');
    return backup;
  }, { deferred: true });
}

function restoreRecovery(db, dataDir, backup) {
  if (!backup || backup.format !== FORMAT || backup.version !== 1) throw invalid('Unsupported recovery backup');
  const { checksum, ...content } = backup;
  if (checksum !== digest(content)) throw invalid('Recovery backup checksum mismatch');
  if (backup.schemaVersion != null && ![1, 2].includes(backup.schemaVersion)) throw invalid('Unsupported recovery schema version');
  if (!backup.tables || !backup.images || typeof backup.images !== 'object' || Array.isArray(backup.images)) throw invalid('Invalid recovery backup');
  backup = { ...backup, tables: upgradeLegacyTables(backup.tables) };
  // Legacy queue/history rows belonged to the original main site.
  for (const table of ['order_history','print_queue']) {
    if (Array.isArray(backup.tables?.[table])) backup = {...backup,tables:{...backup.tables,
      [table]:backup.tables[table].map(row=>row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).length
        ? {...row,site_id:row.site_id||'local-main-site'} : row)}};
  }
  if (Object.keys(backup.tables).length !== TABLES.length) throw invalid('Incomplete recovery tables');
  const columns = {};
  for (const table of TABLES) {
    const rows = backup.tables[table];
    if (!Array.isArray(rows)) throw invalid(`Missing recovery table: ${table}`);
    columns[table] = new Set(db.query('SELECT name FROM pragma_table_info($1)', [table]).rows.map(row => row.name));
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.keys(row).length ||
          Object.keys(row).some(key => !columns[table].has(key))) throw invalid(`Invalid recovery record: ${table}`);
    }
  }
  let activeAdmin;
  try {
    activeAdmin = backup.tables.users.some(user => user.active && !user.deleted_at &&
      (Array.isArray(user.permissions) ? user.permissions : JSON.parse(user.permissions || '[]')).includes('*'));
  } catch { throw invalid('Invalid recovery permissions'); }
  if (!activeAdmin) throw invalid('Backup must contain an active full administrator');
  const images = new Map();
  for (const [name, encoded] of Object.entries(backup.images)) {
    if (!safeImageName(name) || typeof encoded !== 'string' || !encoded.length) throw invalid('Invalid recovery image');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw invalid('Invalid recovery image encoding');
    images.set(name, bytes);
  }
  for (const item of backup.tables.items) {
    if (item.image_path && !images.has(item.image_path)) throw invalid('Backup is missing an item image');
  }

  const imageDir = path.join(dataDir, 'item-images');
  fs.mkdirSync(imageDir, { recursive: true });
  const staged = [];
  const names = new Map();
  try {
    // New names keep old images intact if the transaction fails or the process exits.
    for (const [name, bytes] of images) {
      const restoredName = `restore-${crypto.randomUUID()}${path.extname(name)}`;
      const filename = path.join(imageDir, restoredName);
      fs.writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600, flush: true });
      staged.push(filename);
      names.set(name, restoredName);
    }
    return db.transaction(() => {
      db.exec('PRAGMA defer_foreign_keys = ON');
      db.exec('DELETE FROM session');
      for (const table of [...TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
      let records = 0;
      for (const table of TABLES) {
        for (const original of backup.tables[table]) {
          const row = { ...original };
          if (table === 'items' && row.image_path) row.image_path = names.get(row.image_path);
          const keys = Object.keys(row);
          db.query(`INSERT INTO ${table} (${keys.map(key => `"${key}"`).join(',')}) VALUES (${keys.map((_, index) => '$' + (index + 1)).join(',')})`,
            Object.values(row).map(value => value !== null && typeof value === 'object' ? JSON.stringify(value) : value));
          records++;
        }
      }
      if (db.query('SELECT * FROM pragma_foreign_key_check').rows.length) throw invalid('Recovery records contain broken relationships');
      return { records, images: images.size };
    });
  } catch (err) {
    for (const filename of staged) fs.rmSync(filename, { force: true });
    throw err;
  }
}

// A compressed recovery envelope is deliberately built from the validated JSON
// payload so old recovery files remain the canonical interchange format.
function archiveKey(password, salt) {
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 256) {
    throw invalid('Backup password must be between 8 and 256 bytes');
  }
  return crypto.scryptSync(password, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function exportRecoveryArchive(db, dataDir, password) {
  const recovery = exportRecovery(db, dataDir);
  const envelope = { format: ARCHIVE_FORMAT, version: 1, compression: 'gzip', manifest: {
    recoveryFormat: recovery.format, recoveryVersion: recovery.version,
    schemaVersion: recovery.schemaVersion, exportedAt: recovery.exportedAt,
    tables: Object.fromEntries(TABLES.map(table => [table, recovery.tables[table].length])),
    images: Object.keys(recovery.images).length,
  }, recovery };
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(envelope)), { level: 9 });
  return encryptArchive(compressed,password);
}

function encryptArchive(compressed,password,magic=ARCHIVE_MAGIC) {
  const salt = crypto.randomBytes(ARCHIVE_SALT_BYTES);
  const iv = crypto.randomBytes(ARCHIVE_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', archiveKey(password, salt), iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  return Buffer.concat([magic, salt, iv, cipher.getAuthTag(), encrypted]);
}

function restoreRecoveryArchive(db, dataDir, bytes, password) {
  bytes = decryptArchive(bytes,password);
  let envelope;
  try { envelope = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: 200 * 1024 * 1024 }).toString('utf8')); }
  catch { throw invalid('Invalid or damaged recovery archive'); }
  if (!envelope || envelope.format !== ARCHIVE_FORMAT || envelope.version !== 1 || envelope.compression !== 'gzip') {
    throw invalid('Unsupported recovery archive');
  }
  if (!envelope.recovery) throw invalid('Recovery archive is missing its payload');
  return restoreRecovery(db, dataDir, envelope.recovery);
}

function decryptArchive(bytes,password,magic=ARCHIVE_MAGIC) {
  if (!Buffer.isBuffer(bytes)) {
    throw invalid('Invalid recovery archive');
  }
  if (bytes.subarray(0, magic.length).equals(magic)) {
    const headerLength = magic.length + ARCHIVE_SALT_BYTES + ARCHIVE_IV_BYTES + ARCHIVE_TAG_BYTES;
    if (bytes.length <= headerLength) throw invalid('Invalid recovery archive');
    const offset = magic.length;
    const salt = bytes.subarray(offset, offset + ARCHIVE_SALT_BYTES);
    const iv = bytes.subarray(offset + ARCHIVE_SALT_BYTES, offset + ARCHIVE_SALT_BYTES + ARCHIVE_IV_BYTES);
    const tag = bytes.subarray(offset + ARCHIVE_SALT_BYTES + ARCHIVE_IV_BYTES, headerLength);
    const encrypted = bytes.subarray(headerLength);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', archiveKey(password, salt), iv);
      decipher.setAuthTag(tag);
      bytes = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    } catch { throw invalid('Incorrect backup password or damaged recovery archive'); }
  } else {
    throw invalid('Invalid recovery archive');
  }
  return bytes;
}

module.exports = { encryptArchive, decryptArchive, TABLES, FORMAT, ARCHIVE_FORMAT, exportRecovery, restoreRecovery, exportRecoveryArchive, restoreRecoveryArchive };
