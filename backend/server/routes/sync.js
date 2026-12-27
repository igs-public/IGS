// server/routes/sync.js
// POST /api/sync/push  — receive a batch of compatibility operations from the client
// GET  /api/sync/pull  — return all records updated since ?since=<ISO timestamp>
//
// Conflict strategy: last-write-wins via updated_at timestamp.
// All business stores, including inventory_document_lines, are included in the sync envelope.

'use strict';
const express = require('express');
const router  = express.Router();
const { hasPermission } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');
const { COMPANY_REPORT_TABLES, sitePredicate, assertExistingSite, scopeWrite } = require('./site-scope');
const { assertWritePermission } = require('./write-permissions');
const {
  SYNCABLE_TABLES,
  SOFT_DELETE_TABLES,
  TABLE_ORDER,
  TABLE_PK,
  FK_DEPS,
  FIELD_MAP,
  KNOWN_COLS,
  DATE_COLS,
  UPSERT_EXCLUDE,
  getPK,
  sortOps,
  normalisePayload,
} = require('./sync-helpers');

const SYNC_WRITE_PERMISSIONS = {
  settings: 'settings.manage',
  suppliers: 'settings.manage',
  departments: 'settings.manage',
  locations: 'settings.manage',
  items: 'items.edit',
  inventory_lots: 'stock.receive',
  inventory_events: 'stock.count',
  item_locations: 'items.edit',
  inventory_documents: 'invoices.import',
  inventory_document_lines: 'invoices.import',
  order_history: 'orders.manage',
  print_queue: 'print.manage',
  pos_imports: 'pos.manage',
  pos_sales: 'pos.manage',
  reconciliations: 'pos.manage',
};

const SYNC_READ_PERMISSIONS = {
  settings: 'inventory.read',
  suppliers: 'inventory.read',
  departments: 'inventory.read',
  locations: 'inventory.read',
  items: 'inventory.read',
  inventory_lots: 'inventory.read',
  inventory_events: 'inventory.read',
  item_locations: 'inventory.read',
  inventory_documents: 'reports.view',
  inventory_document_lines: 'reports.view',
  order_history: 'reports.view',
  print_queue: 'print.manage',
  pos_imports: 'reports.view',
  pos_sales: 'reports.view',
  reconciliations: 'reports.view',
};

const DEFAULT_PULL_TABLES = [
  'settings',
  'suppliers',
  'departments',
  'locations',
  'items',
  'inventory_lots',
  'item_locations',
  'inventory_documents',
  'inventory_document_lines',
  'order_history',
  'print_queue',
  'inventory_events',
];

const SYNC_ITEM_LIST_COLS = [
  'id', 'name', 'sku', 'barcode', 'case_barcode', 'case_qty',
  'category', 'department_id', 'subdepartment_id', 'supplier', 'supplier_id',
  'retail_price', 'price_per_case', 'low_stock_threshold',
  'image_path', 'image_updated_at', 'pos_stub', 'updated_at', 'deleted_at',
];

function permissionForSyncOp(op) {
  if (op.table === 'items' && op.operation === 'delete') return 'items.delete';
  if (op.table === 'inventory_lots' && op.operation === 'delete') return 'stock.count';
  if (['items', 'inventory_lots'].includes(op.table)) return null;
  return SYNC_WRITE_PERMISSIONS[op.table];
}

function assertSyncPermission(user, op) {
  if (isAuthDisabled()) return;
  const permission = permissionForSyncOp(op);
  if (!permission || hasPermission(user, permission)) return;
  const err = new Error(`Missing permission: ${permission}`);
  err.status = 403;
  throw err;
}

function canReadSyncTable(user, table) {
  if (isAuthDisabled()) return true;
  const permission = SYNC_READ_PERMISSIONS[table];
  return !permission || hasPermission(user, permission);
}

function requestedSyncTables(query) {
  const raw = query.tables;
  if (!raw) return DEFAULT_PULL_TABLES;
  const names = (Array.isArray(raw) ? raw : String(raw).split(','))
    .flatMap(value => String(value).split(','))
    .map(value => value.trim())
    .filter(Boolean);
  const requested = new Set(names);
  const invalid = names.filter(name => !SYNCABLE_TABLES.has(name));
  if (invalid.length) {
    const err = new Error(`Invalid sync table(s): ${invalid.join(', ')}`);
    err.status = 400;
    throw err;
  }
  return TABLE_ORDER.filter(table => requested.has(table));
}

function syncSelectColumns(table, query) {
  if (table === 'items' && query.itemView === 'list') return SYNC_ITEM_LIST_COLS.join(', ');
  return '*';
}

function parseNonNegativeInt(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function parseSyncPage(query, tables) {
  const hasLimit = query.limit != null && query.limit !== '';
  const hasOffset = query.offset != null && query.offset !== '';
  if (!hasLimit && !hasOffset) return null;
  if (tables.length !== 1) {
    const err = new Error('Paginated sync pulls require exactly one table');
    err.status = 400;
    throw err;
  }

  const limit = parseNonNegativeInt(query.limit, 1000);
  const offset = parseNonNegativeInt(query.offset, 0);
  if (limit == null || limit < 1 || offset == null) {
    const err = new Error('Invalid sync pagination');
    err.status = 400;
    throw err;
  }
  return { limit: Math.min(limit, 5000), offset };
}

function applyOp(db, clientId, op, req) {
  const { operation, table, recordId, payload, updatedAt } = op;
  const pk = getPK(table);

  const normPayload = normalisePayload(table, payload);
  if (String(normPayload[pk] || '') !== String(recordId || '') || !recordId) {
    throw Object.assign(new Error('Record ID must match payload ID'), { status: 400 });
  }
  scopeWrite(db, table, normPayload, req.igsSiteId);
  assertWritePermission(db, table, normPayload, req.authUser || req.session?.user);
  if (table === 'inventory_events') normPayload.user_id = req.authUserId || req.session?.userId;
  const existing = db.query(
    `SELECT updated_at FROM ${table} WHERE "${pk}" = $1`, [recordId]
  );

  if (existing.rows.length > 0) {
    const serverTs = new Date(existing.rows[0].updated_at);
    const clientTs = new Date(updatedAt);
    if (serverTs > clientTs) return 'skipped';
  }

  const cols    = Object.keys(normPayload);
  const vals    = Object.values(normPayload).map(v =>
    typeof v === 'object' && v !== null ? JSON.stringify(v) : v
  );
  const colList = cols.map(c => `"${c}"`).join(', ');
  const valList = cols.map((_, i) => `$${i + 1}`).join(', ');

  const updates = cols
    .map((c, i) => ({ col: c, idx: i + 1 }))
    .filter(({ col }) => !UPSERT_EXCLUDE.has(col) && col !== pk)
    .map(({ col, idx }) => `"${col}" = $${idx}`)
    .join(', ');

  db.query(
    `INSERT INTO ${table} (${colList})
     VALUES (${valList})
     ON CONFLICT ("${pk}") DO UPDATE SET ${updates}, updated_at = NOW()`,
    vals
  );

  db.query(
    `INSERT INTO sync_queue (client_id, operation, table_name, record_id, payload, updated_at, synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
    [clientId, operation, table, recordId, JSON.stringify(normPayload), updatedAt]
  );

  return 'applied';
}

async function parentExistsInDb(db, table, normPayload) {
  if (table === 'departments') {
    if (normPayload.parent_id == null) return true;
    return (await db.query('SELECT 1 FROM departments WHERE id = $1 AND deleted_at IS NULL LIMIT 1', [normPayload.parent_id])).rows.length > 0;
  }
  if (table === 'items') {
    const departmentId = normPayload.department_id;
    const subdepartmentId = normPayload.subdepartment_id;
    if (!departmentId && subdepartmentId) return false;
    if (departmentId) {
      const parent = (await db.query('SELECT parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL LIMIT 1', [departmentId])).rows[0];
      if (!parent || parent.parent_id) return false;
    }
    if (subdepartmentId) {
      const child = (await db.query('SELECT parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL LIMIT 1', [subdepartmentId])).rows[0];
      if (!child || child.parent_id !== departmentId) return false;
    }
  }
  const dep = FK_DEPS[table];
  if (!dep) return true;
  const parentId = normPayload[dep.col];
  if (parentId == null) return true;
  const { rows } = await db.query(
    `SELECT 1 FROM ${dep.parentTable} WHERE ${dep.parentCol} = $1 LIMIT 1`,
    [parentId]
  );
  return rows.length > 0;
}

// ── POST /api/sync/push ───────────────────────────────────────────────────────
router.post('/push', async (req, res) => {
  const db = req.app.locals.db;
  const { clientId, ops } = req.body;

  if (!clientId || !Array.isArray(ops)) {
    return res.status(400).json({ error: 'clientId and ops[] required' });
  }

  const results    = { applied: 0, skipped: 0, deferred: 0, errors: [] };
  const orderedOps = sortOps(ops);
  const deferred   = [];

  for (const op of orderedOps) {
    const { operation, table, recordId, payload } = op;

    if (!SYNCABLE_TABLES.has(table)) {
      results.errors.push({ recordId, reason: `table '${table}' not syncable` });
      continue;
    }

    try {
      assertSyncPermission(req.authUser || req.session?.user, op);
      if (req.apiToken && COMPANY_REPORT_TABLES.has(table)) throw Object.assign(new Error('Company-wide sync is unavailable to site-bound tokens'), { status: 403 });

      if (operation === 'delete') {
        db.transaction(() => {
        assertExistingSite(db, table, recordId, req.igsSiteId);
        const pk = getPK(table);
        if (SOFT_DELETE_TABLES.has(table)) {
          db.query(
            `UPDATE ${table} SET deleted_at = NOW(), updated_at = NOW()
             WHERE "${pk}" = $1 AND (deleted_at IS NULL)`,
            [recordId]
          );
        } else {
          db.query(`DELETE FROM ${table} WHERE "${pk}" = $1`, [recordId]);
        }
        });
        results.applied++;
        continue;
      }

      if (operation === 'create' || operation === 'update' || operation === 'upsert') {
        const normPayload = normalisePayload(table, payload);
        const parentOk    = await parentExistsInDb(db, table, normPayload);

        if (!parentOk) { deferred.push({ op, normPayload }); continue; }

        const outcome = db.transaction(() => applyOp(db, clientId, op, req));
        results[outcome]++;
      }
    } catch (err) {
      results.errors.push({ recordId, reason: err.message });
    }
  }

  // Deferred retry — parent may have been inserted in the main pass above
  for (const { op, normPayload } of deferred) {
    const { table, recordId } = op;
    try {
      const parentOk = await parentExistsInDb(db, table, normPayload);
      if (!parentOk) {
        results.deferred++;
        results.errors.push({
          recordId,
          reason: `deferred: required parent record for ${table} is not yet on server`,
          retryable: true,
        });
        continue;
      }
      const outcome = db.transaction(() => applyOp(db, clientId, op, req));
      results[outcome]++;
    } catch (err) {
      results.errors.push({ recordId, reason: err.message });
    }
  }

  res.json({ ok: true, ...results });
});

// ── GET /api/sync/pull ────────────────────────────────────────────────────────
router.get('/pull', async (req, res, next) => {
  const db    = req.app.locals.db;
  const since = req.query.since ? new Date(req.query.since) : new Date(0);

  if (isNaN(since.getTime())) {
    return res.status(400).json({ error: 'Invalid since timestamp' });
  }

  try {
    const result = {};
    const tables = requestedSyncTables(req.query);
    const page = parseSyncPage(req.query, tables);
    const pagination = {};

    for (const table of tables) {
      if (!SYNCABLE_TABLES.has(table)) continue;
      if (!canReadSyncTable(req.authUser || req.session?.user, table)) continue;
      if (req.apiToken && COMPANY_REPORT_TABLES.has(table)) continue;

      if (table === 'settings') {
        const params = [since];
        let sql = `SELECT * FROM settings WHERE updated_at >= $1 ORDER BY updated_at ASC`;
        if (page) {
          params.push(page.limit, page.offset);
          sql += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
        }
        const { rows } = await db.query(sql, params);
        result[table] = rows;
        if (page) pagination[table] = { limit: page.limit, offset: page.offset, count: rows.length, hasMore: rows.length === page.limit };
        continue;
      }

      const cols = syncSelectColumns(table, req.query);
      const params = [since];
      const predicate = sitePredicate(table, 2);
      if (predicate) params.push(req.igsSiteId);
      let sql = `SELECT ${cols} FROM ${table}
         WHERE updated_at >= $1 ${predicate ? 'AND ' + predicate : ''}
         ORDER BY updated_at ASC`;
      if (page) {
        params.push(page.limit, page.offset);
        sql += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
      }
      const { rows } = await db.query(sql, params);
      result[table] = rows;
      if (page) pagination[table] = { limit: page.limit, offset: page.offset, count: rows.length, hasMore: rows.length === page.limit };
    }

    res.json({ ok: true, since: since.toISOString(), data: result, ...(page ? { pagination } : {}) });
  } catch (err) {
    next(err);
  }
});

router.SYNCABLE_TABLES = SYNCABLE_TABLES;
router.SOFT_DELETE_TABLES = SOFT_DELETE_TABLES;
router.TABLE_ORDER = TABLE_ORDER;
router.TABLE_PK = TABLE_PK;
router.FIELD_MAP = FIELD_MAP;
router.KNOWN_COLS = KNOWN_COLS;
router.DATE_COLS = DATE_COLS;
router.getPK = getPK;
router.sortOps = sortOps;
router.normalisePayload = normalisePayload;
router.DEFAULT_PULL_TABLES = DEFAULT_PULL_TABLES;
router.requestedSyncTables = requestedSyncTables;
router.syncSelectColumns = syncSelectColumns;
router.parseSyncPage = parseSyncPage;

module.exports = router;
