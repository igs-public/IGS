'use strict';
const crypto = require('crypto');
const { normalisePayload } = require('../routes/sync-helpers');
const { hasPermission } = require('../auth/permissions');
const { assertWritePermission } = require('../routes/write-permissions');
const { mergeSettingArray } = require('../routes/settings-helpers');
const { adjustBalance, unallocatedQuantity } = require('../routes/stock-balance');
const { variants: barcodeVariants } = require('../db/sqlite/inventory-functions');
const DEFAULT_SITE_ID = 'local-main-site';

const { fail, decimal, isCalendarDate } = require('../validation/input');

function stockQuantity(value) {
  return decimal(value, 'Invalid stock quantity');
}
function stockDate(value, name) {
  if (value != null && value !== '' && !isCalendarDate(value)) fail('Invalid ' + name);
}

function guardNewBatch(db, request, itemId, siteId) {
  if (Object.hasOwn(request,'expectedNoActiveBatches') && typeof request.expectedNoActiveBatches!=='boolean') fail('Invalid batch baseline');
  if (request.expectedNoActiveBatches && db.query(`SELECT id FROM inventory_lots WHERE item_id=$1 AND COALESCE(site_id,$2)=$2 AND deleted_at IS NULL
    AND COALESCE(remaining,open_qty,quantity,0)>0 LIMIT 1`,[itemId,siteId]).rows.length) fail('Stock batches changed. Refresh before saving again.',409);
  if (Object.hasOwn(request,'expectedUnallocatedQuantity') && stockQuantity(request.expectedUnallocatedQuantity)!==unallocatedQuantity(db,itemId,siteId)) fail('Stock changed. Refresh before counting again.',409);
}

function write(db, table, record, userId) {
  const payload = normalisePayload(table, record);
  if (table === 'inventory_events') payload.user_id = userId;
  payload.updated_at = new Date().toISOString();
  const cols = Object.keys(payload);
  const values = Object.values(payload).map(value => typeof value === 'object' && value !== null ? JSON.stringify(value) : value);
  const updates = cols.filter(col => col !== 'id').map(col => `"${col}"=excluded."${col}"`);
  return db.query(`INSERT INTO ${table} (${cols.map(col => `"${col}"`).join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) ON CONFLICT(id) DO UPDATE SET ${updates.join(',')} RETURNING *`, values).rows[0];
}

function setItemShelf(db, itemId, location, userId, siteId) {
  const shelfId = location?.shelfId;
  if (shelfId && !db.query('SELECT id FROM locations WHERE id=$1 AND COALESCE(site_id, $2)=$2 AND deleted_at IS NULL', [shelfId, siteId]).rows.length) fail('Shelf not found for this site', 404);
  if (!shelfId) {
    db.query(
      `UPDATE item_locations SET deleted_at=NOW(), updated_at=NOW()
       WHERE item_id=$1 AND deleted_at IS NULL
       AND location_id IN (SELECT id FROM locations WHERE COALESCE(site_id, $2)=$2 AND deleted_at IS NULL)`,
      [itemId, siteId]
    );
    return null;
  }

  db.query(
    `UPDATE item_locations SET deleted_at=NOW(), updated_at=NOW()
     WHERE item_id=$1 AND location_id<>$2 AND deleted_at IS NULL
     AND location_id IN (SELECT id FROM locations WHERE COALESCE(site_id, $3)=$3 AND deleted_at IS NULL)`,
    [itemId, shelfId, siteId]
  );
  const existing = db.query('SELECT * FROM item_locations WHERE item_id=$1 AND location_id=$2', [itemId, shelfId]).rows[0];
  return write(db, 'item_locations', {
    id: existing?.id || crypto.randomUUID(),
    item_id: itemId,
    location_id: shelfId,
    batch_id: existing?.batch_id || null,
    level_index: location.levelIndex ?? existing?.level_index ?? null,
    qty: existing?.qty ?? 0,
    deleted_at: null,
  }, userId);
}

function resolveSiteId(db, request) {
  const siteId = String(request.siteId || request.site_id || DEFAULT_SITE_ID);
  const site = db.query(
    'SELECT id FROM sites WHERE id=$1 AND active=1 AND deleted_at IS NULL',
    [siteId]
  ).rows[0];
  if (!site) fail('Active stock site not found', 404);
  return siteId;
}

function resolveInvoiceDepartment(db, departmentValue, existing) {
  const current = {
    department_id: existing?.department_id || null,
    subdepartment_id: existing?.subdepartment_id || null,
  };
  const value = String(departmentValue || '').trim();
  if (!value) return current;
  const match = db.query(
    `SELECT id
       FROM departments
      WHERE parent_id IS NULL
        AND active=1
        AND deleted_at IS NULL
        AND (LOWER(code)=LOWER($1) OR LOWER(name)=LOWER($1))
      LIMIT 1`,
    [value]
  ).rows[0];
  if (!match) return current;
  return { department_id: match.id, subdepartment_id: null };
}

function invoiceItemIndex(db, ids) {
  const items = new Map();
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  for (let offset = 0; offset < uniqueIds.length; offset += 500) {
    const chunk = uniqueIds.slice(offset, offset + 500);
    const placeholders = chunk.map((_, index) => `$${index + 1}`).join(',');
    for (const item of db.query(`SELECT * FROM items WHERE deleted_at IS NULL AND id IN (${placeholders})`, chunk).rows) {
      items.set(item.id, item);
    }
  }
  return items;
}

function saveItem(db, request, user, siteId, requirePermission) {
  const item = request.item || {};
  const existing = assertWritePermission(db, 'items', normalisePayload('items', item), user);
  if (!item.name || !item.sku) fail('Name and SKU required');
  const itemId = item.id || crypto.randomUUID();
  const saved = write(db, 'items', { ...item, id: itemId }, user.id);
  if (Object.prototype.hasOwnProperty.call(request, 'location')) {
    requirePermission('items.edit');
    setItemShelf(db, itemId, request.location, user.id, siteId);
  }
  const qty = decimal(request.openingQuantity ?? 0, 'Invalid opening quantity');
  if (!Number.isFinite(qty) || qty < 0) fail('Invalid opening quantity');
  if (!existing && qty > 0) {
    requirePermission('stock.receive');
    const batchId = crypto.randomUUID();
    write(db, 'inventory_lots', { id: batchId, item_id: itemId, site_id: siteId, quantity: qty, open_qty: qty, remaining: qty, status: 'open', received_date: new Date().toISOString().slice(0, 10), notes: 'Opening stock' }, user.id);
    write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: itemId, batch_id: batchId, site_id: siteId, type: 'batch_in', quantity: qty, notes: 'Opening stock' }, user.id);
    adjustBalance(db, itemId, siteId, qty);
  }
  if (saved.category) mergeSettingArray(db, 'categories', [saved.category]);
  return { item: saved };
}

// Import creates new catalogue records only. Never trust exported IDs or overwrite stock.
function importCatalog(db, rows, user, siteId, requirePermission) {
  if (!Array.isArray(rows) || !rows.length) fail('No inventory rows supplied');
  const departments = new Map(db.query('SELECT id,parent_id FROM departments WHERE active=1 AND deleted_at IS NULL')
    .rows.map(row => [row.id, row.parent_id]));
  const skus = new Set(), codes = new Set();
  const codeKey = value => String(value ?? '').trim().replace(/[\s-]/g, '').toLowerCase().replace(/^0+(?=\d+$)/, '');
  for (const item of db.query('SELECT sku,barcode,case_barcode FROM items WHERE deleted_at IS NULL').rows) {
    if (item.sku) skus.add(item.sku.trim().toLowerCase());
    for (const value of [item.barcode, item.case_barcode]) if (value) codes.add(codeKey(value));
  }
  for (const [index, row] of rows.entries()) {
    const label = 'CSV row ' + (index + 2);
    if (!row || typeof row.name !== 'string' || !row.name.trim() || typeof row.sku !== 'string' || !row.sku.trim()) {
      fail(label + ' requires a name and SKU');
    }
    const sku = row.sku.trim(), barcode = String(row.barcode ?? '').trim();
    if (skus.has(sku.toLowerCase())) fail(label + ' duplicates an SKU', 409);
    if (barcode && codes.has(codeKey(barcode))) fail(label + ' duplicates a barcode', 409);
    skus.add(sku.toLowerCase());
    if (barcode) codes.add(codeKey(barcode));
    if (departments.get(row.departmentId) !== null ||
        (row.subdepartmentId && departments.get(row.subdepartmentId) !== row.departmentId)) {
      fail(label + ' has an invalid department or subdepartment');
    }
    const item = { name: row.name.trim(), sku, barcode, departmentId: row.departmentId,
      subdepartmentId: row.subdepartmentId || null, supplier: String(row.supplier ?? ''), notes: String(row.notes ?? '') };
    for (const key of ['retailPrice', 'costPrice', 'lowStockThreshold']) {
      if (row[key] == null || row[key] === '') continue;
      item[key] = decimal(row[key], label + ' has an invalid ' + key);
      if (item[key] < 0) fail(label + ' has a negative ' + key);
    }
    saveItem(db, { item, openingQuantity: row.quantity }, user, siteId, requirePermission);
  }
  return { imported: rows.length };
}

function execute(db, request, user, activeSiteId) {
  const { operationId, action } = request;
  if (typeof operationId !== 'string' || !operationId || operationId.length > 100) fail('operationId required');
  const hash = crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex');
  return db.transaction(() => {
    const previous = db.query('SELECT * FROM inventory_operations WHERE id=$1', [operationId]).rows[0];
    if (previous) {
      if (previous.payload_hash !== hash || String(previous.user_id) !== String(user.id)) fail('Operation ID already used for a different request', 409);
      return JSON.parse(previous.result);
    }
    const requirePermission = permission => { if (!hasPermission(user, permission)) fail(`Missing permission: ${permission}`, 403); };
    const siteId = resolveSiteId(db, { ...request, siteId: activeSiteId || request.siteId || request.site_id });
    let result;
    if (action === 'item') {
      result = saveItem(db, request, user, siteId, requirePermission);
    } else if (action === 'catalog-import') {
      requirePermission('invoices.import');
      requirePermission('items.create');
      result = importCatalog(db, request.rows, user, siteId, requirePermission);
    } else if (action === 'receive') {
      requirePermission('stock.receive');
      const batch = { ...request.batch };
      const itemId = batch.itemId || batch.item_id;
      const qty = stockQuantity(batch.quantity);
      if (!Number.isFinite(qty) || qty <= 0) fail('Positive quantity required');
      stockDate(batch.expiry_date ?? batch.expiryDate,'expiry date');
      stockDate(batch.received_date ?? batch.receivedDate,'received date');
      if (!db.query('SELECT id FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId]).rows.length) fail('Item not found', 404);
      if (Object.prototype.hasOwnProperty.call(request, 'location')) {
        requirePermission('items.edit');
        const shelfId = request.location?.shelfId;
        if (shelfId) {
          const shelf = db.query('SELECT * FROM locations WHERE id=$1 AND COALESCE(site_id, $2)=$2 AND deleted_at IS NULL', [shelfId, siteId]).rows[0];
          if (!shelf || shelf.active === false || shelf.active === 0) fail('Shelf not found', 404);
          const levelIndex = request.location.levelIndex;
          if (!Number.isInteger(levelIndex) || levelIndex < 0 || levelIndex >= Math.max(1, Number(shelf.levels) || 1)) fail('Invalid shelf level');
          batch.location = [shelf.zone, shelf.label || shelf.name || shelf.id, Number(shelf.levels) > 1 ? `L${levelIndex + 1}` : ''].filter(Boolean).join(' > ');
        } else {
          batch.location = '';
        }
        setItemShelf(db, itemId, request.location, user.id, siteId);
      }
      const saved = write(db, 'inventory_lots', { ...batch, site_id: siteId, id: crypto.randomUUID(), quantity: qty, open_qty: qty, remaining: qty }, user.id);
      write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: itemId, batch_id: saved.id, site_id: siteId, type: 'batch_in', quantity: qty, notes: request.notes || 'Received stock' }, user.id);
      adjustBalance(db, itemId, siteId, qty);
      result = { batch: saved };
    } else if (action === 'invoice') {
      requirePermission('invoices.import');
      requirePermission('stock.receive');
      const rows = request.rows;
      const header = request.invoice || {};
      if (!Array.isArray(rows) || !rows.length || rows.length > 10000) fail('Invoice rows required (maximum 10000)');
      const invoiceNo = String(header.invoiceNo || '').trim();
      const deliveryDate = header.deliveryDate || header.invoiceDate || '';
      const supplierName = String(header.supplierName || '').trim().toLowerCase();
      const manualInvoice = header.source === 'manual';
      const manualItemIds = new Set();
      if (manualInvoice) {
        if (!invoiceNo || !header.supplierId || !/^\d{4}-\d{2}-\d{2}$/.test(String(header.invoiceDate || ''))) fail('Manual invoices require a supplier, invoice number, and invoice date');
        stockDate(header.invoiceDate, 'invoice date');
        stockDate(deliveryDate, 'delivery date');
        const supplier = db.query('SELECT id, name FROM suppliers WHERE id=$1 AND active=1 AND deleted_at IS NULL', [header.supplierId]).rows[0];
        if (!supplier || supplier.name !== header.supplierName) fail('Select an active supplier');
      }
      // Keep the original import identity when an operator later edits the
      // display supplier. source_key is also included in sync/backup exports.
      const sourceKey = invoiceNo ? 'invoice:' + crypto.createHash('sha256').update(JSON.stringify([
        invoiceNo, deliveryDate, header.supplierId ? ['id', String(header.supplierId)] : ['name', supplierName],
      ])).digest('hex') : null;
      // This executes inside the stock transaction, so another browser or a
      // newly generated operation ID cannot receive the same document twice.
      if (invoiceNo && db.query(`SELECT id FROM inventory_documents
        WHERE site_id=$1 AND deleted_at IS NULL AND (source_key=$6 OR (TRIM(invoice_no)=$2
          AND COALESCE(NULLIF(delivery_date,''),invoice_date,'')=$3
          AND ((supplier_id IS NOT NULL AND supplier_id=$4)
            OR ((supplier_id IS NULL OR $4 IS NULL) AND igs_lower(TRIM(COALESCE(supplier_name,'')))=$5))))
        LIMIT 1`, [siteId, invoiceNo, deliveryDate, header.supplierId || null,
        supplierName, sourceKey]).rows.length) {
        fail(`Invoice #${invoiceNo} was already imported for this supplier and date`, 409);
      }
      // Build the code index once on the server. Queue imports no longer need
      // a complete catalog download per file, and hints cannot override a UPC.
      const byBarcode = new Map(), bySku = new Map();
      for (const item of db.query('SELECT id,sku,barcode FROM items WHERE deleted_at IS NULL ORDER BY id').rows) {
        for (const code of barcodeVariants(item.barcode)) {
          if (!byBarcode.has(code)) byBarcode.set(code, item.id);
        }
        if (item.sku) bySku.set(item.sku.trim().toLowerCase(), item.id);
      }
      const matchedItemId = row => manualInvoice ? String(row.itemId) : barcodeVariants(row.upc).map(code => byBarcode.get(code)).find(Boolean)
        || bySku.get(String(row.sku).trim().toLowerCase());
      const itemsById = invoiceItemIndex(db, rows.map(matchedItemId));
      const invoiceId = crypto.randomUUID();
      const savedHeader = write(db, 'inventory_documents', {
        id: invoiceId,
        site_id: siteId,
        supplier_id: header.supplierId || null,
        supplier_name: header.supplierName || '',
        invoice_no: invoiceNo,
        invoice_date: header.invoiceDate || header.deliveryDate || null,
        delivery_date: header.deliveryDate || header.invoiceDate || null,
        source: header.source || null,
        source_key: sourceKey,
        imported_at: new Date().toISOString(),
        total_lines: rows.length,
        total_value: 0,
        zero_qty_count: 0,
        status: 'imported',
      }, user.id);
      let created = 0, updated = 0, zeroQty = 0, priceChanges = 0, totalCost = 0;
      const labelQueueItems = [];
      const invoiceCategories = [];
      for (const row of rows) {
        if (!row.name || !row.sku) fail('Invoice item name and SKU required');
        const qty = Number(row.qty);
        const pack = Number(manualInvoice ? row.pack : (row.pack || 1));
        const cost = Number(row.costPerCase || 0);
        // Distributor credits use a negative shipped quantity (and commonly a
        // negative case cost). They are inventory returns, not malformed receipts.
        if (![qty, pack, cost].every(Number.isFinite) || pack <= 0 || (qty >= 0 && cost < 0)) fail('Invalid invoice quantity, pack, or cost');
        for (const field of ['costPrice', 'dcSuggestedRetail', 'calcSuggestedRetail', 'grossMargin', 'retailPerCase']) {
          if (row[field] != null && !Number.isFinite(Number(row[field]))) fail(`Invalid invoice ${field}`);
        }
        const isCredit = qty < 0;
        const caseCost = Math.abs(cost);
        if (manualInvoice && (!row.itemId || manualItemIds.has(String(row.itemId)) || qty <= 0 || !Number.isSafeInteger(pack) || row.costPerCase == null || row.costPerCase === '')) fail('Select each item once and enter positive cases, whole units per case and a cost');
        if (manualInvoice) manualItemIds.add(String(row.itemId));
        const matchedId = matchedItemId(row);
        const existing = matchedId ? itemsById.get(matchedId) || null : null;
        if (manualInvoice && (!existing || existing.sku !== row.sku || existing.name !== row.name)) fail('Selected item changed or is unavailable; search for it again', 409);
        requirePermission(existing ? 'items.edit' : 'items.create');
        const itemId = existing?.id || crypto.randomUUID();
        const category = existing?.category || row._department || '';
        const department = resolveInvoiceDepartment(db, row._department, existing);
        if (category) invoiceCategories.push(category);
        const receiptPricing = (manualInvoice || isCredit) && existing ? {
          case_qty: existing.case_qty,
          cost_price: existing.cost_price,
          cost_per_case: existing.cost_per_case,
          dc_suggested_retail: existing.dc_suggested_retail,
          calc_suggested_retail: existing.calc_suggested_retail,
          gross_margin: existing.gross_margin,
          price_per_case: existing.price_per_case,
        } : {
          case_qty: pack,
          cost_price: Math.abs(Number(row.costPrice ?? caseCost / pack)),
          cost_per_case: caseCost,
          dc_suggested_retail: row.dcSuggestedRetail,
          calc_suggested_retail: row.calcSuggestedRetail,
          gross_margin: row.grossMargin,
          price_per_case: row.retailPerCase,
        };
        // A distributor can reuse or change its SKU while the UPC still identifies
        // the same item. Do not overwrite existing identity fields: doing so can
        // collide with another item and roll back the entire invoice.
        const item = { ...(existing || {}), id: itemId, name: existing?.name || row.name, sku: existing?.sku || row.sku, barcode: existing?.barcode || row.upc || '', ...receiptPricing, category, ...department, supplier: existing?.supplier || header.supplierName || '', supplier_id: existing?.supplier_id || header.supplierId || null };
        if (!manualInvoice && !isCredit && !existing?.retail_price_override) item.retail_price = row.dcSuggestedRetail ?? 0;
        itemsById.set(itemId, write(db, 'items', item, user.id));
        if (existing) updated++; else created++;
        if (!manualInvoice && !isCredit && existing && row.dcSuggestedRetail != null &&
            Math.abs(Number(existing.dc_suggested_retail ?? existing.retail_price ?? 0) - Number(row.dcSuggestedRetail)) > 0.001) {
          priceChanges++; if (!labelQueueItems.includes(itemId)) labelQueueItems.push(itemId);
        }
        for (const code of barcodeVariants(item.barcode)) if (!byBarcode.has(code)) byBarcode.set(code, itemId);
        bySku.set(String(item.sku).trim().toLowerCase(), itemId);
        const units = qty * pack;
        if (!Number.isFinite(units) || !Number.isFinite(totalCost + qty * caseCost)) fail('Invalid invoice quantity or total');
        if (qty === 0) zeroQty++;
        adjustBalance(db, itemId, siteId, units);
        write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: itemId, site_id: siteId, type: isCredit ? 'invoice_return' : 'invoice_in', quantity: units, notes: `Invoice ${header.invoiceNo || ''}`, meta: { invoiceId, invoiceNo: header.invoiceNo, source: header.source, credit: isCredit } }, user.id);
        write(db, 'inventory_document_lines', { id: crypto.randomUUID(), invoice_id: invoiceId, item_id: itemId, sku: row.sku, name: row.name, qty_ordered: qty, qty_received: qty, unit_cost: caseCost,
          meta: { pack, upc: row.upc || '', department: row._department || '', status: qty === 0 ? 'zero_qty' : existing ? 'update' : 'new' } }, user.id);
        totalCost += Math.sign(qty) * caseCost * Math.abs(qty);
      }
      mergeSettingArray(db, 'categories', invoiceCategories);
      db.query('UPDATE inventory_documents SET total_value=$2, zero_qty_count=$3, updated_at=NOW() WHERE id=$1', [invoiceId, totalCost, zeroQty]);
      result = { invoice: { ...savedHeader, total_value: totalCost, zero_qty_count: zeroQty }, created, updated, zeroQty, priceChanges, labelQueueItems, errors: 0, total: rows.length };
    } else if (action === 'discard') {
      requirePermission('stock.count');
      const qty = stockQuantity(request.quantity);
      const patch = request.batchPatch ?? {};
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => key !== 'expiry_date')) fail('Invalid batch edit fields');
      stockDate(patch.expiry_date,'expiry date');
      if (!Number.isFinite(qty) || qty <= 0 || !request.reason) fail('Valid quantity and reason required');
      if (!request.batchId) {
        const itemId = request.itemId;
        if (!itemId || !db.query('SELECT id FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId]).rows.length) fail('Item not found', 404);
        guardNewBatch(db,request,itemId,siteId);
        const saved = write(db, 'inventory_lots', {
          id: crypto.randomUUID(), item_id: itemId, site_id: siteId, quantity: qty, open_qty: qty, remaining: 0,
          status: 'depleted', received_date: new Date().toISOString().slice(0, 10),
          expiry_date: patch.expiry_date || null, notes: 'Created during inventory discard',
        }, user.id);
        write(db, 'inventory_events', {
          id: crypto.randomUUID(), item_id: itemId, batch_id: saved.id, site_id: siteId, type: 'discard', quantity: -qty, reason: request.reason,
          expiry_date: saved.expiry_date, received_date: saved.received_date, batch_note: saved.notes,
          meta: { qtyBefore: qty, qtyAfter: 0 },
          notes: request.notes || '',
        }, user.id);
        adjustBalance(db, itemId, siteId, -qty);
        result = { batch: saved };
        db.query('INSERT INTO inventory_operations (id,user_id,payload_hash,result) VALUES ($1,$2,$3,$4)', [operationId, String(user.id), hash, JSON.stringify(result)]);
        return result;
      }
      const batch = db.query('SELECT * FROM inventory_lots WHERE id=$1 AND COALESCE(site_id, $2)=$2 AND deleted_at IS NULL', [request.batchId, siteId]).rows[0];
      if (!batch) fail('Batch not found', 404);
      const remaining = Number(batch.remaining ?? batch.open_qty ?? batch.quantity);
      if (request.expectedQuantity != null && stockQuantity(request.expectedQuantity)!==remaining) fail('Batch changed. Refresh before discarding again.',409);
      if (remaining<=0) fail('Batch not found',404);
      if (qty > remaining) fail('Valid quantity and reason required');
      const saved = write(db, 'inventory_lots', { ...batch, ...patch, remaining: remaining - qty, status: remaining === qty ? 'closed' : 'open' }, user.id);
      write(db, 'inventory_events', {
        id: crypto.randomUUID(), item_id: batch.item_id, batch_id: batch.id, site_id: siteId, type: 'discard', quantity: -qty, reason: request.reason,
        expiry_date: saved.expiry_date, received_date: saved.received_date, batch_note: saved.notes,
        meta: { qtyBefore: remaining, qtyAfter: saved.remaining },
        notes: request.notes || '',
      }, user.id);
      adjustBalance(db, batch.item_id, siteId, -qty);
      result = { batch: saved };
    } else if (action === 'count') {
      requirePermission('stock.count');
      const qty = stockQuantity(request.quantity);
      if (!Number.isFinite(qty) || qty < 0) fail('Nonnegative quantity required');
      const allowedPatchFields = request.batchId ? ['notes', 'expiry_date'] : ['notes', 'expiry_date', 'received_date'];
      const patch = request.batchPatch ?? {};
      if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).some(key => !allowedPatchFields.includes(key))) fail('Invalid batch edit fields');
      if (Object.hasOwn(patch, 'notes') && patch.notes != null && typeof patch.notes !== 'string') fail('Invalid batch note');
      for (const field of ['expiry_date', 'received_date']) {
        stockDate(patch[field],field.replace('_',' '));
      }
      if (!request.batchId) {
        const itemId = request.itemId;
        if (!itemId || !db.query('SELECT id FROM items WHERE id=$1 AND deleted_at IS NULL', [itemId]).rows.length) fail('Item not found', 404);
        guardNewBatch(db,request,itemId,siteId);
        const expectedQuantity = unallocatedQuantity(db, itemId, siteId);
        const saved = write(db, 'inventory_lots', {
          id: crypto.randomUUID(),
          item_id: itemId,
          site_id: siteId,
          quantity: qty,
          open_qty: qty,
          remaining: qty,
          status: qty > 0 ? 'open' : 'depleted',
          received_date: patch.received_date || new Date().toISOString().slice(0, 10),
          expiry_date: patch.expiry_date || null,
          notes: patch.notes || 'Created during inventory count',
        }, user.id);
        const variance = qty - expectedQuantity;
        adjustBalance(db, itemId, siteId, variance);
        write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: itemId, batch_id: saved.id, site_id: siteId, type: 'count_adjust', quantity: qty, variance, notes: request.notes || patch.notes || 'Stock count',meta:{qtyBefore:expectedQuantity,qtyAfter:qty} }, user.id);
        result = { batch: saved };
        db.query('INSERT INTO inventory_operations (id,user_id,payload_hash,result) VALUES ($1,$2,$3,$4)', [operationId, String(user.id), hash, JSON.stringify(result)]);
        return result;
      }
      const batch = db.query('SELECT * FROM inventory_lots WHERE id=$1 AND COALESCE(site_id, $2)=$2 AND deleted_at IS NULL', [request.batchId, siteId]).rows[0];
      if (!batch) fail('Batch not found', 404);
      const previousQty = Number(batch.remaining ?? batch.open_qty ?? batch.quantity);
      if (request.expectedQuantity != null && Number(request.expectedQuantity) !== previousQty) fail('Batch changed. Refresh before counting again.', 409);
      if(previousQty<=0)fail('Batch not found',404);
      const saved = write(db, 'inventory_lots', { ...batch, ...patch, quantity: qty, open_qty: qty, remaining: qty, status: qty > 0 ? 'open' : 'depleted' }, user.id);
      const variance = qty - previousQty;
      adjustBalance(db, batch.item_id, siteId, variance);
      write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: batch.item_id, batch_id: batch.id, site_id: siteId, type: 'count_adjust', quantity: qty, variance, notes: request.notes || patch.notes || 'Stock count',meta:{qtyBefore:previousQty,qtyAfter:qty} }, user.id);
      result = { batch: saved };
    } else if (action === 'transfer') {
      requirePermission('stock.receive');
      requirePermission('stock.count');
      const qty = Number(request.quantity);
      const targetSiteId = String(request.targetSiteId || request.target_site_id || '');
      if (!request.batchId || !targetSiteId || targetSiteId === siteId || !Number.isFinite(qty) || qty <= 0) fail('Source batch, different target site, and positive quantity required');
      if (!db.query('SELECT id FROM sites WHERE id=$1 AND active=1 AND deleted_at IS NULL', [targetSiteId]).rows.length) fail('Target site not found', 404);
      const source = db.query('SELECT * FROM inventory_lots WHERE id=$1 AND COALESCE(site_id, $2)=$2 AND deleted_at IS NULL AND COALESCE(remaining, open_qty, quantity, 0) > 0', [request.batchId, siteId]).rows[0];
      if (!source) fail('Source batch not found', 404);
      const available = Number(source.remaining ?? source.open_qty ?? source.quantity);
      if (qty > available) fail('Transfer quantity exceeds available stock');
      const transferId = crypto.randomUUID();
      const sourceBatch = write(db, 'inventory_lots', { ...source, site_id: siteId, remaining: available - qty, status: available === qty ? 'closed' : 'open' }, user.id);
      const targetBatch = write(db, 'inventory_lots', {
        ...source,
        id: crypto.randomUUID(),
        site_id: targetSiteId,
        quantity: qty,
        open_qty: qty,
        remaining: qty,
        status: 'open',
        location: '',
        meta: { ...(source.meta || {}), transferId, sourceBatchId: source.id, transferredFromSiteId: siteId },
      }, user.id);
      write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: source.item_id, batch_id: source.id, site_id: siteId, type: 'transfer_out', quantity: -qty, notes: request.notes || 'Stock transfer', meta: { transferId, targetSiteId, targetBatchId: targetBatch.id } }, user.id);
      write(db, 'inventory_events', { id: crypto.randomUUID(), item_id: source.item_id, batch_id: targetBatch.id, site_id: targetSiteId, type: 'transfer_in', quantity: qty, notes: request.notes || 'Stock transfer', meta: { transferId, sourceSiteId: siteId, sourceBatchId: source.id } }, user.id);
      // Transfers conserve company stock while moving the balance projection
      // at both sites.  The old path only changed lots and event rows.
      adjustBalance(db, source.item_id, siteId, -qty);
      adjustBalance(db, source.item_id, targetSiteId, qty);
      result = { sourceBatch, targetBatch, transferId };
    } else fail('Unknown inventory action');
    db.query('INSERT INTO inventory_operations (id,user_id,payload_hash,result) VALUES ($1,$2,$3,$4)', [operationId, String(user.id), hash, JSON.stringify(result)]);
    return result;
  });
}

module.exports = { execute };
