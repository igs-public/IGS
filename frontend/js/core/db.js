/**
 * db.js — server/SQLite data adapter
 * Browser-local databases are no longer an application data source.
 */
(() => {
  'use strict';

function newId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  if (window.crypto?.getRandomValues) {
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0'));
    return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const apiJson = window.IGSRequest.apiJson;

const activeOnly = rows => (rows || []).filter(row => !row.deleted_at && !row.deletedAt);
const parseJsonField = (value, fallback) => {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
};
const mapKeys = (row = {}, map = {}) => {
  const out = { ...row };
  for (const [from, to] of Object.entries(map)) {
    if (Object.prototype.hasOwnProperty.call(row, from)) out[to] = row[from];
  }
  return out;
};
const pendingOperations = new Map();
const currentSiteId = () => window.IGSSite?.getActiveId?.() || 'local-main-site';
async function inventoryOperation(payload) {
  const scopedPayload = { ...payload, siteId: payload.siteId || currentSiteId() };
  const key = JSON.stringify(scopedPayload);
  if (!pendingOperations.has(key)) pendingOperations.set(key, newId());
  const saved = await apiJson('/api/inventory-operations', { method: 'POST', body: JSON.stringify({ ...scopedPayload, operationId: pendingOperations.get(key) }) }, { retryTransport: true });
  pendingOperations.delete(key);
  window.ItemCache?.invalidate?.();
  return saved;
}
async function saveItemWithStock(item, openingQuantity = 0, location) {
  const payload = { action: 'item', item, openingQuantity };
  if (location !== undefined) payload.location = location;
  const saved = await inventoryOperation(payload);
  return saved.item.id;
}
async function receiveStock(batch, location) {
  const payload = { action: 'receive', batch: toBatchServer(batch), notes: batch.batchNote ?? batch.notes };
  if (location !== undefined) payload.location = location;
  return inventoryOperation(payload);
}
async function countStock(batchId, quantity, expectedQuantity, batchPatch) {
  return inventoryOperation({ action: 'count', batchId, quantity, expectedQuantity, ...(batchPatch ? { batchPatch } : {}) });
}
async function countNewBatch(itemId, quantity, batchPatch, baseline = {}) {
  return inventoryOperation({ action: 'count', itemId, quantity, batchPatch,
    ...(baseline.expectedUnallocatedQuantity != null ? {expectedUnallocatedQuantity:baseline.expectedUnallocatedQuantity} : {}),
    ...(baseline.expectedNoActiveBatches != null ? {expectedNoActiveBatches:baseline.expectedNoActiveBatches} : {}) });
}
async function discardStock(batchId, quantity, reason, batchPatch, options = {}) {
  return inventoryOperation({ action: 'discard', batchId, quantity, reason, ...(batchPatch ? { batchPatch } : {}),
    ...(options.expectedQuantity != null ? {expectedQuantity:options.expectedQuantity}:{}), ...(options.notes ? {notes:options.notes}:{}) });
}
async function discardNewBatch(itemId, quantity, reason, batchPatch, options = {}) {
  return inventoryOperation({ action: 'discard', itemId, quantity, reason, batchPatch, expectedNoActiveBatches:true,...(options.notes?{notes:options.notes}:{}) });
}
async function importCatalog(rows) { return inventoryOperation({ action: 'catalog-import', rows }); }
async function importInvoice(rows, invoice) { return inventoryOperation({ action: 'invoice', rows, invoice }); }
async function transferStock(batchId, quantity, targetSiteId, notes = '') {
  return inventoryOperation({ action: 'transfer', batchId, quantity, targetSiteId, notes });
}

function toItemClient(row = {}) {
  const item = mapKeys(row, {
    case_barcode: 'caseBarcode', case_qty: 'caseQty', retail_price: 'retailPrice',
    price_per_case: 'pricePerCase', cost_price: 'costPrice', cost_per_case: 'costPerCase',
    dc_suggested_retail: 'dcSuggestedRetail', gross_margin: 'grossMargin',
    calc_suggested_retail: 'calcSuggestedRetail', retail_price_override: 'retailPriceOverride',
    supplier_id: 'supplierId', department_id: 'departmentId', subdepartment_id: 'subdepartmentId',
    department_code: 'departmentCode', department_name: 'departmentName',
    subdepartment_code: 'subdepartmentCode', subdepartment_name: 'subdepartmentName',
    supplier_id: 'supplierId', par_level: 'parLevel', reorder_point: 'reorderPoint',
    low_stock_threshold: 'lowStockThreshold', pos_stub: 'posStub', image_path: 'imagePath',
    image_mime: 'imageMime', image_width: 'imageWidth', image_height: 'imageHeight',
    image_size: 'imageSize', image_updated_at: 'imageUpdatedAt', image_url: 'imageUrl',
    created_at: 'createdAt', updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  item.tags = parseJsonField(item.tags, []);
  item.meta = parseJsonField(item.meta, {});
  item.price = item.retailPrice ?? item.price ?? '';
  item.pos_stub = item.pos_stub ?? item.posStub ?? 0;
  item.updated_at = item.updated_at || item.updatedAt;
  return item;
}
function toItemServer(item = {}) {
  return {
    ...item,
    case_barcode: item.caseBarcode ?? item.case_barcode,
    case_qty: item.caseQty ?? item.case_qty,
    retail_price: item.retailPrice ?? item.price ?? item.retail_price,
    price_per_case: item.pricePerCase ?? item.price_per_case,
    cost_price: item.costPrice ?? item.cost_price,
    cost_per_case: item.costPerCase ?? item.cost_per_case,
    dc_suggested_retail: item.dcSuggestedRetail ?? item.dc_suggested_retail,
    gross_margin: item.grossMargin ?? item.gross_margin,
    calc_suggested_retail: item.calcSuggestedRetail ?? item.calc_suggested_retail,
    retail_price_override: item.retailPriceOverride ?? item.retail_price_override,
    supplier_id: item.supplierId ?? item.supplier_id,
    department_id: item.departmentId ?? item.department_id,
    subdepartment_id: item.subdepartmentId ?? item.subdepartment_id,
    par_level: item.parLevel ?? item.par_level,
    reorder_point: item.reorderPoint ?? item.reorder_point,
    low_stock_threshold: item.lowStockThreshold ?? item.low_stock_threshold,
    pos_stub: item.posStub ?? item.pos_stub,
    updated_at: item.updatedAt ?? item.updated_at,
  };
}
function toDepartmentClient(row = {}) {
  return mapKeys(row, {
    parent_id: 'parentId', created_at: 'createdAt', updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
}
function toBatchClient(row = {}) {
  const batch = mapKeys(row, {
    item_id: 'itemId', site_id: 'siteId', expiry_date: 'expiryDate', received_date: 'receivedDate',
    open_qty: 'openQty', unit_cost: 'unitCost', cost_price: 'costPrice',
    cost_per_case: 'costPerCase', supplier_id: 'supplierId',
    created_at: 'createdAt', updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  batch.meta = parseJsonField(batch.meta, {});
  batch.batchNote = batch.batchNote ?? batch.notes ?? '';
  batch.updated_at = batch.updated_at || batch.updatedAt;
  return batch;
}
function toBatchServer(batch = {}) {
  return {
    ...batch,
    item_id: batch.itemId ?? batch.item_id,
    site_id: batch.siteId ?? batch.site_id,
    expiry_date: batch.expiryDate ?? batch.expiry_date,
    received_date: batch.receivedDate ?? batch.received_date,
    open_qty: batch.openQty ?? batch.open_qty,
    unit_cost: batch.unitCost ?? batch.unit_cost,
    cost_price: batch.costPrice ?? batch.cost_price,
    cost_per_case: batch.costPerCase ?? batch.cost_per_case,
    supplier_id: batch.supplierId ?? batch.supplier_id,
    notes: batch.batchNote ?? batch.notes,
    updated_at: batch.updatedAt ?? batch.updated_at,
  };
}
const toSupplierClient = (row = {}) => {
  const out = mapKeys(row, { contact: 'contactName', created_at: 'createdAt', updated_at: 'updatedAt', deleted_at: 'deletedAt' });
  out.updated_at = out.updated_at || out.updatedAt;
  return out;
};
const toSupplierServer = (supplier = {}) => ({ ...supplier, contact: supplier.contactName ?? supplier.contact, updated_at: supplier.updatedAt ?? supplier.updated_at });
const toLocationClient = (row = {}) => {
  const loc = mapKeys(row, { site_id: 'siteId', created_at: 'createdAt', updated_at: 'updatedAt', deleted_at: 'deletedAt' });
  loc.label = loc.label || loc.name || '';
  loc.name = loc.name || loc.label || '';
  loc.updated_at = loc.updated_at || loc.updatedAt;
  return loc;
};
const toLocationServer = (loc = {}) => ({ ...loc, site_id: loc.siteId ?? loc.site_id, name: loc.name || loc.label || 'Shelf', label: loc.label || loc.name || 'Shelf', updated_at: loc.updatedAt ?? loc.updated_at });
function toItemLocationClient(row = {}) {
  const link = mapKeys(row, {
    item_id: 'itemId', location_id: 'locationId', batch_id: 'batchId',
    level_index: 'levelIndex', updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  link.updated_at = link.updated_at || link.updatedAt;
  return link;
}
const toItemLocationServer = (link = {}) => ({
  ...link,
  item_id: link.itemId ?? link.item_id,
  location_id: link.locationId ?? link.location_id,
  batch_id: link.batchId ?? link.batch_id,
  level_index: link.levelIndex ?? link.level_index,
  updated_at: link.updatedAt ?? link.updated_at,
});
function toInvoiceHeaderClient(row = {}) {
  const header = mapKeys(row, {
    site_id: 'siteId',
    supplier_id: 'supplierId', supplier_name: 'supplierName',
    invoice_no: 'invoiceNo', invoice_date: 'invoiceDate',
    delivery_date: 'deliveryDate', imported_at: 'importedAt',
    total_lines: 'totalLines', total_value: 'totalValue',
    zero_qty_count: 'zeroQtyCount',
    updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  header.deliveryDate = header.deliveryDate || header.invoiceDate || '';
  header.rowCount = header.rowCount ?? header.totalLines;
  header.totalCost = header.totalCost ?? header.totalValue;
  header.updated_at = header.updated_at || header.updatedAt;
  return header;
}
const toInvoiceHeaderServer = (header = {}) => ({
  ...header,
  site_id: header.siteId ?? header.site_id ?? currentSiteId(),
  supplier_id: Object.hasOwn(header, 'supplierId') ? header.supplierId : header.supplier_id,
  supplier_name: header.supplierName ?? header.supplier_name,
  invoice_no: header.invoiceNo ?? header.invoice_no,
  invoice_date: header.invoiceDate ?? header.deliveryDate ?? header.invoice_date,
  delivery_date: header.deliveryDate ?? header.invoiceDate ?? header.delivery_date,
  imported_at: header.importedAt ?? header.imported_at,
  total_lines: header.totalLines ?? header.rowCount ?? header.total_lines,
  total_value: header.totalValue ?? header.totalCost ?? header.total_value,
  zero_qty_count: header.zeroQtyCount ?? header.zero_qty_count,
  updated_at: header.updatedAt ?? header.updated_at,
});
function toInvoiceLineClient(row = {}) {
  const line = mapKeys(row, {
    invoice_id: 'invoiceId', item_id: 'itemId', qty_ordered: 'qtyOrdered',
    qty_received: 'qtyReceived', unit_cost: 'unitCost',
    updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  line.updated_at = line.updated_at || line.updatedAt;
  return line;
}
const toInvoiceLineServer = (line = {}) => ({
  ...line,
  invoice_id: line.invoiceId ?? line.invoice_id,
  item_id: line.itemId ?? line.item_id,
  qty_ordered: line.qtyOrdered ?? line.qty_ordered,
  qty_received: line.qtyReceived ?? line.qty_received,
  unit_cost: line.unitCost ?? line.unit_cost,
  updated_at: line.updatedAt ?? line.updated_at,
});
function toOrderClient(row = {}) {
  const order = mapKeys(row, {
    supplier_id: 'supplierId', supplier_name: 'supplierName', order_date: 'orderDate',
    item_id: 'itemId', ordered_at: 'orderedAt', unit_cost: 'unitCost',
    updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  order.lines = parseJsonField(order.lines, []);
  order.updated_at = order.updated_at || order.updatedAt;
  return order;
}
const toOrderServer = (order = {}) => ({
  ...order,
  supplier_id: order.supplierId ?? order.supplier_id,
  supplier_name: order.supplierName ?? order.supplier_name,
  order_date: order.orderDate ?? order.order_date,
  item_id: order.itemId ?? order.item_id,
  ordered_at: order.orderedAt ?? order.ordered_at,
  unit_cost: order.unitCost ?? order.unit_cost,
  updated_at: order.updatedAt ?? order.updated_at,
});
function toPrintJobClient(row = {}) {
  const job = mapKeys(row, {
    site_id: 'siteId', item_id: 'itemId', label_data: 'labelData', requested_by: 'requestedBy',
    enqueued_at: 'enqueuedAt', claimed_by: 'claimedBy', claimed_at: 'claimedAt',
    printed_at: 'printedAt', failed_at: 'failedAt', error_msg: 'errorMsg',
    updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  job.labelData = parseJsonField(job.labelData, {});
  const labelData = (job.labelData && typeof job.labelData === 'object') ? job.labelData : {};
  ['itemName', 'sku', 'barcode', 'caseBarcode', 'price', 'caseQty', 'zone', 'shelf', 'qrData', 'queuedBy']
    .forEach(key => {
      if ((job[key] == null || job[key] === '') && labelData[key] != null) job[key] = labelData[key];
    });
  job.itemName = job.itemName || labelData.name || "";
  job.queuedAt = job.queuedAt || job.enqueuedAt;
  job.updated_at = job.updated_at || job.updatedAt;
  return job;
}
const toPrintJobServer = (job = {}) => {
  const labelKeys = ['itemName', 'sku', 'barcode', 'caseBarcode', 'price', 'caseQty', 'zone', 'shelf', 'qrData', 'queuedBy'];
  const labelData = job.labelData ?? job.label_data ?? labelKeys.reduce((acc, key) => {
    if (job[key] != null) acc[key] = job[key];
    return acc;
  }, {});
  return {
    ...job,
    item_id: job.itemId ?? job.item_id,
    label_data: labelData,
    requested_by: job.requestedBy ?? job.requested_by,
    enqueued_at: job.enqueuedAt ?? job.enqueued_at,
    error_msg: job.errorMsg ?? job.error_msg,
    updated_at: job.updatedAt ?? job.updated_at,
  };
};
function toReconciliationClient(row = {}) {
  const rec = mapKeys(row, {
    generated_at: 'generatedAt', date_from: 'dateFrom', date_to: 'dateTo',
    period_days: 'periodDays', updated_at: 'updatedAt', deleted_at: 'deletedAt',
  });
  rec.rows = parseJsonField(rec.rows, []);
  rec.updated_at = rec.updated_at || rec.updatedAt;
  return rec;
}
const toReconciliationServer = (record = {}) => ({
  ...record,
  date_from: record.dateFrom ?? record.date_from,
  date_to: record.dateTo ?? record.date_to,
  period_days: record.periodDays ?? record.period_days,
  updated_at: record.updatedAt ?? record.updated_at,
});

async function getSettingsPage(){return apiJson('/api/settings/page');}
async function saveSettingsBatch(changes,expectedVersions){
 const payload={changes,expectedVersions},key='settings:batch:'+JSON.stringify(payload);
 if(!pendingOperations.has(key))pendingOperations.set(key,newId());
 const result=await apiJson('/api/settings/batch',{method:'POST',body:JSON.stringify({...payload,operationId:pendingOperations.get(key)})});
 pendingOperations.delete(key);return result;
}
async function getSettingsOrganization(){return apiJson('/api/settings/organization');}
async function getSettingsSuppliers(query={}){const result=await apiJson('/api/settings/suppliers?'+new URLSearchParams(query));return{...result,rows:result.rows.map(toSupplierClient)};}
async function getSettingsDepartments(){return(await apiJson('/api/settings/departments')).map(toDepartmentClient);}
async function getSetting(key) {
  const settings = await apiJson('/api/settings');
  return Object.prototype.hasOwnProperty.call(settings || {}, key) ? settings[key] : null;
}
async function saveSetting(key, value) {
  const saved = await apiJson(`/api/settings/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ value }) });
  return saved.value ?? value;
}
async function saveLocalSetting() {}

async function addItem(item) {
  const now = new Date().toISOString();
  const saved = toItemClient(await apiJson('/api/items', { method: 'POST', body: JSON.stringify(toItemServer({ ...item, id: item.id || newId(), createdAt: item.createdAt || now, updatedAt: now, updated_at: now })) }));
  window.ItemCache?.invalidate?.();
  return saved.id;
}
async function addItemBulk(items) {
  const now = new Date().toISOString();
  const payload = (items || []).map(item => toItemServer({
    ...item,
    id: item.id || newId(),
    createdAt: item.createdAt || now,
    updatedAt: now,
    updated_at: now,
  }));
  if (!payload.length) return [];
  const ids = await apiJson('/api/items/bulk?return=ids', { method: 'POST', body: JSON.stringify({ items: payload }) });
  window.ItemCache?.invalidate?.();
  return ids;
}
async function getInventoryPage(filters = {}, { signal } = {}) {
  const params = new URLSearchParams({ activeExpiry: '1' });
  for (const [key,value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && value !== '') params.set(key,String(value));
  }
  const result = await apiJson(`/api/items/inventory-page?${params}`, { signal });
  return { ...result, items: result.items.map(row => {
    const item = toItemClient(row);
    if (row.location_id != null) item.location = {
      zone: row.location_zone || '', shelf: row.location_shelf || String(row.location_id),
      shelfId: String(row.location_id), levelIndex: row.location_level_index ?? null,
    };
    return item;
  }) };
}
async function getDashboardSummary({ expiryWarningDays = 7 } = {}) {
  const days = Number(expiryWarningDays);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('expiryWarningDays must be between 1 and 365');
  return apiJson(`/api/dashboard/summary?expiryWarningDays=${days}`);
}
async function getAllItems(options = {}) {
  const view = options.full ? '' : '?view=list';
  return activeOnly((await apiJson(`/api/items${view}`)).map(toItemClient));
}
async function lookupItems(query, { exact = false } = {}) {
  let value=String(query || '').trim();
  if(value.startsWith('IGS:ITEM-')) {
    value=value.slice('IGS:ITEM-'.length);
    if(/^\d+$/.test(value) && Number.isSafeInteger(Number(value)))value=String(Number(value));
    exact=true;
  }
  const params = new URLSearchParams({ q: value });
  if (exact) params.set('exact', '1');
  return activeOnly((await apiJson(`/api/items/lookup?${params}`)).map(row => {
    const item = toItemClient(row);
    if (row.location_id) {
      item.location = {
        zone: row.location_zone || '',
        shelf: row.location_shelf || String(row.location_id),
        shelfId: String(row.location_id),
        levelIndex: row.location_level_index ?? null,
      };
    }
    return item;
  }));
}
async function getItemById(id) { return toItemClient(await apiJson(`/api/items/${encodeURIComponent(id)}`)); }
async function getItemMovements(id, range = '1y') { return apiJson(`/api/items/${encodeURIComponent(id)}/movements?range=${encodeURIComponent(range)}`); }
async function updateItem(item) {
  const now = new Date().toISOString();
  const saved = toItemClient(await apiJson(`/api/items/${encodeURIComponent(item.id)}`, { method: 'PUT', body: JSON.stringify(toItemServer({ ...item, updatedAt: now, updated_at: now })) }));
  window.ItemCache?.invalidate?.();
  return saved;
}
async function uploadItemImage(itemId, file) {
  const body = new FormData();
  body.append('image', file);
  const saved = toItemClient(await apiJson(`/api/items/${encodeURIComponent(itemId)}/image`, { method: 'POST', body }));
  window.ItemCache?.invalidate?.();
  return saved;
}
async function deleteItem(id) { await apiJson(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' }); window.ItemCache?.invalidate?.(); }

async function addBatch(batch) {
  const now = new Date().toISOString();
  const saved = toBatchClient(await apiJson('/api/inventory-lots', { method: 'POST', body: JSON.stringify(toBatchServer({ ...batch, siteId: batch.siteId || currentSiteId(), id: batch.id || newId(), updatedAt: now, updated_at: now })) }));
  return saved.id;
}
async function getBatchesByItem(itemId) { return activeOnly((await apiJson(`/api/inventory-lots?item_id=${encodeURIComponent(itemId)}&site_id=${encodeURIComponent(currentSiteId())}&active_only=1`)).map(toBatchClient)); }
async function getBatchHistoryByItem(itemId) {
  const rows = activeOnly((await apiJson(`/api/inventory-lots?item_id=${encodeURIComponent(itemId)}&site_id=${encodeURIComponent(currentSiteId())}`)).map(toBatchClient));
  return rows.filter(batch => Number(batch.remaining ?? batch.openQty ?? batch.quantity ?? 0) <= 0);
}
async function getAllBatches(siteId = currentSiteId()) {
  const query = siteId ? `?site_id=${encodeURIComponent(siteId)}` : '';
  return activeOnly((await apiJson(`/api/inventory-lots${query}`)).map(toBatchClient));
}
async function updateBatch(batch) {
  const now = new Date().toISOString();
  const saved = toBatchClient(await apiJson(`/api/inventory-lots/${encodeURIComponent(batch.id)}`, { method: 'PUT', body: JSON.stringify(toBatchServer({ ...batch, updatedAt: now, updated_at: now })) }));
  return saved;
}
async function deleteBatch(id) { await apiJson(`/api/inventory-lots/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

async function addPrintQueueItem(job) {
  const payload = toPrintJobServer({...job, site_id:job.siteId||currentSiteId(), status:'pending'});
  // Keep the same ID when an enqueue response is lost, including phone callers.
  delete payload.queuedAt; delete payload.enqueuedAt; delete payload.enqueued_at;
  delete payload.updatedAt; delete payload.updated_at;
  const key='print:enqueue:'+JSON.stringify(payload);
  if(!pendingOperations.has(key))pendingOperations.set(key,job.id||newId());
  payload.id=pendingOperations.get(key);
  const saved=toPrintJobClient(await apiJson('/api/print',{method:'POST',body:JSON.stringify(payload)}));
  pendingOperations.delete(key);return saved.id;
}
async function getPrintPage(query={}) {
  const data=await apiJson('/api/print/page?'+new URLSearchParams(query));
  return {...data,jobs:data.jobs.map(toPrintJobClient)};
}
async function getPrintExport(status='all') { return (await apiJson('/api/print/export?'+new URLSearchParams({status}))).map(toPrintJobClient); }
async function getPrintConfig() { return apiJson('/api/print/config'); }
async function printQueueAction(payload) {
  const scoped={...payload,siteId:currentSiteId()},key='print:action:'+JSON.stringify(scoped);
  if(!pendingOperations.has(key))pendingOperations.set(key,newId());
  const data=await apiJson('/api/print/actions',{method:'POST',body:JSON.stringify({...scoped,operationId:pendingOperations.get(key)})});
  pendingOperations.delete(key);
  return {...data,...(data.jobs?{jobs:data.jobs.map(toPrintJobClient)}:{})};
}

async function getPrintQueue(statusFilter = null) { const q = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ''; return activeOnly((await apiJson(`/api/print${q}`)).map(toPrintJobClient)); }
async function updatePrintQueueItem(job) { const saved = toPrintJobClient(await apiJson(`/api/print/${encodeURIComponent(job.id)}`, { method: 'PUT', body: JSON.stringify(toPrintJobServer(job)) })); return saved; }
async function deletePrintQueueItem(id) { await apiJson(`/api/print/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

function formatBarcode(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  const d = s.replace(/\D/g, '');
  if (d.length === 12) return `${d[0]}-${d.slice(1,6)}-${d.slice(6,11)}-${d[11]}`;
  if (d.length === 13) return `${d.slice(0,3)}-${d.slice(3,8)}-${d.slice(8,12)}-${d[12]}`;
  if (d.length === 8) return `${d.slice(0,4)}-${d.slice(4)}`;
  if (d.length === 14) return `${d.slice(0,2)}-${d.slice(2,7)}-${d.slice(7,12)}-${d.slice(12)}`;
  return s;
}
function validateBarcode(raw) {
  if (!raw) return { valid: false, reason: 'Barcode is empty' };
  const s = String(raw).trim();
  if (!s) return { valid: false, reason: 'Barcode is empty' };
  return { valid: true, format: 'OTHER', cleaned: s.replace(/\D/g, '') || s };
}

async function getCompany() { return apiJson('/api/company'); }
async function updateCompany(company) { return apiJson('/api/company', { method: 'PUT', body: JSON.stringify({ name: company.name }) }); }
async function getAllSites() { return activeOnly(await apiJson('/api/sites')); }
async function getSiteContext() { return apiJson('/api/site-context'); }
async function setSiteContext(siteId) { return apiJson('/api/site-context', { method: 'PUT', body: JSON.stringify({ siteId }) }); }
async function addSite(site) { return apiJson('/api/sites', { method: 'POST', body: JSON.stringify(site) }); }
async function updateSite(site) { return apiJson(`/api/sites/${encodeURIComponent(site.id)}`, { method: 'PUT', body: JSON.stringify(site) }); }
async function deleteSite(id) { await apiJson(`/api/sites/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
async function getAllLocations(siteId = currentSiteId()) {
  const query = siteId ? `?site_id=${encodeURIComponent(siteId)}` : '';
  return activeOnly((await apiJson(`/api/locations${query}`)).map(toLocationClient));
}
async function getLocationById(id) { return toLocationClient(await apiJson(`/api/locations/${encodeURIComponent(id)}`)); }
async function addLocation(loc) { const saved = toLocationClient(await apiJson('/api/locations', { method: 'POST', body: JSON.stringify(toLocationServer({ ...loc, siteId: loc.siteId || currentSiteId(), id: loc.id || newId(), updated_at: new Date().toISOString() })) })); return saved.id; }
async function updateLocation(loc) { return toLocationClient(await apiJson(`/api/locations/${encodeURIComponent(loc.id)}`, { method: 'PUT', body: JSON.stringify(toLocationServer(loc)) })); }
async function deleteLocation(id) { await apiJson(`/api/locations/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

async function getAllItemLocations(siteId = currentSiteId()) {
  const query = siteId ? `?site_id=${encodeURIComponent(siteId)}` : '';
  return activeOnly((await apiJson(`/api/item-locations${query}`)).map(toItemLocationClient));
}
async function setItemLocation(entry) {
  const id = entry.id || newId();
  const path = entry.id ? `/api/item-locations/${encodeURIComponent(id)}` : '/api/item-locations';
  const saved = toItemLocationClient(await apiJson(path, { method: entry.id ? 'PUT' : 'POST', body: JSON.stringify(toItemLocationServer({ ...entry, id, updated_at: new Date().toISOString() })) }));
  return saved.id;
}
async function removeItemLocation(id) { await apiJson(`/api/item-locations/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
async function getMapSummary() { const data=await apiJson('/api/map/summary');return {...data,locations:data.locations.map(toLocationClient)}; }
async function searchMap(query) { return apiJson('/api/map/search?'+new URLSearchParams({q:query})); }
async function getMapShelfItems(id,query={}) { return apiJson(`/api/map/shelves/${encodeURIComponent(id)}/items?`+new URLSearchParams(query)); }
async function mutateMap(body) {
  const payload={...body,siteId:currentSiteId()},key='map:'+JSON.stringify(payload);
  if(!pendingOperations.has(key))pendingOperations.set(key,newId());
  const saved=await apiJson('/api/map/mutations',{method:'POST',body:JSON.stringify({...payload,operationId:pendingOperations.get(key)})});
  pendingOperations.delete(key);return saved;
}

async function getAllSuppliers() { return activeOnly((await apiJson('/api/suppliers')).map(toSupplierClient)); }
async function getSupplierById(id) { return toSupplierClient(await apiJson(`/api/suppliers/${encodeURIComponent(id)}`)); }
async function addSupplier(supplier) { const saved = toSupplierClient(await apiJson('/api/suppliers', { method: 'POST', body: JSON.stringify(toSupplierServer({ ...supplier, id: supplier.id || newId(), updated_at: new Date().toISOString() })) })); return saved.id; }
async function updateSupplier(supplier) { return toSupplierClient(await apiJson(`/api/suppliers/${encodeURIComponent(supplier.id)}`, { method: 'PUT', body: JSON.stringify(toSupplierServer(supplier)) })); }
async function deleteSupplier(id) { await apiJson(`/api/suppliers/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

async function getAllDepartments(includeInactive = false) {
  const query = includeInactive ? '?include_inactive=true' : '';
  return activeOnly((await apiJson(`/api/departments${query}`)).map(toDepartmentClient));
}
async function addDepartment(department) {
  return toDepartmentClient(await apiJson('/api/departments', {
    method: 'POST', body: JSON.stringify({ ...department, parent_id: department.parentId ?? department.parent_id ?? null }),
  }));
}
async function updateDepartment(department) {
  return toDepartmentClient(await apiJson(`/api/departments/${encodeURIComponent(department.id)}`, {
    method: 'PUT', body: JSON.stringify({ ...department, parent_id: department.parentId ?? department.parent_id ?? null }),
  }));
}
async function deleteDepartment(id, { unassignItems = false } = {}) {
  const query = unassignItems ? '?unassign_items=true' : '';
  return apiJson(`/api/departments/${encodeURIComponent(id)}${query}`, { method: 'DELETE' });
}

async function saveInvoice(invoice) {
  const { rows: invoiceRows = [], ...header } = invoice;
  const id = await saveInvoiceHeader({
    ...header,
    id: invoice.id || newId(),
    supplierId: invoice.supplierId || null,
    invoiceDate: invoice.invoiceDate || invoice.deliveryDate || null,
    importedAt: invoice.importedAt || new Date().toISOString(),
    totalLines: Number(invoice.rowCount || invoice.rows?.length || 0),
    totalValue: Number(invoice.totalCost || invoice.totalValue || 0),
    status: invoice.status || 'imported',
  });
  const lines = invoiceRows.map(row => ({
    id: row.id || newId(), invoiceId: id, itemId: row.itemId || null,
    sku: row.sku || '', name: row.name || row.description || '',
    qtyOrdered: Number(row.qty ?? row.quantity ?? row.qtyOrdered ?? 0) || 0,
    qtyReceived: Number(row.qtyReceived ?? row.qty ?? row.quantity ?? 0) || 0,
    unitCost: Number(row.costPerCase ?? row.unitCost ?? row.costPrice ?? 0) || 0,
    meta: row.meta || { pack: row.pack, upc: row.upc, department: row._department, status: row._status },
    updated_at: new Date().toISOString(),
  }));
  if (lines.length) await saveInvoiceLines(lines);
  return id;
}
async function getAllInvoices() { return getAllInvoiceHeaders(); }
async function getInvoiceById(id) { return getInvoiceHeaderById(id); }
async function updateInvoice(invoice) {
  return toInvoiceHeaderClient(await apiJson(`/api/invoices/${encodeURIComponent(invoice.id)}`, {
    method: 'PUT', body: JSON.stringify(toInvoiceHeaderServer(invoice)),
  }));
}
async function deleteInvoice(id) { return deleteInvoiceHeader(id); }
async function saveInvoiceHeader(header) { const saved = toInvoiceHeaderClient(await apiJson('/api/invoices', { method: 'POST', body: JSON.stringify(toInvoiceHeaderServer({ ...header, id: header.id || newId(), updated_at: new Date().toISOString() })) })); return saved.id; }
async function getAllInvoiceHeaders() { return activeOnly((await apiJson(`/api/invoices?site_id=${encodeURIComponent(currentSiteId())}`)).map(toInvoiceHeaderClient)); }
async function getInvoiceHeaderById(id) { return toInvoiceHeaderClient(await apiJson(`/api/invoices/${encodeURIComponent(id)}`)); }
async function deleteInvoiceHeader(id) { await apiJson(`/api/invoices/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
async function saveInvoiceLines(lines) {
  const records = (lines || []).map(line => ({ ...line, id: line.id || newId(), updated_at: new Date().toISOString() }));
  const invoiceId = records.find(line => line.invoiceId || line.invoice_id)?.invoiceId || records.find(line => line.invoiceId || line.invoice_id)?.invoice_id;
  if (invoiceId && records.length) await apiJson(`/api/invoices/${encodeURIComponent(invoiceId)}/lines`, { method: 'POST', body: JSON.stringify({ lines: records.map(toInvoiceLineServer) }) });
}
async function getInvoiceLines(invoiceId) { const payload = await apiJson(`/api/invoices/${encodeURIComponent(invoiceId)}/lines`); return activeOnly((payload.lines || []).map(toInvoiceLineClient)); }
async function deleteInvoiceLines(invoiceId) { const lines = await getInvoiceLines(invoiceId); await saveInvoiceLines(lines.map(line => ({ ...line, deleted_at: new Date().toISOString() }))); }

async function saveOrder(order) { const saved = toOrderClient(await apiJson('/api/orders', { method: 'POST', body: JSON.stringify(toOrderServer({ ...order, id: order.id || newId(), updated_at: new Date().toISOString() })) })); return saved.id; }
async function updateOrder(order) { return toOrderClient(await apiJson(`/api/orders/${encodeURIComponent(order.id)}`, { method: 'PUT', body: JSON.stringify(toOrderServer(order)) })); }
async function getAllOrders() { return activeOnly((await apiJson('/api/orders')).map(toOrderClient)); }
async function getOrderById(id) { return toOrderClient(await apiJson(`/api/orders/${encodeURIComponent(id)}`)); }
async function deleteOrder(id) { await apiJson(`/api/orders/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
async function getOrdersBySupplier(supplierId) { return (await getAllOrders()).filter(order => String(order.supplierId || order.supplier_id || '') === String(supplierId)); }
async function getOrderSheet(filters) { return apiJson('/api/orders/sheet?'+new URLSearchParams(filters)); }
async function previewOrderSheet(payload) { return apiJson('/api/orders/sheet/print',{method:'POST',body:JSON.stringify({...payload,siteId:currentSiteId()})}); }
async function saveOrderSheet(payload) {
  const scoped={...payload,siteId:currentSiteId()},key='order-sheet:'+JSON.stringify(scoped);
  if(!pendingOperations.has(key))pendingOperations.set(key,newId());
  const saved=await apiJson('/api/orders/sheet',{method:'POST',body:JSON.stringify({...scoped,operationId:pendingOperations.get(key)})});
  pendingOperations.delete(key);return saved;
}

async function saveReconciliation(record) { const payload = await apiJson('/api/pos/reconciliations', { method: 'POST', body: JSON.stringify(toReconciliationServer({ ...record, id: record.id || newId(), updated_at: new Date().toISOString() })) }); return payload.id; }
async function getAllReconciliations() { const payload = await apiJson('/api/pos/reconciliations'); return activeOnly((payload.reconciliations || []).map(toReconciliationClient)); }
async function getReconciliationById(id) { const payload = await apiJson(`/api/pos/reconciliations/${encodeURIComponent(id)}`); return toReconciliationClient(payload.reconciliation || payload); }
async function deleteReconciliation(id) { await apiJson(`/api/pos/reconciliations/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

window.DB = {
  importCatalog,
  saveItemWithStock, receiveStock, countStock, countNewBatch, discardStock, discardNewBatch, importInvoice, transferStock,
  getInventoryPage, getDashboardSummary,
  newId,
  getSetting, saveSetting, saveLocalSetting, getSettingsPage, saveSettingsBatch, getSettingsOrganization, getSettingsSuppliers, getSettingsDepartments,
  getCompany, updateCompany, getAllSites, getSiteContext, setSiteContext, addSite, updateSite, deleteSite,
  addItem, addItemBulk, getAllItems, lookupItems, getItemById, getItemMovements, updateItem, deleteItem, uploadItemImage,
  addBatch, getBatchesByItem, getBatchHistoryByItem, getAllBatches, updateBatch, deleteBatch,
  addPrintQueueItem, getPrintPage, getPrintExport, getPrintConfig, printQueueAction, getPrintQueue, updatePrintQueueItem, deletePrintQueueItem,
  formatBarcode, validateBarcode,
  getAllLocations, getLocationById, addLocation, updateLocation, deleteLocation,
  getAllItemLocations, setItemLocation, removeItemLocation, getMapSummary, searchMap, getMapShelfItems, mutateMap,
  getAllSuppliers, getSupplierById, addSupplier, updateSupplier, deleteSupplier,
  getAllDepartments, addDepartment, updateDepartment, deleteDepartment,
  saveInvoice, getAllInvoices, getInvoiceById, updateInvoice, deleteInvoice,
  saveInvoiceHeader, getAllInvoiceHeaders, getInvoiceHeaderById, deleteInvoiceHeader,
  saveInvoiceLines, getInvoiceLines, deleteInvoiceLines,
  saveOrder, updateOrder, getAllOrders, getOrderById, deleteOrder, getOrdersBySupplier, getOrderSheet, saveOrderSheet, previewOrderSheet,
  saveReconciliation, getAllReconciliations, getReconciliationById, deleteReconciliation,
};

Object.assign(window, {
  getInventoryPage, getDashboardSummary,
  newId,
  getSetting, saveSetting, saveLocalSetting, getSettingsPage, saveSettingsBatch, getSettingsOrganization, getSettingsSuppliers, getSettingsDepartments,
  getCompany, updateCompany, getAllSites, getSiteContext, setSiteContext, addSite, updateSite, deleteSite,
  addItem, addItemBulk, getAllItems, lookupItems, getItemById, getItemMovements, updateItem, deleteItem, uploadItemImage,
  transferStock,
  addBatch, getBatchesByItem, getBatchHistoryByItem, getAllBatches, updateBatch, deleteBatch,
  addPrintQueueItem, getPrintPage, getPrintExport, getPrintConfig, printQueueAction, getPrintQueue, updatePrintQueueItem, deletePrintQueueItem,
  formatBarcode, validateBarcode,
  getAllLocations, getLocationById, addLocation, updateLocation, deleteLocation,
  getAllItemLocations, setItemLocation, removeItemLocation, getMapSummary, searchMap, getMapShelfItems, mutateMap,
  getAllSuppliers, getSupplierById, addSupplier, updateSupplier, deleteSupplier,
  getAllDepartments, addDepartment, updateDepartment, deleteDepartment,
  saveInvoice, getAllInvoices, getInvoiceById, updateInvoice, deleteInvoice,
  saveInvoiceHeader, getAllInvoiceHeaders, getInvoiceHeaderById, deleteInvoiceHeader,
  saveInvoiceLines, getInvoiceLines, deleteInvoiceLines,
  saveOrder, updateOrder, getAllOrders, getOrderById, deleteOrder, getOrdersBySupplier, getOrderSheet, saveOrderSheet, previewOrderSheet,
  saveReconciliation, getAllReconciliations, getReconciliationById, deleteReconciliation,
});

window.IGSDB = window.DB;
})();
