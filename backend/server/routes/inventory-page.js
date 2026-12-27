'use strict';

const quantity = 'COALESCE((SELECT quantity FROM inventory_balances WHERE item_id=items.id AND site_id=$1),0)';
const expiryFor = active => `(SELECT MIN(NULLIF(expiry_date,'')) FROM inventory_lots
  WHERE item_id=items.id AND site_id=$1 AND deleted_at IS NULL
  ${active ? 'AND COALESCE(remaining,open_qty,quantity,0)>0' : ''})`;
const departmentLabel = `COALESCE(NULLIF(COALESCE(NULLIF(d.code,'') || ' - ','') || COALESCE(NULLIF(d.name,''),NULLIF(items.category,'')),''),'Unassigned') ||
  CASE WHEN COALESCE(s.name,'') <> '' THEN ' / ' || COALESCE(NULLIF(s.code,'') || ' - ','') || s.name ELSE '' END`;
const departments = `LEFT JOIN departments d ON d.id=items.department_id
  LEFT JOIN departments s ON s.id=items.subdepartment_id`;
const latestPlacement = `FROM item_locations il JOIN locations l ON l.id=il.location_id
  WHERE il.item_id=items.id AND il.deleted_at IS NULL AND l.deleted_at IS NULL
    AND COALESCE(l.site_id,$1)=$1
  ORDER BY il.updated_at DESC, il.id DESC LIMIT 1`;
const SORTS = {
  name: 'igs_text_sort_key(items.name)', sku: 'igs_text_sort_key(items.sku)',
  _totalQty: quantity, _nearestExpiry: null,
  _departmentLabel: `igs_text_sort_key(${departmentLabel})`,
};
const KEYS = new Set(['itemId','page','perPage','q','departmentId','subdepartmentId','zone','supplier','supplierId','lowStock','sort','dir','includeMeta','activeExpiry']);
function bad(message) { throw Object.assign(new Error(message), { status: 400 }); }
function options(query) {
  for (const [key,value] of Object.entries(query)) {
    if (!KEYS.has(key) || typeof value !== 'string' || value.length > 500) bad('Invalid Inventory parameter: ' + key);
  }
  const page = Number(query.page ?? 1), perPage = Number(query.perPage ?? 10);
  if (!Number.isSafeInteger(page) || page < 1 || ![10,25,50,100].includes(perPage)) bad('Invalid Inventory page');
  const sort = query.sort ?? 'name', dir = query.dir ?? 'asc';
  if (!Object.hasOwn(SORTS,sort) || !['asc','desc'].includes(dir)) bad('Invalid Inventory sort');
  if (query.lowStock != null && !['0','1'].includes(query.lowStock)) bad('Invalid lowStock');
  if (query.activeExpiry != null && query.activeExpiry !== '1') bad('Invalid expiry filter');
  if (query.includeMeta != null && query.includeMeta !== '1') bad('Invalid Inventory metadata request');
  return { ...query, page, perPage, sort, dir };
}

function inventoryPage(pool, siteId, query) {
  const o = options(query);
  const expiry = expiryFor(o.activeExpiry === '1');
  const sortKey = o.sort === '_nearestExpiry' ? `COALESCE(${expiry},'')` : SORTS[o.sort];
  const params = [siteId];
  const bind = value => { params.push(value); return '$' + params.length; };
  const where = ['items.deleted_at IS NULL'];
  if (o.itemId) where.push('items.id=' + bind(o.itemId));
  if (o.departmentId) where.push('items.department_id=' + bind(o.departmentId));
  if (o.subdepartmentId) where.push('items.subdepartment_id=' + bind(o.subdepartmentId));
  if (o.zone) where.push(`(SELECT l.zone ${latestPlacement})=${bind(o.zone)}`);
  if (o.supplier) {
    const byName = 'items.supplier=' + bind(o.supplier);
    where.push(o.supplierId ? `(${byName} OR items.supplier_id=${bind(o.supplierId)})` : byName);
  }
  if (o.lowStock === '1') where.push(`${quantity} <= COALESCE(items.low_stock_threshold,0)`);
  if (o.q) {
    const q = bind(o.q.toLowerCase());
    const barcode = bind(o.q);
    where.push(`(INSTR(igs_lower(items.name),${q})>0 OR INSTR(igs_lower(items.sku),${q})>0
      OR INSTR(igs_lower(items.barcode),${q})>0 OR INSTR(igs_lower(${departmentLabel}),${q})>0
      OR igs_barcode_matches(items.barcode,${barcode}) OR igs_barcode_matches(items.sku,${barcode}))`);
  }

  // Select only the IDs and ordering key before loading the page's wide rows.
  // Both queries use exactly the same filters and read snapshot.
  const filter = 'WHERE ' + where.join(' AND ');
  const count = `SELECT COUNT(*) AS total FROM items ${o.q ? departments : ''} ${filter}`;
  const sortJoins = o.q || o.sort === '_departmentLabel' ? departments : '';
  return pool.transaction(() => {
    // Most searches open on page one. Count matching IDs in the same scan
    // to avoid running the Unicode and barcode matchers twice per item.
    const countInPage = Boolean(o.q) && o.page === 1;
    let total = countInPage ? 0 : pool.query(count, params).rows[0].total;
    const page = Math.min(o.page, Math.max(1, Math.ceil(total / o.perPage)));
    const selected = `SELECT items.id, ${sortKey} AS sort_key
      ${countInPage ? ', COUNT(*) OVER () AS matches' : ''}
      FROM items ${sortJoins} ${filter}
      ORDER BY sort_key ${o.dir}, items.updated_at DESC, items.id DESC
      LIMIT ${bind(o.perPage)} OFFSET ${bind((page - 1) * o.perPage)}`;
    const items = pool.query(`SELECT items.*, ${countInPage ? 'page.matches AS _matchCount,' : ''} ${quantity} AS _totalQty, ${expiry} AS _nearestExpiry,
      ${departmentLabel} AS _departmentLabel,
      d.code AS department_code, d.name AS department_name,
      s.code AS subdepartment_code, s.name AS subdepartment_name,
      loc.id AS location_id, loc.zone AS location_zone,
      COALESCE(NULLIF(loc.label,''),NULLIF(loc.name,''),loc.id) AS location_shelf,
      link.level_index AS location_level_index
      FROM (${selected}) page JOIN items ON items.id=page.id
      ${departments}
      LEFT JOIN item_locations link ON link.id=(SELECT il.id ${latestPlacement})
      LEFT JOIN locations loc ON loc.id=link.location_id
      ORDER BY page.sort_key ${o.dir}, items.updated_at DESC, items.id DESC`, params).rows;
    if (countInPage) {
      total = items[0]?._matchCount ?? 0;
      for (const item of items) delete item._matchCount;
    }
    const result = { items, total, page, perPage: o.perPage };
    if (o.includeMeta === '1') {
      result.lowStockCount = pool.query(`SELECT COUNT(*) AS n FROM items
        WHERE deleted_at IS NULL AND ${quantity} <= COALESCE(low_stock_threshold,0)`, [siteId]).rows[0].n;
      result.supplierNames = pool.query("SELECT DISTINCT supplier FROM items WHERE deleted_at IS NULL AND COALESCE(supplier,'')<>'' ORDER BY supplier").rows.map(row => row.supplier);
    }
    return result;
  }, { deferred: true });
}
module.exports = { inventoryPage };
