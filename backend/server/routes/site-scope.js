'use strict';

const DIRECT_SITE_TABLES = new Set(['inventory_lots', 'locations', 'inventory_events', 'inventory_documents', 'reconciliations', 'order_history', 'print_queue']);
const COMPANY_REPORT_TABLES = new Set(['order_history', 'pos_imports', 'pos_sales', 'reconciliations']);
const fail = (message, status = 403) => { throw Object.assign(new Error(message), { status }); };

function sitePredicate(table, parameter) {
  if (DIRECT_SITE_TABLES.has(table)) return `site_id = $${parameter}`;
  if (table === 'inventory_document_lines') return `invoice_id IN (SELECT id FROM inventory_documents WHERE site_id = $${parameter})`;
  if (table === 'item_locations') return `location_id IN (SELECT id FROM locations WHERE site_id = $${parameter})`;
  return '';
}

function assertExistingSite(db, table, id, siteId) {
  const predicate = sitePredicate(table, 2);
  if (!predicate) return;
  const exists = db.query(`SELECT id FROM ${table} WHERE id=$1`, [id]).rows.length;
  if (exists && !db.query(`SELECT id FROM ${table} WHERE id=$1 AND ${predicate}`, [id, siteId]).rows.length) {
    fail('Record not found in active site', 404);
  }
}

function scopeWrite(db, table, payload, siteId) {
  assertExistingSite(db, table, payload.id, siteId);
  if (DIRECT_SITE_TABLES.has(table)) {
    if (payload.site_id && payload.site_id !== siteId) fail('Request site does not match the active site');
    payload.site_id = siteId;
  }
  const parents = table === 'inventory_document_lines' ? [['inventory_documents', 'invoice_id']]
    : table === 'item_locations' ? [['locations', 'location_id'], ['inventory_lots', 'batch_id']]
    : table === 'inventory_events' ? [['inventory_lots', 'batch_id']] : [];
  const existing = parents.length && payload.id
    ? db.query(`SELECT * FROM ${table} WHERE id=$1`, [payload.id]).rows[0] : null;
  const effective = { ...existing, ...payload };
  for (const [parent, key] of parents) {
    if (!effective[key]) continue;
    const row = db.query(`SELECT * FROM ${parent} WHERE id=$1 AND site_id=$2`, [effective[key], siteId]).rows[0];
    if (!row) fail('Parent record not found in active site', 404);
    if (parent === 'inventory_lots' && effective.item_id && effective.item_id !== row.item_id) fail('Batch does not belong to this item', 400);
    if (parent === 'inventory_documents' && existing && existing[key] !== effective[key]) fail('Line belongs to a different invoice', 409);
  }
  return payload;
}

module.exports = { COMPANY_REPORT_TABLES, sitePredicate, assertExistingSite, scopeWrite };
