'use strict';
const express = require('express');
const fs      = require('fs');
const os      = require('os');
const path    = require('path');
const crypto  = require('node:crypto');
const multer  = require('multer');
const pool    = require('../db/pool');
const router  = express.Router();
const sharp   = require('sharp');
const requirePermission = require('../middleware/requirePermission');
const { assertWritePermission } = require('./write-permissions');
const { normalisePayload } = require('./sync-helpers');
const { mergeSettingArray } = require('./settings-helpers');
const { appendCursorFilter, appendPagination, pageResult, parsePagination } = require('./list-pagination');

const IMAGE_MAX_UPLOAD_BYTES = Number(process.env.IGS_ITEM_IMAGE_UPLOAD_LIMIT || 12 * 1024 * 1024);
const IMAGE_MAX_EDGE = Number(process.env.IGS_ITEM_IMAGE_EDGE || 320);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMAGE_MAX_UPLOAD_BYTES, files: 1 },
  fileFilter(req, file, cb) {
    if (!/^image\//i.test(file.mimetype || '')) return cb(Object.assign(new Error('Only image uploads are allowed'), { status: 400 }));
    cb(null, true);
  },
});

function dataDir() {
  return process.env.IGS_DATA_DIR || path.join(os.homedir(), '.igs-inventory');
}

function imageDir() {
  return path.join(dataDir(), 'item-images');
}

function imagePathFromDb(relativePath) {
  if (!relativePath) return null;
  const clean = path.basename(String(relativePath));
  return path.join(imageDir(), clean);
}

function withImageUrl(item, req) {
  if (!item?.image_path) return item;
  return {
    ...item,
    image_url: `/api/items/${encodeURIComponent(item.id)}/image?v=${encodeURIComponent(item.image_updated_at || item.updated_at || '')}`,
  };
}

const ITEM_WRITE_COLS = [
  'id', 'name', 'sku', 'barcode', 'case_barcode', 'case_qty',
  'category', 'department_id', 'subdepartment_id', 'unit', 'supplier', 'supplier_id',
  'retail_price', 'price_per_case', 'cost_price', 'cost_per_case',
  'dc_suggested_retail', 'gross_margin', 'calc_suggested_retail',
  'retail_price_override', 'par_level', 'reorder_point',
  'low_stock_threshold', 'notes', 'image_path', 'image_mime',
  'image_width', 'image_height', 'image_size', 'image_updated_at',
  'tags', 'meta', 'pos_stub', 'created_at', 'updated_at', 'deleted_at',
];

const ITEM_LIST_COLS = [
  'id', 'name', 'sku', 'barcode', 'case_barcode', 'case_qty',
  'category', 'department_id', 'subdepartment_id', 'supplier', 'supplier_id',
  'retail_price', 'price_per_case', 'low_stock_threshold',
  'image_path', 'image_updated_at', 'pos_stub', 'updated_at', 'deleted_at',
];

const PHONE_LOOKUP_LIMIT = 12;

function encodeJson(value, fallback) {
  if (value == null || value === '') return JSON.stringify(fallback);
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function normalizeItemBody(body = {}) {
  const payload = normalisePayload('items', body);
  if (Object.prototype.hasOwnProperty.call(payload, 'tags')) payload.tags = encodeJson(payload.tags, []);
  if (Object.prototype.hasOwnProperty.call(payload, 'meta')) payload.meta = encodeJson(payload.meta, {});
  return payload;
}

function assertItemDepartmentHierarchy(payload) {
  const hasDepartment = Object.prototype.hasOwnProperty.call(payload, 'department_id');
  const hasSubdepartment = Object.prototype.hasOwnProperty.call(payload, 'subdepartment_id');
  if (!hasDepartment && !hasSubdepartment) return;

  const existing = payload.id
    ? pool.query('SELECT department_id, subdepartment_id FROM items WHERE id = $1', [payload.id]).rows[0]
    : null;
  const departmentId = hasDepartment ? (payload.department_id || null) : (existing?.department_id || null);
  const subdepartmentId = hasSubdepartment ? (payload.subdepartment_id || null) : (existing?.subdepartment_id || null);
  if (!departmentId && subdepartmentId) {
    const err = new Error('Select a department before selecting a subdepartment');
    err.status = 400;
    throw err;
  }
  if (departmentId) {
    const department = pool.query(
      'SELECT id, parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL AND active = 1',
      [departmentId]
    ).rows[0];
    if (!department || department.parent_id) {
      const err = new Error('Selected department is not available');
      err.status = 400;
      throw err;
    }
  }
  if (subdepartmentId) {
    const subdepartment = pool.query(
      'SELECT id, parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL AND active = 1',
      [subdepartmentId]
    ).rows[0];
    if (!subdepartment || subdepartment.parent_id !== departmentId) {
      const err = new Error('Selected subdepartment does not belong to the selected department');
      err.status = 400;
      throw err;
    }
  }
  payload.department_id = departmentId;
  payload.subdepartment_id = subdepartmentId;
}

function updateExpr(col, paramIndex) {
  if (col === 'updated_at') return `${col}=COALESCE($${paramIndex}::timestamptz, NOW())`;
  return `${col}=$${paramIndex}`;
}

function itemUpsertQuery(payload) {
  const cols = ITEM_WRITE_COLS.filter(col => Object.prototype.hasOwnProperty.call(payload, col));
  if (!cols.includes('updated_at')) {
    cols.push('updated_at');
    payload.updated_at = null;
  }
  const values = cols.map(col => payload[col]);
  const placeholders = cols.map((col, index) => (
    col === 'updated_at' ? `COALESCE($${index + 1}::timestamptz, NOW())` : `$${index + 1}`
  ));
  const updateCols = cols.filter(col => col !== 'id');
  const updates = updateCols.map(col => updateExpr(col, cols.indexOf(col) + 1));
  return {
    sql: `INSERT INTO items (${cols.join(', ')})
       VALUES (${placeholders.join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}
       RETURNING *`,
    values,
  };
}

function upsertItem(payload) {
  assertItemDepartmentHierarchy(payload);
  const query = itemUpsertQuery(payload);
  const result = pool.query(query.sql, query.values);
  return result.rows[0];
}

function barcodeVariants(value) {
  const compact = String(value == null ? '' : value).trim().replace(/[\s-]+/g, '');
  if (!compact) return [];
  const out = new Set([compact.toLowerCase()]);
  const digits = compact.replace(/\D/g, '');
  if (digits) {
    const noLeadingZeros = digits.replace(/^0+/, '') || '0';
    out.add(digits);
    out.add(noLeadingZeros);
    if (digits.length > 8) out.add(digits.slice(0, -1));
    if (noLeadingZeros.length > 8) out.add(noLeadingZeros.slice(0, -1));
    if (digits.length === 12) out.add('0' + digits);
    if (digits.length === 13 && digits.startsWith('0')) out.add(digits.slice(1));
    if (digits.length > 12) out.add(digits.slice(-12));
    if (digits.length > 13) out.add(digits.slice(-13));
  }
  return Array.from(out).filter(Boolean);
}

function movementRangeDays(range) {
  return ({ '1w': 7, '1m': 30, '6m': 183, '1y': 365 }[String(range || '').toLowerCase()] || 365);
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function dayKey(value) {
  const date = new Date(value || Date.now());
  return Number.isNaN(date.getTime()) ? new Date().toISOString().slice(0, 10) : date.toISOString().slice(0, 10);
}

function emptyMovementPoint(date) {
  return { date, received: 0, counted: null, sold: 0, discarded: 0, balance: 0 };
}

function movementPoint(map, date) {
  if (!map.has(date)) map.set(date, emptyMovementPoint(date));
  return map.get(date);
}

function parseBooleanQuery(value) {
  return ['1', 'true', 'yes', 'on'].includes(String(value || '').toLowerCase());
}

function parseLimit(value, fallback, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

function salesMovementQuery(itemId, barcodeKeys, startIso) {
  const params = [startIso, itemId];
  const clauses = ['item_id = $2'];
  const keys = Array.from(barcodeKeys || []).filter(Boolean);
  if (keys.length) {
    const exactPlaceholders = keys.map(key => {
      params.push(key);
      return `$${params.length}`;
    });
    clauses.push(`upc IN (${exactPlaceholders.join(', ')})`);

    const likePlaceholders = keys
      .filter(key => String(key).length >= 8)
      .map(key => {
        params.push(`%${key}%`);
        return `upc LIKE $${params.length}`;
      });
    if (likePlaceholders.length) clauses.push(`(${likePlaceholders.join(' OR ')})`);
  }

  return {
    sql: `SELECT id, upc, description, item_id, item_name, qty_sold, cumulative_qty, logged_at
            FROM pos_sales
           WHERE deleted_at IS NULL
             AND is_scale = FALSE
             AND logged_at >= $1
             AND (${clauses.join(' OR ')})
           ORDER BY logged_at ASC`,
    params,
  };
}

function salesMovementSummaryQuery(itemId, barcodeKeys, startIso) {
  const query = salesMovementQuery(itemId, barcodeKeys, startIso);
  return {
    sql: `SELECT date(logged_at) AS date, SUM(COALESCE(qty_sold, 0)) AS qty_sold
            FROM (${query.sql.replace(/ORDER BY logged_at ASC\s*$/i, '')}) matched_sales
           GROUP BY date(logged_at)
           ORDER BY date ASC`,
    params: query.params,
  };
}

// GET /api/items?since=<ISO>
router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const page = parsePagination(req.query);
    const { since, view } = req.query;
    const cols = view === 'list' ? ITEM_LIST_COLS.map(column => `items.${column}`).join(', ') : 'items.*';
    const params = [req.igsSiteId];
    let query = `SELECT ${cols},
      COALESCE((SELECT quantity FROM inventory_balances WHERE item_id=items.id AND site_id=$1), 0) AS on_hand,
      departments.code AS department_code, departments.name AS department_name,
      subdepartments.code AS subdepartment_code, subdepartments.name AS subdepartment_name
      FROM items
      LEFT JOIN (SELECT id, code, name FROM departments) AS departments ON departments.id = items.department_id
      LEFT JOIN (SELECT id, code, name FROM departments) AS subdepartments ON subdepartments.id = items.subdepartment_id
      WHERE items.deleted_at IS NULL`;
    if (since) {
      params.push(since);
      query += ` AND updated_at > $${params.length}`;
    }
    query = appendCursorFilter(query, params, page, { sortColumn: 'updated_at', idColumn: 'items.id' });
    query = appendPagination(`${query} ORDER BY updated_at DESC, items.id DESC`, params, page);
    const result = await pool.query(query, params);
    res.json({ ok: true, ...pageResult(result.rows, page, row => withImageUrl(row, req), { sortColumn: 'updated_at' }) });
  } catch (err) {
    next(err);
  }
});

// Inventory has a separate bounded contract; legacy catalog callers stay unchanged.
router.get('/inventory-page', requirePermission('inventory.read'), (req, res, next) => {
  try {
    const result = require('./inventory-page').inventoryPage(pool, req.igsSiteId, req.query);
    result.items = result.items.map(row => withImageUrl(row, req));
    res.json({ ok: true, data: result });
  } catch (err) { next(err); }
});

// GET /api/items/lookup?q=<barcode|sku|name>&exact=1
// The phone scanner must not need to download the inventory catalog to find one item.
router.get('/lookup', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const query = String(req.query.q || '').trim();
    if (!query) return res.status(400).json({ error: 'q is required' });
    if (query.length > 200) return res.status(400).json({ error: 'q is too long' });

    const exactOnly = ['1', 'true', 'yes', 'on'].includes(String(req.query.exact || '').toLowerCase());
    const compact = query.replace(/[\s-]+/g, '');
    const variantSet = new Set([
      query,
      compact,
      ...barcodeVariants(query),
      query.toUpperCase(),
      query.toLowerCase(),
    ].filter(Boolean));
    // Scanner hardware can return the UPC, EAN, or GTIN form of the same code.
    // Add the standard zero-padded forms so the primary match remains index-backed.
    for (const value of Array.from(variantSet)) {
      const digits = String(value).replace(/\D/g, '');
      if (!digits || digits.length > 14) continue;
      for (let width = Math.max(12, digits.length); width <= 14; width++) {
        variantSet.add(digits.padStart(width, '0'));
      }
    }
    const variants = Array.from(variantSet).slice(0, 32);
    const normalized = Array.from(new Set(variants.map(value => String(value).toLowerCase().replace(/[\s-]+/g, '')).filter(Boolean)));
    if (!normalized.length) normalized.push('');
    const params = [req.igsSiteId];
    const addValues = values => values.map(value => {
      params.push(value);
      return `$${params.length}`;
    }).join(', ');
    const exactValues = addValues(variants);
    const normalizedValues = addValues(normalized);
    const exactMatch = `(
      items.id IN (${exactValues})
      OR items.sku IN (${exactValues})
      OR items.barcode IN (${exactValues})
      OR items.case_barcode IN (${exactValues})
      OR LOWER(REPLACE(REPLACE(items.sku, '-', ''), ' ', '')) IN (${normalizedValues})
    )`;
    let where = exactMatch;
    let nameSearch = '';
    if (!exactOnly) {
      params.push(`%${query.replace(/[%_\\]/g, '\\$&')}%`);
      nameSearch = ` OR LOWER(items.name) LIKE LOWER($${params.length}) ESCAPE '\\'
        OR LOWER(items.sku) LIKE LOWER($${params.length}) ESCAPE '\\'
        OR LOWER(items.barcode) LIKE LOWER($${params.length}) ESCAPE '\\'`;
      where = `(${exactMatch}${nameSearch})`;
    }

    params.push(PHONE_LOOKUP_LIMIT);
    const itemCols = ITEM_LIST_COLS.map(column => `items.${column}`).join(', ');
    const result = await pool.query(
      `SELECT ${itemCols},
              COALESCE((SELECT quantity FROM inventory_balances WHERE item_id=items.id AND site_id=$1), 0) AS on_hand,
              departments.code AS department_code, departments.name AS department_name,
              subdepartments.code AS subdepartment_code, subdepartments.name AS subdepartment_name,
              lookup_location.id AS location_id,
              lookup_location.zone AS location_zone,
              COALESCE(lookup_location.label, lookup_location.name) AS location_shelf,
              latest_placement.level_index AS location_level_index
         FROM items
         LEFT JOIN (SELECT id, code, name FROM departments) AS departments ON departments.id = items.department_id
         LEFT JOIN (SELECT id, code, name FROM departments) AS subdepartments ON subdepartments.id = items.subdepartment_id
         LEFT JOIN item_locations AS latest_placement ON latest_placement.id = (
                SELECT item_locations.id
                  FROM item_locations
                  JOIN locations ON locations.id = item_locations.location_id
                 WHERE item_locations.item_id = items.id
                   AND item_locations.deleted_at IS NULL
                   AND locations.deleted_at IS NULL
                   AND COALESCE(locations.site_id, $1) = $1
                 ORDER BY item_locations.updated_at DESC, item_locations.id DESC
                 LIMIT 1
              )
         LEFT JOIN locations AS lookup_location ON lookup_location.id = latest_placement.location_id
        WHERE items.deleted_at IS NULL AND ${where}
        ORDER BY CASE WHEN ${exactMatch} THEN 0 ELSE 1 END, items.name COLLATE NOCASE ASC, items.id ASC
        LIMIT $${params.length}`,
      params
    );
    res.json({ ok: true, data: result.rows.map(row => withImageUrl(row, req)) });
  } catch (err) {
    next(err);
  }
});

// GET /api/items/:id/movements?range=1w|1m|6m|1y&includeEvents=1&eventsLimit=100
router.get('/:id/movements', requirePermission('reports.view'), async (req, res, next) => {
  try {
    const itemResult = await pool.query('SELECT * FROM items WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    if (!itemResult.rows.length) return res.status(404).json({ error: 'Not found' });

    const item = itemResult.rows[0];
    const range = String(req.query.range || '1y').toLowerCase();
    const includeEvents = parseBooleanQuery(req.query.includeEvents);
    const eventsLimit = includeEvents ? parseLimit(req.query.eventsLimit, 100, 500) : 0;
    const days = movementRangeDays(range);
    const end = new Date();
    const start = new Date(end.getTime() - days * 86400000);
    const startIso = start.toISOString();
    const barcodeKeys = new Set([
      ...barcodeVariants(item.barcode),
      ...barcodeVariants(item.case_barcode),
      ...barcodeVariants(item.sku),
    ]);

    const salesQuery = includeEvents
      ? salesMovementQuery(item.id, barcodeKeys, startIso)
      : salesMovementSummaryQuery(item.id, barcodeKeys, startIso);
    const [stockResult, discardResult, salesResult] = await Promise.all([
      pool.query(
        includeEvents ? `SELECT id, type, quantity, variance, notes, created_at
           FROM inventory_events
          WHERE deleted_at IS NULL AND item_id = $1 AND created_at >= $2 AND site_id = $3
          ORDER BY created_at ASC` : `SELECT date(created_at) AS created_at, type, SUM(quantity) AS quantity
           FROM inventory_events
          WHERE deleted_at IS NULL AND item_id = $1 AND created_at >= $2 AND site_id = $3
          GROUP BY date(created_at), type ORDER BY MIN(created_at) ASC`,
        [item.id, startIso, req.igsSiteId]
      ),
      pool.query(
        includeEvents ? `SELECT inventory_events.id, ABS(inventory_events.quantity) AS quantity, inventory_events.reason, inventory_events.notes,
                COALESCE(inventory_events.expiry_date, inventory_lots.expiry_date) AS expiry_date,
                inventory_events.created_at
           FROM inventory_events
      LEFT JOIN inventory_lots ON inventory_lots.id = inventory_events.batch_id
          WHERE inventory_events.deleted_at IS NULL AND inventory_events.type='discard'
            AND inventory_events.item_id = $1 AND inventory_events.created_at >= $2 AND inventory_events.site_id = $3
          ORDER BY inventory_events.created_at ASC` : `SELECT date(inventory_events.created_at) AS created_at,
                SUM(ABS(inventory_events.quantity)) AS quantity, inventory_events.reason,
                COALESCE(inventory_events.expiry_date, inventory_lots.expiry_date) AS expiry_date
           FROM inventory_events
      LEFT JOIN inventory_lots ON inventory_lots.id = inventory_events.batch_id
          WHERE inventory_events.deleted_at IS NULL AND inventory_events.type='discard'
            AND inventory_events.item_id = $1 AND inventory_events.created_at >= $2 AND inventory_events.site_id = $3
          GROUP BY date(inventory_events.created_at), inventory_events.reason,
                   COALESCE(inventory_events.expiry_date, inventory_lots.expiry_date)
          ORDER BY MIN(inventory_events.created_at) ASC`,
        [item.id, startIso, req.igsSiteId]
      ),
      req.apiToken ? { rows: [] } : pool.query(salesQuery.sql, salesQuery.params),
    ]);

    const points = new Map();
    const events = [];
    let eventsTotal = 0;
    const totals = { received: 0, counted: 0, sold: 0, discarded: 0 };
    const addEvent = event => {
      if (!includeEvents) return;
      eventsTotal += 1;
      if (events.length < eventsLimit) events.push(event);
    };

    for (const row of stockResult.rows) {
      const date = dayKey(row.created_at);
      const point = movementPoint(points, date);
      const quantity = toNumber(row.quantity);
      if (row.type === 'count_adjust') {
        point.counted = toNumber(point.counted) + quantity;
        totals.counted += quantity;
        addEvent({ id: row.id, date: row.created_at, kind: 'count', quantity, notes: row.notes || '' });
      } else if (['batch_in', 'stock_in', 'invoice_in', 'invoice_return', 'transfer_in', 'receive'].includes(row.type)) {
        point.received += quantity;
        totals.received += quantity;
        addEvent({ id: row.id, date: row.created_at, kind: 'invoice', quantity, notes: row.notes || '' });
      }
    }

    for (const row of discardResult.rows) {
      const date = dayKey(row.created_at);
      const quantity = toNumber(row.quantity);
      const point = movementPoint(points, date);
      point.discarded += quantity;
      point.discardReasons = [...new Set([...(point.discardReasons || []), row.reason].filter(Boolean))];
      point.discardExpiryDates = [...new Set([...(point.discardExpiryDates || []), row.expiry_date].filter(Boolean))];
      totals.discarded += quantity;
      addEvent({ id: row.id, date: row.created_at, kind: 'discard', quantity, notes: row.reason || row.notes || '', expiryDate: row.expiry_date || null });
    }

    for (const row of salesResult.rows) {
      const directMatch = !includeEvents || row.item_id === item.id;
      const barcodeMatch = includeEvents && barcodeVariants(row.upc).some(value => barcodeKeys.has(value));
      if (!directMatch && !barcodeMatch) continue;
      const date = includeEvents ? dayKey(row.logged_at) : dayKey(row.date);
      const quantity = toNumber(row.qty_sold);
      movementPoint(points, date).sold += quantity;
      totals.sold += quantity;
      if (!includeEvents) continue;
      addEvent({ id: row.id, date: row.logged_at, kind: 'plu', quantity, notes: row.description || row.item_name || '' });
    }

    let balance = 0;
    const dataPoints = Array.from(points.values()).sort((a, b) => a.date.localeCompare(b.date)).map(point => {
      balance += point.received - point.sold - point.discarded;
      point.balance = balance;
      return point;
    });

    res.json({
      ok: true,
      data: {
        range: ['1w', '1m', '6m', '1y'].includes(range) ? range : '1y',
        start: startIso,
        end: end.toISOString(),
        item: { id: item.id, name: item.name, barcode: item.barcode, case_barcode: item.case_barcode, sku: item.sku },
        totals,
        salesScope: req.apiToken ? 'unavailable' : 'company',
        points: dataPoints,
        events: events.sort((a, b) => String(a.date).localeCompare(String(b.date))),
        eventsTotal,
        eventsLimit,
        eventsTruncated: includeEvents && eventsTotal > events.length,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/items/:id/image
router.get('/:id/image', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT image_path, image_mime, image_updated_at FROM items WHERE id = $1 AND deleted_at IS NULL',
      [req.params.id]
    );
    if (!result.rows.length || !result.rows[0].image_path) return res.status(404).json({ error: 'Image not found' });
    const filePath = imagePathFromDb(result.rows[0].image_path);
    if (!filePath || !fs.existsSync(filePath)) return res.status(404).json({ error: 'Image not found' });
    res.setHeader('Content-Type', result.rows[0].image_mime || 'image/webp');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(filePath);
  } catch (err) {
    next(err);
  }
});

// GET /api/items/:id
router.get('/:id', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT items.*, COALESCE((SELECT quantity FROM inventory_balances WHERE item_id = items.id AND site_id = $2), 0) AS on_hand,
              departments.code AS department_code, departments.name AS department_name,
              subdepartments.code AS subdepartment_code, subdepartments.name AS subdepartment_name
         FROM items
         LEFT JOIN (SELECT id, code, name FROM departments) AS departments ON departments.id = items.department_id
         LEFT JOIN (SELECT id, code, name FROM departments) AS subdepartments ON subdepartments.id = items.subdepartment_id
        WHERE items.id = $1 AND items.deleted_at IS NULL`,
      [req.params.id, req.igsSiteId]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, data: withImageUrl(result.rows[0], req) });
  } catch (err) {
    next(err);
  }
});

// POST /api/items/:id/image
router.post('/:id/image', requirePermission('items.edit'), upload.single('image'), async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'image file required' });
  let stagedPath;
  try {
    const existing = await pool.query(
      'SELECT id, image_path FROM items WHERE id = $1 AND deleted_at IS NULL',
      [req.params.id]
    );
    if (!existing.rows.length) return res.status(404).json({ error: 'Item not found' });

    let encoded;
    try {
      encoded = await sharp(req.file.buffer, { failOn: 'truncated' })
      .rotate()
      .resize({
        width: IMAGE_MAX_EDGE,
        height: IMAGE_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 72, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    } catch (_) {
      return res.status(400).json({ error: 'Image could not be read. Choose a valid image file.' });
    }
    const { data, info } = encoded;
    fs.mkdirSync(imageDir(), { recursive: true });
    const filename = `${req.params.id}-${crypto.randomUUID()}.webp`.replace(/[^a-zA-Z0-9._-]/g, '_');
    stagedPath = path.join(imageDir(), filename);
    fs.writeFileSync(stagedPath, data, { flag: 'wx' });

    const updated = await pool.query(
      `UPDATE items SET
         image_path=$2, image_mime=$3, image_width=$4, image_height=$5,
         image_size=$6, image_updated_at=NOW(), updated_at=NOW()
       WHERE id=$1
       RETURNING *`,
      [req.params.id, filename, 'image/webp', info.width, info.height, data.length]
    );
    stagedPath = null;
    const previousPath = imagePathFromDb(existing.rows[0].image_path);
    if (previousPath) fs.promises.unlink(previousPath).catch(() => {});
    res.json({ ok: true, data: withImageUrl(updated.rows[0], req) });
  } catch (err) {
    try { if (stagedPath) fs.rmSync(stagedPath, { force: true }); } catch (_) {}
    next(err);
  }
});

// POST /api/items
router.post('/', async (req, res, next) => {
  const payload = normalizeItemBody(req.body);
  if (!payload.id || !payload.name) return res.status(400).json({ error: 'id and name required' });
  try {
    const item = pool.transaction(() => {
      assertWritePermission(pool, 'items', payload, req.authUser || req.session?.user);
      return upsertItem(payload);
    });
    if (item?.category) mergeSettingArray(pool, 'categories', [item.category]);
    res.status(201).json({ ok: true, data: withImageUrl(item, req) });
  } catch (err) {
    next(err);
  }
});

// POST /api/items/bulk
router.post('/bulk', async (req, res, next) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items) return res.status(400).json({ error: 'items[] required' });
  if (items.length > 1000) return res.status(400).json({ error: 'items[] limit is 1000' });

  try {
    const payloads = items.map(item => normalizeItemBody(item));
    const invalid = payloads.findIndex(payload => !payload.id || !payload.name);
    if (invalid >= 0) return res.status(400).json({ error: `items[${invalid}] id and name required` });

    const write = () => payloads.map(payload => {
      assertWritePermission(pool, 'items', payload, req.authUser || req.session?.user);
      return upsertItem(payload);
    });
    const rows = typeof pool.transaction === 'function' ? pool.transaction(write) : write();
    const categories = rows.map(row => row?.category).filter(Boolean);
    if (categories.length) mergeSettingArray(pool, 'categories', categories);
    const data = req.query.return === 'ids' ? rows.map(row => row.id) : rows.map(row => withImageUrl(row, req));
    res.status(201).json({ ok: true, data });
  } catch (err) {
    next(err);
  }
});

// PUT /api/items/:id
router.put('/:id', requirePermission('items.edit'), async (req, res, next) => {
  try {
    const payload = normalizeItemBody({ ...req.body, id: req.params.id });
    assertWritePermission(pool, 'items', payload, req.authUser || req.session?.user);
    delete payload.id;
    if (!Object.prototype.hasOwnProperty.call(payload, 'updated_at')) payload.updated_at = null;
    const cols = ITEM_WRITE_COLS.filter(col => col !== 'id' && Object.prototype.hasOwnProperty.call(payload, col));
    if (!cols.length) return res.status(400).json({ error: 'No item fields supplied' });
    const values = [req.params.id, ...cols.map(col => payload[col])];
    const updates = cols.map((col, index) => updateExpr(col, index + 2));
    const result = await pool.query(
      `UPDATE items SET ${updates.join(', ')}
       WHERE id=$1 RETURNING *`,
      values
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Not found' });
    if (result.rows[0]?.category) mergeSettingArray(pool, 'categories', [result.rows[0].category]);
    res.json({ ok: true, data: withImageUrl(result.rows[0], req) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/items/:id  (soft delete)
router.delete('/:id', requirePermission('items.delete'), async (req, res, next) => {
  try {
    await pool.query(
      'UPDATE items SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1',
      [req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
