/**
 * pos-db.js — server/SQLite POS adapter.
 * Keeps the legacy window.PosDB API on top of server routes.
 */
(() => {
  'use strict';

function posNewId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const posApiJson = (path, options) => window.IGSRequest.apiJson(path, options, { unwrap: false });

function parsePosJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function toSnapshotClient(row = {}) {
  return {
    ...row,
    importedAt: row.importedAt ?? row.imported_at,
    reportDate: row.reportDate ?? row.report_date,
    rowCount: row.rowCount ?? row.row_count,
    prevSnapshotId: row.prevSnapshotId ?? row.prev_snapshot_id,
    rows: parsePosJson(row.rows, row.rows || []),
    updated_at: row.updated_at || row.updatedAt,
    deletedAt: row.deletedAt ?? row.deleted_at,
  };
}

function toSalesClient(row = {}) {
  return {
    ...row,
    snapshotId: row.snapshotId ?? row.snapshot_id,
    itemId: row.itemId ?? row.item_id,
    itemName: row.itemName ?? row.item_name,
    qtySold: row.qtySold ?? row.qty_sold,
    cumulativeQty: row.cumulativeQty ?? row.cumulative_qty,
    isScale: row.isScale ?? row.is_scale,
    sellPrice: row.sellPrice ?? row.sell_price,
    needsReview: row.needsReview ?? row.needs_review,
    loggedAt: row.loggedAt ?? row.logged_at,
    updated_at: row.updated_at || row.updatedAt,
    deletedAt: row.deletedAt ?? row.deleted_at,
  };
}

async function getAllSalesLog() {
  const payload = await posApiJson('/api/pos/sales');
  return (payload.sales || []).map(toSalesClient).filter(row => !row.deleted_at && !row.deletedAt);
}

async function getReconciliationReport(options = {}) {
  const params = new URLSearchParams();
  if (options.dateFrom) params.set('dateFrom', options.dateFrom);
  if (options.dateTo) params.set('dateTo', options.dateTo);
  const suffix = params.toString() ? `?${params}` : '';
  const payload = await posApiJson(`/api/pos/reconciliation/report${suffix}`);
  const data = payload.data || {};
  return {
    rows: data.rows || [],
    unmatched: data.unmatched || [],
    scaleItems: data.scaleItems || [],
    snapshots: (data.snapshots || []).map(toSnapshotClient),
    hasSalesData: !!data.hasSalesData,
    periodStartStr: data.periodStartStr || null,
    periodEndStr: data.periodEndStr || null,
    periodDays: data.periodDays || null,
  };
}

async function getPosImportContext() {
  return (await posApiJson('/api/pos/import/latest')).data;
}
async function previewPosImport(rows, reportDate) {
  return (await posApiJson('/api/pos/import/preview', {method:'POST',body:JSON.stringify({rows,reportDate})})).data;
}
const pendingImports=new Map();
async function importPosMovement(payload) {
  const key=JSON.stringify(payload);
  if(!pendingImports.has(key))pendingImports.set(key,posNewId());
  const result=await posApiJson('/api/pos/import',{method:'POST',body:JSON.stringify({...payload,operationId:pendingImports.get(key)})});
  pendingImports.delete(key);
  window.ItemCache?.invalidate?.();
  return result.data;
}
async function deletePosBaseline(id) {
  await posApiJson(`/api/pos/import/${encodeURIComponent(id)}`,{method:'DELETE'});
}

window.PosDB = {
  getPosImportContext,previewPosImport,importPosMovement,deletePosBaseline,
  getAllSalesLog,
  getReconciliationReport,
};
})();
