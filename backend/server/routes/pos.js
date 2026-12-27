// server/routes/pos.js
// Phase 7 — POS reconciliation REST API
//
// Endpoints:
//   POST   /api/pos/snapshots            — upload a raw PLU export (JSON body)
//   GET    /api/pos/snapshots            — list all snapshots (metadata only, no rows)
//   GET    /api/pos/snapshots/:id        — get one snapshot (with rows)
//   DELETE /api/pos/snapshots/:id        — soft-delete a snapshot
//
//   GET    /api/pos/sales                — all pos_sales rows (optional ?snapshotId=)
//   POST   /api/pos/sales/batch          — insert a batch of pos_sales rows
//   PATCH  /api/pos/sales/:id            — update one pos_sales row (e.g. itemId backfill)
//
//   POST   /api/pos/reconciliations      — save a reconciliation report snapshot
//   GET    /api/pos/reconciliations      — list all reconciliation snapshots
//   GET    /api/pos/reconciliations/:id  — get one reconciliation (with rows)
//   DELETE /api/pos/reconciliations/:id  — delete a reconciliation

'use strict';

const express = require('express');
const { randomUUID } = require('crypto');
const requirePermission = require('../middleware/requirePermission');
const { allocateSaleFefo } = require('./stock-balance');
const router = express.Router();
const DEFAULT_SITE_ID = 'local-main-site';
router.use('/import', require('./pos-import'));

// ─── helpers ────────────────────────────────────────────────────────────────────

function now() { return new Date().toISOString(); }

/**
 * Lightweight conflict guard — skip if server row is newer.
 * Returns true if the upsert should proceed.
 */
function _newerThanServer(serverRow, clientUpdatedAt) {
  if (!serverRow) return true;
  if (!clientUpdatedAt) return true;
  return new Date(clientUpdatedAt) >= new Date(serverRow.updated_at);
}

function salesParams(entry, id, ts) {
  return [
    id,
    entry.snapshot_id   || entry.snapshotId   || null,
    entry.upc           || null,
    entry.description   || null,
    entry.item_id       || entry.itemId       || null,
    entry.item_name     || entry.itemName     || null,
    entry.qty_sold      ?? entry.qtySold      ?? 0,
    entry.cumulative_qty ?? entry.cumulativeQty ?? 0,
    entry.is_scale      ?? entry.isScale      ?? false,
    entry.sell_price    ?? entry.sellPrice    ?? null,
    entry.revenue       ?? null,
    entry.cost          ?? null,
    entry.logged_at     || entry.loggedAt     || ts,
    entry.needs_review  ?? entry.needsReview  ?? false,
    ts,
  ];
}

function existingSaleIds(db, entries) {
  const ids = entries.map(entry => entry.id).filter(Boolean);
  const found = new Set();
  for (let index = 0; index < ids.length; index += 500) {
    const chunk = ids.slice(index, index + 500);
    const placeholders = chunk.map((_, offset) => `$${offset + 1}`).join(',');
    for (const row of db.query(`SELECT id FROM pos_sales WHERE id IN (${placeholders})`, chunk).rows) found.add(row.id);
  }
  return found;
}

function allocateNewSales(db, entries, existingIds) {
  const totals = new Map();
  for (const entry of entries) {
    const itemId = entry.item_id ?? entry.itemId;
    const isScale = entry.is_scale ?? entry.isScale ?? false;
    if (existingIds.has(entry.id) || !itemId || isScale) continue;
    const quantity = Number(entry.qty_sold ?? entry.qtySold ?? 0);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    totals.set(itemId, (totals.get(itemId) || 0) + quantity);
  }
  for (const [itemId, quantity] of totals) {
    allocateSaleFefo(db, itemId, DEFAULT_SITE_ID, quantity, 'PLU sale allocation');
  }
}

function compactSnapshotRows(rows) {
  return (rows || []).map(row => ({
    upc: row.upc,
    quantity: Number(row.quantity || 0),
  })).filter(row => row.upc);
}

const SALES_UPSERT_SQL = `INSERT INTO pos_sales
   (id, snapshot_id, upc, description, item_id, item_name,
    qty_sold, cumulative_qty, is_scale, sell_price, revenue, cost,
    logged_at, needs_review, updated_at)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
 ON CONFLICT (id) DO UPDATE SET
   item_id        = EXCLUDED.item_id,
   item_name      = EXCLUDED.item_name,
   qty_sold       = EXCLUDED.qty_sold,
   cumulative_qty = EXCLUDED.cumulative_qty,
   is_scale       = EXCLUDED.is_scale,
   sell_price     = EXCLUDED.sell_price,
   revenue        = EXCLUDED.revenue,
   cost           = EXCLUDED.cost,
   needs_review   = EXCLUDED.needs_review,
   updated_at     = EXCLUDED.updated_at`;

// ─── POS SNAPSHOTS ───────────────────────────────────────────────────────────────

/**
 * POST /api/pos/snapshots
 * Body: { id?, filename, rows[], reportDate?, prevSnapshotId? }
 */
router.post('/snapshots', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  const { filename, rows, reportDate, prevSnapshotId, updated_at } = req.body;

  if (!filename || !Array.isArray(rows)) {
    return res.status(400).json({ error: 'filename and rows[] required' });
  }

  const id     = req.body.id || randomUUID();
  const ts     = updated_at || now();
  const siteId = req.igsSiteId || DEFAULT_SITE_ID;
  const compactRows = compactSnapshotRows(rows);

  try {
    // Conflict guard: skip if server already has a newer version
    const existing = await db.query('SELECT updated_at, site_id FROM pos_imports WHERE id = $1', [id]);
    if (existing.rows.length && existing.rows[0].site_id && existing.rows[0].site_id !== siteId) {
      return res.status(404).json({ error: 'Not found' });
    }
    if (existing.rows.length && !_newerThanServer(existing.rows[0], ts)) {
      return res.json({ ok: true, id, skipped: true });
    }

    await db.query(
      `INSERT INTO pos_imports
         (id, site_id, filename, imported_at, report_date, row_count, prev_snapshot_id, rows, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO UPDATE SET
         filename         = EXCLUDED.filename,
         site_id          = COALESCE(pos_imports.site_id, EXCLUDED.site_id),
         report_date      = EXCLUDED.report_date,
         row_count        = EXCLUDED.row_count,
         prev_snapshot_id = EXCLUDED.prev_snapshot_id,
         rows             = EXCLUDED.rows,
         updated_at       = EXCLUDED.updated_at`,
      [id, siteId, filename, ts, reportDate || null, compactRows.length, prevSnapshotId || null, JSON.stringify(compactRows), ts]
    );

    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/pos/snapshots
 * Returns metadata only (no rows column — can be large).
 * Optional ?since=<ISO> to fetch only updated snapshots.
 */
router.get('/snapshots', requirePermission('reports.view'), async (req, res, next) => {
  const db    = req.app.locals.db;
  const since = req.query.since ? new Date(req.query.since) : new Date(0);

  try {
    const { rows } = await db.query(
      `SELECT id, filename, imported_at, report_date, row_count,
              prev_snapshot_id, updated_at
       FROM pos_imports
       WHERE deleted_at IS NULL AND updated_at >= $1
       ORDER BY imported_at DESC`,
      [since]
    );
    res.json({ ok: true, snapshots: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/pos/snapshots/:id
 * Returns the full snapshot including rows[].
 */
router.get('/snapshots/:id', requirePermission('reports.view'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const { rows } = await db.query(
      `SELECT * FROM pos_imports WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, snapshot: rows[0] });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/pos/snapshots/:id
 * Soft-delete only (preserves pos_sales FK integrity).
 */
router.delete('/snapshots/:id', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    await db.query(
      `UPDATE pos_imports SET deleted_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ─── SALES LOG ───────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/sales
 * Optional query params:
 *   ?snapshotId=<uuid>   — filter by snapshot
 *   ?since=<ISO>         — filter by updated_at
 *   ?needsReview=true    — only unmatched rows
 */
router.get('/sales', requirePermission('reports.view'), async (req, res, next) => {
  const db = req.app.locals.db;
  const { snapshotId, since, needsReview } = req.query;

  const conditions = ['deleted_at IS NULL'];
  const params     = [];

  if (snapshotId) {
    params.push(snapshotId);
    conditions.push(`snapshot_id = $${params.length}`);
  }
  if (since) {
    params.push(new Date(since));
    conditions.push(`updated_at >= $${params.length}`);
  }
  if (needsReview === 'true') {
    conditions.push('needs_review = TRUE');
  }

  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

  try {
    const { rows } = await db.query(
      `SELECT * FROM pos_sales ${where} ORDER BY logged_at DESC`,
      params
    );
    res.json({ ok: true, sales: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/pos/sales/batch
 * Body: { entries: [ salesLog row, ... ] }
 * Upserts all rows — called by the client after diffing two snapshots.
 */
router.post('/sales/batch', requirePermission('pos.manage'), async (req, res) => {
  const db = req.app.locals.db;
  const sourceEntries = req.body.entries;

  if (!Array.isArray(sourceEntries) || !sourceEntries.length) {
    return res.status(400).json({ error: 'entries[] required' });
  }

  const entries = sourceEntries.map(entry => ({ ...entry, id: entry.id || randomUUID() }));

  const results = { inserted: 0, skipped: 0, errors: [] };
  const skipConflictCheck = req.query.conflict === 'skip';

  const writeUnchecked = () => {
    if (typeof db.runBatch === 'function') {
      const paramRows = entries.map(e => {
        const id = e.id;
        const ts = e.updated_at || now();
        return salesParams(e, id, ts);
      });
      const result = db.runBatch(SALES_UPSERT_SQL, paramRows);
      results.inserted += Number(result.rowCount || entries.length);
      return;
    }

    for (const e of entries) {
      const id = e.id;
      const ts = e.updated_at || now();
      try {
        db.query(SALES_UPSERT_SQL, salesParams(e, id, ts));
        results.inserted++;
      } catch (err) {
        results.errors.push({ id, reason: err.message });
      }
    }
  };

  if (skipConflictCheck) {
    try {
      const existingIds = existingSaleIds(db, entries);
      if (typeof db.runBatch === 'function') writeUnchecked();
      else if (typeof db.transaction === 'function') db.transaction(writeUnchecked);
      else writeUnchecked();
      if (typeof db.transaction === 'function') db.transaction(() => allocateNewSales(db, entries, existingIds));
      else allocateNewSales(db, entries, existingIds);
      return res.json({ ok: true, ...results });
    } catch (err) {
      results.errors.push({ reason: err.message });
      return res.json({ ok: true, ...results });
    }
  }

  for (const e of entries) {
    const id = e.id || randomUUID();
    const ts = e.updated_at || now();
    try {
      // Conflict guard
      const ex = await db.query('SELECT updated_at FROM pos_sales WHERE id = $1', [id]);
      if (ex.rows.length && !_newerThanServer(ex.rows[0], ts)) {
        results.skipped++; continue;
      }

      await db.query(SALES_UPSERT_SQL, salesParams(e, id, ts));
      results.inserted++;
    } catch (err) {
      results.errors.push({ id, reason: err.message });
    }
  }

  res.json({ ok: true, ...results });
});

/**
 * POST /api/pos/sales/backfill
 * Body: { mappings: [{ upc, itemId, itemName }], snapshotId? }
 * Links unmatched sales rows to newly-created inventory stubs.
 */
router.post('/sales/backfill', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  const mappings = Array.isArray(req.body?.mappings) ? req.body.mappings : null;
  const snapshotId = req.body?.snapshotId || null;

  if (!mappings) return res.status(400).json({ error: 'mappings[] required' });
  if (mappings.length > 5000) return res.status(400).json({ error: 'mappings[] limit is 5000' });

  try {
    let updated = 0;
    const write = () => {
      for (const mapping of mappings) {
        const upc = String(mapping.upc || '').trim();
        const itemId = mapping.item_id || mapping.itemId || null;
        const itemName = mapping.item_name || mapping.itemName || null;
        if (!upc || !itemId) continue;
        const params = [itemId, itemName, upc];
        const snapshotClause = snapshotId ? ` AND snapshot_id = $${params.push(snapshotId)}` : '';
        const result = db.query(
          `UPDATE pos_sales
              SET item_id = $1,
                  item_name = $2,
                  needs_review = FALSE,
                  updated_at = NOW()
            WHERE deleted_at IS NULL
              AND item_id IS NULL
              AND upc = $3${snapshotClause}`,
          params
        );
        updated += Number(result.rowCount || 0);
      }
    };

    if (typeof db.transaction === 'function') db.transaction(write);
    else write();
    res.json({ ok: true, updated });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/pos/sales/:id
 * Partial update — used for itemId/itemName backfill and needsReview flag.
 * Body: { item_id?, item_name?, needs_review?, sell_price?, revenue?, cost? }
 */
router.patch('/sales/:id', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  const allowed = ['item_id', 'item_name', 'needs_review', 'sell_price', 'revenue', 'cost'];
  const updates = [];
  const vals    = [];

  for (const col of allowed) {
    if (col in req.body) {
      vals.push(req.body[col]);
      updates.push(`${col} = $${vals.length}`);
    }
  }

  if (!updates.length) return res.status(400).json({ error: 'No valid fields to update' });

  vals.push(now());
  updates.push(`updated_at = $${vals.length}`);
  vals.push(req.params.id);

  try {
    const { rowCount } = await db.query(
      `UPDATE pos_sales SET ${updates.join(', ')} WHERE id = $${vals.length} AND deleted_at IS NULL`,
      vals
    );
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/pos/sales/by-snapshot/:snapshotId
 * Soft-delete all sales rows for a snapshot.
 */
router.delete('/sales/by-snapshot/:snapshotId', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const { rowCount } = await db.query(
      `UPDATE pos_sales
       SET deleted_at = NOW(), updated_at = NOW()
       WHERE snapshot_id = $1 AND deleted_at IS NULL`,
      [req.params.snapshotId]
    );
    res.json({ ok: true, deleted: rowCount || 0 });
  } catch (err) {
    next(err);
  }
});

// ─── RECONCILIATIONS ────────────────────────────────────────────────────────────

/**
 * GET /api/pos/reconciliation/report
 * Computes the reconciliation summary in SQL so large sales/stock histories do
 * not need to be shipped to the renderer.
 */
router.get('/reconciliation/report', requirePermission('reports.view'), async (req, res, next) => {
  try {
    const db = req.app.locals.db;
    if (!db.filename || db.filename === ':memory:') {
      return res.json({ok:true,data:require('./reconciliation-report').reconciliationReport(db,req.igsSiteId,req.query)});
    }
    const report = await require('./reconciliation-task').runReport(db.filename, req.igsSiteId, req.query, !!req.acceptsEncodings('gzip'));
    res.vary('Accept-Encoding');
    if (report.encoding) res.set('Content-Encoding', report.encoding);
    res.type('json').send(report.encoding ? Buffer.from(report.body) : report.body);
  }
  catch(err) { next(err); }
});

/**
 * POST /api/pos/reconciliations
 * Body: { id?, date_from?, date_to?, period_days?, rows[] }
 * Upserts a reconciliation report snapshot.
 */
router.post('/reconciliations', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  const { date_from, date_to, period_days, rows, updated_at } = req.body;

  if (!Array.isArray(rows)) {
    return res.status(400).json({ error: 'rows[] required' });
  }

  const id = req.body.id || randomUUID();
  const ts = updated_at || now();

  try {
    const siteId=req.igsSiteId||DEFAULT_SITE_ID;
    if(req.body.site_id&&req.body.site_id!==siteId)return res.status(403).json({error:'Request site does not match the active site'});
    const existing = await db.query('SELECT updated_at,site_id FROM reconciliations WHERE id = $1', [id]);
    if(existing.rows[0]&&existing.rows[0].site_id!==siteId)return res.status(404).json({error:'Not found'});
    if (existing.rows.length && !_newerThanServer(existing.rows[0], ts)) {
      return res.json({ ok: true, id, skipped: true });
    }

    await db.query(
      `INSERT INTO reconciliations
         (id, generated_at, date_from, date_to, period_days, rows, updated_at,site_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7,$8)
       ON CONFLICT (id) DO UPDATE SET
         date_from   = EXCLUDED.date_from,
         date_to     = EXCLUDED.date_to,
         period_days = EXCLUDED.period_days,
         rows        = EXCLUDED.rows,
         updated_at  = EXCLUDED.updated_at`,
      [id, ts, date_from || null, date_to || null, period_days ?? null, JSON.stringify(rows), ts,siteId]
    );

    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/pos/reconciliations
 * Returns metadata only (no rows). Optional ?since=<ISO>.
 */
router.get('/reconciliations', requirePermission('reports.view'), async (req, res, next) => {
  const db    = req.app.locals.db;
  const since = req.query.since ? new Date(req.query.since) : new Date(0);
  try {
    const { rows } = await db.query(
      `SELECT id, generated_at, date_from, date_to, period_days, updated_at
       FROM reconciliations
       WHERE updated_at >= $1 AND deleted_at IS NULL AND site_id=$2
       ORDER BY generated_at DESC`,
      [since,req.igsSiteId||DEFAULT_SITE_ID]
    );
    res.json({ ok: true, reconciliations: rows });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/pos/reconciliations/:id
 * Returns the full reconciliation including rows[].
 */
router.get('/reconciliations/:id', requirePermission('reports.view'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const { rows } = await db.query(
      'SELECT * FROM reconciliations WHERE id = $1 AND deleted_at IS NULL AND site_id=$2',
      [req.params.id,req.igsSiteId||DEFAULT_SITE_ID]
    );
    if (!rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, reconciliation: rows[0] });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/pos/reconciliations/:id
 * Soft delete so reconciliation history remains in SQLite.
 */
router.delete('/reconciliations/:id', requirePermission('pos.manage'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const { rowCount } = await db.query(
      'UPDATE reconciliations SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL AND site_id=$2',
      [req.params.id,req.igsSiteId||DEFAULT_SITE_ID]
    );
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
