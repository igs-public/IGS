'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createSqlitePool } = require('../db/sqlite/pool');
const { initializeSqliteDatabase } = require('../db/sqlite/initialize');
const { exportRecovery, restoreRecovery, exportRecoveryArchive, restoreRecoveryArchive } = require('../services/recovery');

function create() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-recovery-'));
  const db = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
  initializeSqliteDatabase(db);
  return { dir, db };
}
function seed(handle) {
  const { db, dir } = handle;
  db.query('INSERT INTO users (id, username, password_hash, role, permissions) VALUES (7,$1,$2,$3,$4)',
    ['owner', 'test-hash', 'admin', '["*"]']);
  db.query('INSERT INTO users (id, username, password_hash, role, permissions) VALUES (9,$1,$2,$3,$4)',
    ['worker', 'worker-hash', 'worker', '[]']);
  db.query('INSERT INTO items (id,name,image_path,category) VALUES ($1,$2,$3,$4)', ['item', 'Recovery Item', 'qa.webp', 'QA']);
  db.query('INSERT INTO inventory_events (id,item_id,type,quantity,user_id) VALUES ($1,$2,$3,12,9)', ['stock', 'item', 'receive']);
  db.query('INSERT INTO settings (key,value) VALUES ($1,$2)', ['categories', '["QA"]']);
  db.query('INSERT INTO branding_assets (id,mime_type,data_base64) VALUES ($1,$2,$3)', [
    'logo', 'image/png', Buffer.from('recovery-brand-logo').toString('base64'),
  ]);
  for (const [key, value] of Object.entries({ flag: true, numericString: '123', nullSetting: null, scalar: 3.5 })) {
    db.query('INSERT INTO settings (key,value) VALUES ($1,$2)', [key, JSON.stringify(value)]);
  }
  db.query('INSERT INTO session (sid,sess,expire) VALUES ($1,$2,$3)', ['old-session', '{}', '2099-01-01']);
  fs.mkdirSync(path.join(dir, 'item-images'));
  fs.writeFileSync(path.join(dir, 'item-images', 'qa.webp'), Buffer.from('fixture-image-bytes'));
}
function rechecksum(backup) {
  const { checksum, ...content } = backup;
  backup.checksum = crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}
function cleanup(handle) { handle.db.close(); fs.rmSync(handle.dir, { recursive: true, force: true }); }

test('pre-unification recovery files restore original accounts, signed history, POS links and images', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-legacy-recovery-'));
  const legacy = createSqlitePool({ filename: path.join(dir, 'old.sqlite') });
  const target = create();
  try {
    legacy.exec(fs.readFileSync(path.join(__dirname, '../db/sqlite/schema.sql'), 'utf8'));
    legacy.query("INSERT INTO users(id,username,password_hash,permissions) VALUES(7,'owner','legacy-hash','[\"*\"]')");
    legacy.query("INSERT INTO items(id,name,image_path) VALUES('old-item','Legacy Item','old.png')");
    legacy.query("INSERT INTO batches(id,item_id,site_id,quantity,remaining) VALUES('old-lot','old-item','local-main-site',12,9)");
    legacy.query("INSERT INTO stock_balances(item_id,site_id,quantity) VALUES('old-item','local-main-site',9)");
    legacy.query("INSERT INTO stock_log(id,item_id,batch_id,site_id,type,quantity,user_id) VALUES('receive','old-item','old-lot','local-main-site','batch_in',12,7)");
    legacy.query("INSERT INTO consumption_log(id,item_id,batch_id,site_id,quantity,user_id) VALUES('use','old-item','old-lot','local-main-site',2,7)");
    legacy.query("INSERT INTO discard_log(id,item_id,batch_id,site_id,quantity,reason,user_id) VALUES('discard','old-item','old-lot','local-main-site',1,'Expired',7)");
    legacy.query("INSERT INTO pos_snapshots(id,filename,report_date,rows) VALUES('pos','old.ttx','2026-10-20','[]')");
    legacy.query("INSERT INTO sales_log(id,snapshot_id,item_id,qty_sold) VALUES('sale','pos','old-item',3)");
    const names = ['companies', 'sites', 'users', 'suppliers', 'departments', 'items', 'locations', 'batches', 'stock_balances', 'item_locations',
      'settings', 'branding_assets', 'invoice_headers', 'invoice_lines', 'order_history', 'print_queue', 'pos_snapshots', 'sales_log',
      'reconciliations', 'stock_log', 'consumption_log', 'discard_log', 'activity_log', 'app_logs', 'sync_queue', 'inventory_operations', 'api_tokens'];
    const backup = { format: 'igs-recovery', version: 1, exportedAt: '2026-10-20T00:00:00.000Z',
      tables: Object.fromEntries(names.map(name => [name, legacy.query(`SELECT * FROM ${name}`, [], { raw: true }).rows])),
      images: { 'old.png': Buffer.from('legacy-image').toString('base64') } };
    rechecksum(backup);
    const original = JSON.stringify(backup);
    const result = restoreRecovery(target.db, target.dir, backup);
    assert.equal(result.images, 1);
    assert.equal(target.db.query('SELECT password_hash FROM users WHERE id=7').rows[0].password_hash, 'legacy-hash');
    assert.deepEqual(target.db.query('SELECT type,quantity,user_id FROM inventory_events ORDER BY id').rows, [
      { type: 'discard', quantity: -1, user_id: 7 }, { type: 'batch_in', quantity: 12, user_id: 7 }, { type: 'consumption', quantity: -2, user_id: 7 },
    ]);
    assert.equal(target.db.query('SELECT quantity FROM inventory_balances').rows[0].quantity, 9);
    assert.equal(target.db.query('SELECT remaining FROM inventory_lots').rows[0].remaining, 9);
    assert.equal(target.db.query('SELECT site_id FROM pos_sales').rows[0].site_id, 'local-main-site');
    const item = target.db.query('SELECT image_path FROM items').rows[0];
    assert.equal(fs.readFileSync(path.join(target.dir, 'item-images', item.image_path)).toString(), 'legacy-image');
    assert.deepEqual(target.db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
    assert.equal(JSON.stringify(backup), original, 'conversion must not mutate the original backup');
    backup.tables.items[0].name = 'Tampered';
    assert.throws(() => restoreRecovery(target.db, target.dir, backup), /checksum/);
    assert.equal(target.db.query('SELECT name FROM items').rows[0].name, 'Legacy Item');
  } finally {
    legacy.close();
    fs.rmSync(dir, { recursive: true, force: true });
    cleanup(target);
  }
});

test('full recovery preserves users, permissions, image bytes, and log attribution after restart', async () => {
  const source = create();
  const target = create();
  try {
    seed(source);
    seed(target);
    const backup = exportRecovery(source.db, source.dir);
    assert.equal(backup.tables.session, undefined);
    const result = restoreRecovery(target.db, target.dir, JSON.parse(JSON.stringify(backup)));
    assert.equal(result.images, 1);
    assert.equal(target.db.query('SELECT * FROM session').rows.length, 0);
    target.db.close();
    target.db = createSqlitePool({ filename: path.join(target.dir, 'test.sqlite') });
    initializeSqliteDatabase(target.db);
    const { reportAccountSetup } = require('../index');
    await reportAccountSetup(target.db);
    assert.equal(target.db.query('SELECT * FROM users WHERE username=$1', ['admin']).rows.length, 0);
    assert.equal(target.db.query('SELECT password_hash FROM users WHERE id=7').rows[0].password_hash, 'test-hash');
    assert.equal(target.db.query('SELECT permissions FROM users WHERE id=9').rows[0].permissions, '[]');
    assert.equal(target.db.query('SELECT user_id FROM inventory_events').rows[0].user_id, 9);
    for (const key of ['categories', 'flag', 'numericString', 'nullSetting', 'scalar']) {
      assert.deepEqual(target.db.query('SELECT value FROM settings WHERE key=$1', [key]).rows,
        source.db.query('SELECT value FROM settings WHERE key=$1', [key]).rows);
    }
    assert.deepEqual(target.db.query('SELECT mime_type, data_base64 FROM branding_assets').rows,
      source.db.query('SELECT mime_type, data_base64 FROM branding_assets').rows);
    const item = target.db.query('SELECT * FROM items').rows[0];
    assert.equal(fs.readFileSync(path.join(target.dir, 'item-images', item.image_path)).toString(), 'fixture-image-bytes');
    assert.deepEqual(target.db.query('SELECT * FROM pragma_foreign_key_check').rows, []);
    assert.equal(target.db.query('SELECT * FROM pragma_integrity_check').rows[0].integrity_check, 'ok');
  } finally { cleanup(source); cleanup(target); }
});

test('recovery assigns older order documents to the main site without mutating the backup',()=>{
  const source=create(),target=create();
  try{seed(source);const backup=exportRecovery(source.db,source.dir);
    backup.tables.order_history=[{id:'old-order',supplier_name:'Old supplier',lines:'[]'}];backup.tables.print_queue=[{id:'old-print',label_data:'{"barcode":"00123"}',copies:2}];rechecksum(backup);
    const original=JSON.stringify(backup);restoreRecovery(target.db,target.dir,backup);
    assert.equal(target.db.query("SELECT site_id FROM order_history WHERE id='old-order'").rows[0].site_id,'local-main-site');
    assert.equal(JSON.stringify(backup),original);
    assert.equal(target.db.query("SELECT site_id FROM print_queue WHERE id='old-print'").rows[0].site_id,'local-main-site');
    for(const invalid of [[],{}]){backup.tables.order_history=[invalid];rechecksum(backup);assert.throws(()=>restoreRecovery(target.db,target.dir,backup),/Invalid recovery record/);assert.equal(target.db.query('SELECT COUNT(*) n FROM order_history').rows[0].n,1);}
  }finally{cleanup(source);cleanup(target);}
});

test('recovery rejects damaged backups and unsafe image paths without modifying data', () => {
  const handle = create();
  try {
    seed(handle);
    const backup = exportRecovery(handle.db, handle.dir);
    backup.tables.items[0].name = 'tampered';
    assert.throws(() => restoreRecovery(handle.db, handle.dir, backup), /checksum/);
    backup.images['../escape'] = Buffer.from('bad').toString('base64');
    rechecksum(backup);
    assert.throws(() => restoreRecovery(handle.db, handle.dir, backup), /Invalid recovery image/);
    assert.equal(handle.db.query('SELECT name FROM items').rows[0].name, 'Recovery Item');
    assert.equal(handle.db.query('SELECT COUNT(*) AS count FROM session').rows[0].count, 1);
  } finally { cleanup(handle); }
});

test('failed recovery rolls back accounts, inventory, sessions, and staged images', () => {
  const handle = create();
  try {
    seed(handle);
    const backup = exportRecovery(handle.db, handle.dir);
    backup.tables.inventory_events[0].user_id = 999;
    rechecksum(backup);
    assert.throws(() => restoreRecovery(handle.db, handle.dir, backup), /broken relationships/);
    assert.equal(handle.db.query('SELECT user_id FROM inventory_events').rows[0].user_id, 9);
    assert.equal(handle.db.query('SELECT COUNT(*) AS count FROM session').rows[0].count, 1);
    assert.deepEqual(fs.readdirSync(path.join(handle.dir, 'item-images')), ['qa.webp']);
  } finally { cleanup(handle); }
});

test('recovery export fails rather than omit a missing image', () => {
  const handle = create();
  try {
    seed(handle);
    fs.unlinkSync(path.join(handle.dir, 'item-images', 'qa.webp'));
    assert.throws(() => exportRecovery(handle.db, handle.dir), /ENOENT/);
  } finally { cleanup(handle); }
});

test('compressed recovery archive round trips records and images', () => {
  const source = create();
  const target = create();
  try {
    seed(source);
    const archive = exportRecoveryArchive(source.db, source.dir, 'correct horse battery');
    assert.equal(archive.subarray(0, 5).toString(), 'IGSB2');
    assert.throws(() => restoreRecoveryArchive(target.db, target.dir, Buffer.from([0x1f, 0x8b]), 'correct horse battery'), /Invalid recovery archive/);
    assert.throws(() => restoreRecoveryArchive(target.db, target.dir, archive, 'wrong password'), /Incorrect backup password/);
    const result = restoreRecoveryArchive(target.db, target.dir, archive, 'correct horse battery');
    assert.equal(result.images, 1);
    assert.equal(target.db.query("SELECT name FROM items WHERE id='item'").rows[0].name, 'Recovery Item');
    assert.equal(target.db.query("SELECT data_base64 FROM branding_assets WHERE id='logo'").rows[0].data_base64, Buffer.from('recovery-brand-logo').toString('base64'));
    assert.equal(fs.readdirSync(path.join(target.dir, 'item-images')).length, 1);
  } finally { cleanup(source); cleanup(target); }
});

test('scheduled backups restore images, retain verified copies and skip failed exports', t => {
  const { backup } = require('../services/auto-backup');
  const live = create(), recovered = create();
  t.after(() => { cleanup(live); cleanup(recovered); });
  seed(live);
  const directory = path.join(live.dir, 'backups');
  const options = { directory, filename: live.db.filename, dataDir: live.dir, keep: 2, password: 'automatic-test-fixture' };
  const save = day => backup(options, new Date(Date.UTC(2026, 0, day)));
  const first = save(1), second = save(2);
  fs.writeFileSync(path.join(directory, 'manual.igsbackup'), 'unrelated');
  fs.renameSync(path.join(live.dir, 'item-images/qa.webp'), path.join(live.dir, 'missing'));
  assert.throws(() => save(3), /ENOENT/);
  assert.deepEqual(fs.readdirSync(directory).sort(), [first, second, 'manual.igsbackup']);
  fs.renameSync(path.join(live.dir, 'missing'), path.join(live.dir, 'item-images/qa.webp'));
  live.db.query("UPDATE users SET active=0 WHERE id=7");
  assert.throws(() => save(4), /active full administrator/);
  assert.deepEqual(fs.readdirSync(directory).sort(), [first, second, 'manual.igsbackup']);
  live.db.query("UPDATE users SET active=1 WHERE id=7");
  const last = save(5);
  assert.deepEqual(fs.readdirSync(directory).sort(), [second, last, 'manual.igsbackup']);
  const bytes = fs.readFileSync(path.join(directory, last));
  assert.throws(() => restoreRecoveryArchive(recovered.db, recovered.dir, bytes, 'incorrect-pass'), /password/);
  const result = restoreRecoveryArchive(recovered.db, recovered.dir, bytes, options.password);
  assert.equal(result.images, 1);
  const image = recovered.db.query('SELECT image_path FROM items').rows[0].image_path;
  assert.equal(fs.readFileSync(path.join(recovered.dir, 'item-images', image), 'utf8'), 'fixture-image-bytes');
});
