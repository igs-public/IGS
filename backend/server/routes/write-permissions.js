'use strict';
const { hasPermission } = require('../auth/permissions');
const { isAuthDisabled } = require('../auth/runtime');

// Call inside the write transaction: authorization follows stored state, not a client operation label.
function assertWritePermission(db, table, payload, user) {
  if (!['items', 'inventory_lots'].includes(table)) return;
  const existing = db.query(`SELECT deleted_at FROM ${table} WHERE id=$1`, [payload.id]).rows[0];
  if (isAuthDisabled()) return existing;
  const required = table === 'items' ? (existing ? 'items.edit' : 'items.create')
    : (existing ? 'stock.count' : 'stock.receive');
  const requirePermission = permission => {
    if (!hasPermission(user, permission)) throw Object.assign(new Error(`Missing permission: ${permission}`), { status: 403 });
  };
  requirePermission(required);
  if (table === 'items' && Object.hasOwn(payload, 'deleted_at') &&
      (payload.deleted_at || null) !== (existing?.deleted_at || null)) requirePermission('items.delete');
  return existing;
}

module.exports = { assertWritePermission };
