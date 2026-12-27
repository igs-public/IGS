// server/routes/invoices.js
// GET /api/invoices/:id/lines  — fetch invoice lines on demand
// POST /api/invoices/:id/lines — save lines for an invoice (batch upsert)
//
// Invoice headers and lines sync via the normal /api/sync/push + /api/sync/pull
// flow. These routes remain useful for direct invoice detail reads/writes.

const express = require('express');
const router  = express.Router();
const requirePermission = require('../middleware/requirePermission');
const { normalisePayload } = require('./sync-helpers');
const { scopeWrite, assertExistingSite } = require('./site-scope');
const { appendCursorFilter, appendPagination, pageResult, parsePagination } = require('./list-pagination');

const HEADER_COLS = [
  'id', 'site_id', 'supplier_id', 'supplier_name', 'invoice_no', 'invoice_date',
  'delivery_date', 'source', 'imported_at', 'total_lines', 'total_value',
  'zero_qty_count', 'status', 'updated_at', 'deleted_at',
];

const KNOWN_LINE_COLS = new Set([
  'id', 'invoice_id', 'item_id', 'sku', 'name',
  'qty_ordered', 'qty_received', 'unit_cost', 'meta', 'updated_at', 'deleted_at',
]);

const LINE_FIELD_MAP = {
  invoiceId:   'invoice_id',
  itemId:      'item_id',
  qtyOrdered:  'qty_ordered',
  qtyReceived: 'qty_received',
  unitCost:    'unit_cost',
  updatedAt:   'updated_at',
  deletedAt:   'deleted_at',
};

function normaliseLine(line) {
  const out = {};
  for (const [key, val] of Object.entries(line)) {
    const mapped = LINE_FIELD_MAP[key] || key;
    if (KNOWN_LINE_COLS.has(mapped)) out[mapped] = val;
  }
  return out;
}

function normaliseHeader(header) {
  return normalisePayload('inventory_documents', header);
}

function updateExpr(col, paramIndex) {
  if (col === 'updated_at') return `${col}=COALESCE($${paramIndex}::timestamptz, NOW())`;
  return `${col}=$${paramIndex}`;
}

function ensureInvoiceHeader(db, id, siteId) {
  assertExistingSite(db, 'inventory_documents', id, siteId);
  const header = db.query(
    `SELECT id FROM inventory_documents WHERE id = $1 AND site_id = $2 AND deleted_at IS NULL`,
    [id, siteId]
  );
  if (header.rows.length) return true;

  db.query(
    `INSERT INTO inventory_documents (id, site_id, total_lines, total_value, status, updated_at)
     VALUES ($1, $2, 0, 0, 'imported', NOW())
     ON CONFLICT (id) DO NOTHING`,
    [id, siteId]
  );
  return false;
}

// ── GET /api/invoices ─────────────────────────────────────────────────────────
router.get('/', requirePermission('reports.view'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const page = parsePagination(req.query);
    let query = 'SELECT * FROM inventory_documents WHERE deleted_at IS NULL';
    const params = [];
    if (req.query.since) {
      params.push(req.query.since);
      query += ` AND updated_at > $${params.length}`;
    }
    params.push(req.igsSiteId);
    query += ` AND site_id = $${params.length}`;
    query = appendCursorFilter(query, params, page, { sortColumn: 'updated_at' });
    const orderBy = page?.cursor !== undefined
      ? 'updated_at DESC, id DESC'
      : 'invoice_date DESC, imported_at DESC, updated_at DESC';
    query = appendPagination(`${query} ORDER BY ${orderBy}`, params, page);
    const { rows } = await db.query(query, params);
    res.json({ ok: true, ...pageResult(rows, page, row => row, { sortColumn: 'updated_at' }) });
  } catch (err) {
    next(err);
  }
});

// ── GET /api/invoices/:id ─────────────────────────────────────────────────────
router.get('/:id', requirePermission('reports.view'), async (req, res, next) => {
  if (req.params.id === 'lines') return next();
  const db = req.app.locals.db;
  try {
    const { rows } = await db.query('SELECT * FROM inventory_documents WHERE id = $1 AND site_id = $2', [req.params.id, req.igsSiteId]);
    if (!rows.length) return res.status(404).json({ error: 'Invoice not found' });
    res.json({ ok: true, data: rows[0] });
  } catch (err) {
    next(err);
  }
});

// ── POST /api/invoices ────────────────────────────────────────────────────────
router.post('/', requirePermission('invoices.import'), async (req, res, next) => {
  const db = req.app.locals.db;
  const payload = normaliseHeader(req.body);
  payload.site_id = req.igsSiteId;
  if (!payload.id) return res.status(400).json({ error: 'id required' });
  try {
    scopeWrite(db, 'inventory_documents', payload, req.igsSiteId);
    if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
    const cols = HEADER_COLS.filter(col => Object.prototype.hasOwnProperty.call(payload, col));
    const values = cols.map(col => payload[col]);
    const placeholders = cols.map((col, index) => (
      col === 'updated_at' ? `COALESCE($${index + 1}::timestamptz, NOW())` : `$${index + 1}`
    ));
    const updates = cols
      .filter(col => col !== 'id')
      .map(col => updateExpr(col, cols.indexOf(col) + 1));
    const result = await db.query(
      `INSERT INTO inventory_documents (${cols.join(', ')})
       VALUES (${placeholders.join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
       RETURNING *`,
      values
    );
    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// ── PUT /api/invoices/:id ─────────────────────────────────────────────────────
router.put('/:id', requirePermission('invoices.import'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    const payload = normaliseHeader({ ...req.body, id: req.params.id });
    scopeWrite(db, 'inventory_documents', payload, req.igsSiteId);
    delete payload.id;
    if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
    const cols = HEADER_COLS.filter(col => col !== 'id' && Object.prototype.hasOwnProperty.call(payload, col));
    if (!cols.length) return res.status(400).json({ error: 'No invoice fields supplied' });
    const values = [req.params.id, ...cols.map(col => payload[col])];
    const updates = cols.map((col, index) => updateExpr(col, index + 2));
    const result = await db.query(
      `UPDATE inventory_documents SET ${updates.join(', ')}
       WHERE id=$1 AND site_id=$${values.length + 1} RETURNING *`,
      [...values, req.igsSiteId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Invoice not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// ── DELETE /api/invoices/:id ──────────────────────────────────────────────────
router.delete('/:id', requirePermission('invoices.import'), async (req, res, next) => {
  const db = req.app.locals.db;
  try {
    await db.query('UPDATE inventory_documents SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND site_id = $2', [req.params.id, req.igsSiteId]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ── GET /api/invoices/:id/lines ────────────────────────────────────────────────
router.get('/:id/lines', requirePermission('reports.view'), async (req, res, next) => {
  const db = req.app.locals.db;
  const { id } = req.params;

  try {
    // Verify invoice header exists
    const header = await db.query(
      `SELECT id FROM inventory_documents WHERE id = $1 AND site_id = $2 AND deleted_at IS NULL`,
      [id, req.igsSiteId]
    );
    if (!header.rows.length) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    const { rows } = await db.query(
      `SELECT * FROM inventory_document_lines
       WHERE invoice_id = $1 AND deleted_at IS NULL
       ORDER BY updated_at ASC`,
      [id]
    );

    res.json({ ok: true, invoiceId: id, lines: rows });
  } catch (err) {
    next(err);
  }
});

// ── POST /api/invoices/:id/lines ───────────────────────────────────────────────
// Accepts an array of line objects. Each line is upserted.
// After upsert, updates the inventory_documents total_lines + total_value.
router.post('/:id/lines', requirePermission('invoices.import'), async (req, res, next) => {
  const db    = req.app.locals.db;
  const { id } = req.params;
  const { lines } = req.body;

  if (!Array.isArray(lines) || !lines.length) {
    return res.status(400).json({ error: 'lines[] array required' });
  }

  try {
    const result = db.transaction(() => {
    const headerExisted = ensureInvoiceHeader(db, id, req.igsSiteId);

    let applied = 0;
    for (const line of lines) {
      const norm = normaliseLine({ ...line, invoice_id: id });
      if (!norm.id) continue;  // lines must have a UUID id from the client
      scopeWrite(db, 'inventory_document_lines', norm, req.igsSiteId);
      const existing = db.query('SELECT invoice_id FROM inventory_document_lines WHERE id=$1', [norm.id]).rows[0];
      if (existing && existing.invoice_id !== id) throw Object.assign(new Error('Line belongs to a different invoice'), { status: 409 });

      const cols    = Object.keys(norm);
      const vals    = Object.values(norm).map(value => typeof value === 'object' && value !== null ? JSON.stringify(value) : value);
      const colList = cols.map(c => `"${c}"`).join(', ');
      const valList = cols.map((_, i) => `$${i + 1}`).join(', ');
      const updates = cols
        .filter(c => c !== 'id')
        .map((c, i) => `"${c}" = EXCLUDED."${c}"`)
        .join(', ');

      db.query(
        `INSERT INTO inventory_document_lines (${colList})
         VALUES (${valList})
         ON CONFLICT (id) DO UPDATE SET ${updates}, updated_at = NOW()`,
        vals
      );
      applied++;
    }

    // Recalculate header totals
    db.query(
      `UPDATE inventory_documents
       SET total_lines = (SELECT COUNT(*) FROM inventory_document_lines WHERE invoice_id = $1 AND deleted_at IS NULL),
           total_value = (SELECT COALESCE(SUM(qty_ordered * unit_cost), 0) FROM inventory_document_lines WHERE invoice_id = $1 AND deleted_at IS NULL),
           updated_at  = NOW()
       WHERE id = $1 AND site_id = $2`,
      [id, req.igsSiteId]
    );

    return { applied, headerCreated: !headerExisted };
    });
    res.json({ ok: true, invoiceId: id, ...result });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
