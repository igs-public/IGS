/**
 * logs-db.js — server/SQLite log adapter.
 * Keeps the legacy window.LogsDB API on top of server routes.
 */
(() => {
  'use strict';

const now = () => new Date().toISOString();
const activeOnly = rows => (rows || []).filter(row => !row.deleted_at && !row.deletedAt);
const activeSiteId = () => window.IGSSite?.getActiveId?.() || 'local-main-site';

function newId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const apiJson = window.IGSRequest.apiJson;

function parseJsonField(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function toClientLog(row = {}) {
  const out = {
    ...row,
    itemId: row.itemId ?? row.item_id,
    batchId: row.batchId ?? row.batch_id,
    expiryDate: row.expiryDate ?? row.expiry_date,
    receivedDate: row.receivedDate ?? row.received_date,
    batchNote: row.batchNote ?? row.batch_note,
    qty: row.qty ?? row.quantity,
    loggedAt: row.loggedAt ?? row.created_at,
    discardedAt: row.discardedAt ?? row.created_at,
    userId: row.userId ?? row.user_id,
    userUsername: row.userUsername ?? row.user_username,
    userDisplayName: row.userDisplayName ?? row.user_display_name,
    userRole: row.userRole ?? row.user_role,
    itemName: row.itemName ?? row.item_name,
    sku: row.sku ?? row.item_sku,
    supplier: row.supplier ?? row.item_supplier,
    departmentCode: row.departmentCode ?? row.department_code,
    departmentName: row.departmentName ?? row.department_name,
    subdepartmentCode: row.subdepartmentCode ?? row.subdepartment_code,
    subdepartmentName: row.subdepartmentName ?? row.subdepartment_name,
    updated_at: row.updated_at || row.updatedAt,
    deletedAt: row.deletedAt ?? row.deleted_at,
  };
  out.meta = parseJsonField(out.meta, {});
  return out;
}

function toServerLog(record = {}) {
  return {
    ...record,
    item_id: record.itemId ?? record.item_id,
    batch_id: record.batchId ?? record.batch_id,
    site_id: record.siteId ?? record.site_id ?? activeSiteId(),
    expiry_date: record.expiryDate ?? record.expiry_date,
    received_date: record.receivedDate ?? record.received_date,
    batch_note: record.batchNote ?? record.batch_note,
    quantity: record.quantity ?? record.qty,
    created_at: record.createdAt ?? record.loggedAt ?? record.discardedAt ?? record.created_at,
    user_id: record.userId ?? record.user_id,
    updated_at: record.updatedAt ?? record.updated_at,
    deleted_at: record.deletedAt ?? record.deleted_at,
  };
}

function filterSince(records, tsField, days) {
  const since = new Date();
  since.setDate(since.getDate() - days);
  return records.filter(row => row[tsField] && new Date(row[tsField]) >= since);
}

async function addStockLog(entry) {
  const stamp = now();
  const row = toClientLog(await apiJson('/api/stock', {
    method: 'POST',
    body: JSON.stringify(toServerLog({ ...entry, id: entry.id || newId(), loggedAt: stamp, updated_at: stamp })),
  }));
  return row.id;
}
async function getAllStockLog() { return activeOnly((await apiJson(`/api/stock?site_id=${encodeURIComponent(activeSiteId())}`)).map(toClientLog)); }
async function getAllStockLogArchive() { return []; }
async function getStockLogByItem(itemId) { return activeOnly((await apiJson(`/api/stock?item_id=${encodeURIComponent(itemId)}&site_id=${encodeURIComponent(activeSiteId())}`)).map(toClientLog)); }
async function deleteStockLog(id) { await apiJson(`/api/stock/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

async function addDiscard(discard) {
  const stamp = now();
  const row = toClientLog(await apiJson('/api/discards', {
    method: 'POST',
    body: JSON.stringify(toServerLog({ ...discard, id: discard.id || newId(), discardedAt: discard.discardedAt || stamp, updated_at: stamp })),
  }));
  return row.id;
}
async function getAllDiscards() { return activeOnly((await apiJson(`/api/discards?site_id=${encodeURIComponent(activeSiteId())}`)).map(toClientLog)); }
async function getDiscardsByReason(reason) { return (await getAllDiscards()).filter(row => String(row.reason || '') === String(reason || '')); }
async function deleteDiscard(id) { await apiJson(`/api/discards/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

async function addConsumption(entry) {
  const stamp = now();
  const row = toClientLog(await apiJson('/api/consumption', {
    method: 'POST',
    body: JSON.stringify(toServerLog({ ...entry, id: entry.id || newId(), loggedAt: entry.loggedAt || stamp, updated_at: stamp })),
  }));
  return row.id;
}
async function getAllConsumption() { return activeOnly((await apiJson(`/api/consumption?site_id=${encodeURIComponent(activeSiteId())}`)).map(toClientLog)); }
async function getConsumptionByItem(itemId) { return activeOnly((await apiJson(`/api/consumption?item_id=${encodeURIComponent(itemId)}&site_id=${encodeURIComponent(activeSiteId())}`)).map(toClientLog)); }
async function getRecentConsumption(days = 7) { return filterSince(await getAllConsumption(), 'loggedAt', days); }
async function deleteConsumption(id) { await apiJson(`/api/consumption/${encodeURIComponent(id)}`, { method: 'DELETE' }); }

function aggregateConsumptionByItem(records) {
  const map = {};
  for (const row of records || []) {
    if (!map[row.itemId]) map[row.itemId] = { itemId: row.itemId, itemName: row.itemName || '—', totalQty: 0 };
    map[row.itemId].totalQty += Number(row.qty || 0);
  }
  return Object.values(map).sort((a, b) => b.totalQty - a.totalQty);
}

async function addSyncLog() { return null; }
async function getAllSyncLog() { return []; }
async function getRecentSyncLog() { return []; }
async function archiveOldEntries() { return 0; }
async function getLogsStoreCounts() {
  const [stockLog, discards, consumption] = await Promise.all([getAllStockLog(), getAllDiscards(), getAllConsumption()]);
  return { stockLog: stockLog.length, discards: discards.length, consumption: consumption.length, syncLog: 0 };
}
async function clearAll() { throw new Error('Clearing SQLite data is not available from this browser tool.'); }
async function exportLogsAsCSV(storeName) {
  const loaders = { stockLog: getAllStockLog, discards: getAllDiscards, consumption: getAllConsumption, syncLog: getAllSyncLog };
  const rows = await (loaders[storeName] || getAllSyncLog)();
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  return [keys.join(','), ...rows.map(row => keys.map(key => JSON.stringify(row[key] ?? '')).join(','))].join('\n');
}

window.LogsDB = {
  addStockLog, getAllStockLog, getAllStockLogArchive, getStockLogByItem, deleteStockLog,
  addDiscard, getAllDiscards, getDiscardsByReason, deleteDiscard,
  addConsumption, getAllConsumption, getConsumptionByItem, getRecentConsumption, deleteConsumption,
  aggregateConsumptionByItem,
  addSyncLog, getAllSyncLog, getRecentSyncLog,
  archiveOldEntries, exportLogsAsCSV, getLogsStoreCounts, clearAll,
};
})();
