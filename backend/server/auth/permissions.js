'use strict';

const ROLE_PERMISSIONS = {
  admin: ['*'],
  manager: [
    'page.dashboard',
    'page.inventory',
    'page.scan',
    'page.reports',
    'page.activity',
    'page.print',
    'page.map',
    'page.invoices',
    'page.reconciliation',
    'page.orders',
    'page.settings',
    'inventory.read',
    'inventory.write',
    'items.create',
    'items.edit',
    'stock.receive',
    'stock.count',
    'invoices.import',
    'orders.manage',
    'pos.manage',
    'reports.view',
    'print.manage',
    'phone.use',
  ],
  worker: [
    'page.inventory',
    'page.scan',
    'page.print',
    'inventory.read',
    'stock.receive',
    'stock.count',
    'print.manage',
    'phone.use',
  ],
  viewer: [
    'page.inventory',
    'page.reports',
    'inventory.read',
    'reports.view',
  ],
};

function parsePermissions(value) {
  if (Array.isArray(value)) return value.map(String);
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function permissionsForUser(user) {
  if (user && Object.prototype.hasOwnProperty.call(user, 'permissions') && user.permissions != null) {
    return parsePermissions(user.permissions);
  }
  const role = user?.role || 'worker';
  return [...(ROLE_PERMISSIONS[role] || [])];
}

function hasPermission(user, permission) {
  const permissions = permissionsForUser(user);
  return permissions.includes('*') || permissions.includes(permission);
}

function publicUser(user) {
  const permissions = permissionsForUser(user);
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || user.displayName || user.username,
    role: user.role || 'worker',
    permissions,
    active: user.active !== 0 && user.active !== false,
  };
}

module.exports = {
  ROLE_PERMISSIONS,
  hasPermission,
  parsePermissions,
  permissionsForUser,
  publicUser,
};
