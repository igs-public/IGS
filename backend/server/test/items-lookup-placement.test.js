'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { securityServer } = require('./helpers/security-server');
const { normaliseSql } = require('../db/sqlite/pool');

async function fixture(t) {
  const f = await securityServer(t);
  const identity = await f.setup();
  const { db } = f;
  assert.equal(db.query('SELECT * FROM pragma_user_version').rows[0].user_version, 2);
  db.query("INSERT INTO sites (id,company_id,name) VALUES ('other-site','local-company','Other')");
  for (const [id, name, sku, barcode, caseBarcode] of [
    ['placed', 'Scanner fixture placed', 'SKU-1', '001234567890', '10012345678907'],
    ['fallback', 'Scanner fixture fallback', 'FALLBACK', null, null],
    ['empty-label', 'Scanner fixture empty label', 'EMPTY', null, null],
    ['unplaced', 'Scanner fixture unplaced', 'NONE', null, null],
    ['invalid-only', 'Scanner fixture invalid only', 'INVALID', null, null],
  ]) db.query('INSERT INTO items (id,name,sku,barcode,case_barcode) VALUES ($1,$2,$3,$4,$5)', [id,name,sku,barcode,caseBarcode]);
  for (const [id, site, label, zone, deleted] of [
    ['older', 'local-main-site', 'Old', 'Old zone', null],
    ['tie-a', 'local-main-site', 'Tie loser', 'A', null],
    ['tie-z', 'local-main-site', 'Winning label', 'Z', null],
    ['deleted-location', 'local-main-site', 'Deleted', 'D', '2026-01-01'],
    ['deleted-link', 'local-main-site', 'Deleted link', 'L', null],
    ['foreign', 'other-site', 'Foreign', 'F', null],
    ['legacy', null, null, 'Legacy zone', null],
    ['blank', 'local-main-site', '', null, null],
  ]) db.query('INSERT INTO locations (id,name,site_id,label,zone,deleted_at) VALUES ($1,$2,$3,$4,$5,$6)', [id, `${id} name`,site,label,zone,deleted]);
  function placement(id, item, location, date, level, deleted = null) {
    db.query('INSERT INTO item_locations (id,item_id,location_id,updated_at,level_index,deleted_at) VALUES ($1,$2,$3,$4,$5,$6)', [id,item,location,date,level,deleted]);
  }
  placement('zz-old', 'placed', 'older', '2025-01-01', 9);
  placement('a-tie', 'placed', 'tie-a', '2026-01-01', 1);
  placement('z-tie', 'placed', 'tie-z', '2026-01-01', 0);
  for (const item of ['placed', 'invalid-only']) {
    placement(`${item}-deleted-location`, item, 'deleted-location', '2027-01-01', 7);
    placement(`${item}-deleted-link`, item, 'deleted-link', '2027-01-02', 8, '2027-01-03');
    placement(`${item}-foreign`, item, 'foreign', '2027-01-04', 6);
  }
  placement('legacy-link', 'fallback', 'legacy', '2026-01-01', 3);
  placement('blank-link', 'empty-label', 'blank', '2026-01-01', null);
  const captured = [];
  const query = db.query;
  db.query = function(sql, params, ...args) {
    // Observe the production HTTP query; delegate all execution unchanged.
    if (sql.includes('AS location_level_index')) captured.push({ sql, params: [...params] });
    return query.call(this, sql, params, ...args);
  };
  t.after(() => { db.query = query; });
  async function lookup(q, exact = true) {
    const response = await f.request(`/api/items/lookup?q=${encodeURIComponent(q)}${exact ? '&exact=1' : ''}`, { identity });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data;
  }
  return { ...f, captured, lookup };
}

function location(row) {
  return [row.location_id, row.location_zone, row.location_shelf, row.location_level_index];
}

test('scanner lookup preserves latest eligible placement and matching behavior over migrated HTTP', async t => {
  const f = await fixture(t);
  for (const q of ['placed', 'SKU-1', 'sku1', '001234567890', '0001234567890', '10012345678907']) {
    const rows = await f.lookup(q);
    assert.equal(rows.length, 1, q);
    assert.equal(rows[0].id, 'placed', q);
    assert.deepEqual(location(rows[0]), ['tie-z', 'Z', 'Winning label', 0], q);
  }
  assert.deepEqual(location((await f.lookup('fallback'))[0]), ['legacy', 'Legacy zone', 'legacy name', 3]);
  assert.deepEqual(location((await f.lookup('empty-label'))[0]), ['blank', null, '', null]);
  for (const q of ['unplaced', 'invalid-only']) {
    assert.deepEqual(location((await f.lookup(q))[0]), [null, null, null, null]);
  }
  assert.deepEqual(await f.lookup('Scanner fixture'), []);
  assert.deepEqual((await f.lookup('Scanner fixture', false)).map(row => row.id),
    ['empty-label', 'fallback', 'invalid-only', 'placed', 'unplaced']);
  assert.deepEqual(await f.lookup('no-such-code'), []);
});

test('scanner exact lookup plans at most one latest-placement selection and sort', async t => {
  const f = await fixture(t);
  await f.lookup('001234567890');
  assert.equal(f.captured.length, 1, 'must explain the SQL actually executed by HTTP');
  const { sql, values } = normaliseSql(f.captured[0].sql, f.captured[0].params);
  // pool.query only returns rows for SELECT/RETURNING; use the same compiled
  // bindings against the same migrated disposable DB for SQLite EXPLAIN.
  const reader = new DatabaseSync(f.db.filename, { readOnly: true });
  let plan;
  try { plan = reader.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values); }
  finally { reader.close(); }
  function descendants(id) {
    const children = plan.filter(row => row.parent === id);
    return children.flatMap(row => [row, ...descendants(row.id)]);
  }
  const selections = plan.filter(row => /CORRELATED SCALAR SUBQUERY/.test(row.detail)
    && descendants(row.id).some(child => /SEARCH item_locations\b/.test(child.detail)));
  const sorts = selections.flatMap(row => descendants(row.id)).filter(row => /USE TEMP B-TREE FOR ORDER BY/.test(row.detail));
  t.diagnostic(JSON.stringify({ latestPlacementSelections: selections.length, latestPlacementSorts: sorts.length, plan }, null, 2));
  assert.ok(plan.some(row => /MULTI-INDEX OR/.test(row.detail)), 'retain index-backed exact variant lookup');
  assert.equal(selections.length, 1, 'select latest eligible placement once, not once per output field');
  assert.equal(sorts.length, 0, 'latest placement should already be in index order');
});
