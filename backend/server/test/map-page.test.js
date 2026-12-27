'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{securityServer}=require('./helpers/security-server');
function seed(db){
  db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  db.query("INSERT INTO locations(id,name,label,site_id,x,y,w,h,levels) VALUES ('shelf','Shelf','A','local-main-site',0,0,80,50,4),('empty','Empty','B','local-main-site',80,0,80,50,2),('foreign','Foreign','Z','other',0,0,80,50,2)");
  db.query("INSERT INTO items(id,name,sku,barcode,low_stock_threshold) VALUES ('item','Milk','MILK','012345678905',5),('gone','Gone','GONE','99',0)");db.query("UPDATE items SET deleted_at=NOW() WHERE id='gone'");
  db.query("INSERT INTO inventory_lots(id,item_id,site_id,quantity,remaining,expiry_date) VALUES ('lot','item','local-main-site',20,2,$1),('depleted','item','local-main-site',20,0,'2020-01-01')",[new Date(Date.now()+86400000).toISOString().slice(0,10)]);
  db.query("INSERT INTO item_locations(id,item_id,location_id,level_index,qty) VALUES ('link','item','shelf',3,2),('deleted-item','gone','shelf',0,9),('other-link','item','foreign',0,99)");
}
test('Map summary/search/details are bounded, site-scoped and use real placement/expiry fields',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  const summary=await f.request('/api/map/summary',{identity});assert.equal(summary.status,200,JSON.stringify(summary.body));assert.equal(summary.body.data.locations.length,2);
  const shelf=summary.body.data.locations.find(s=>s.id==='shelf');assert.equal(shelf.summary.itemCount,1);assert.equal(shelf.summary.totalQty,2);assert.equal(shelf.summary.lowCount,1);assert.equal(shelf.summary.expiringCount,1);assert.ok(shelf.version);assert.ok(!JSON.stringify(summary.body).includes('Milk'));
  const found=await f.request('/api/map/search?q=00012345678905',{identity});assert.equal(found.body.data.results[0].locationId,'shelf');assert.equal(found.body.data.results[0].matchedItemId,'item');
  const details=await f.request('/api/map/shelves/shelf/items?perPage=1',{identity});assert.equal(details.status,200);assert.equal(details.body.data.total,1);assert.equal(details.body.data.entries[0].item.lowStockThreshold,5);assert.ok(details.body.data.entries[0].batch.expiryDate);
  assert.equal((await f.request('/api/map/shelves/foreign/items',{identity})).status,404);assert.equal((await f.request('/api/map/shelves/shelf/items?perPage=1000',{identity})).status,400);assert.equal((await f.request('/api/map/summary')).status,401);
  assert.equal((await f.request('/api/map/mutations',{method:'POST',identity,body:{action:'delete',operationId:'foreign-delete',locationId:'foreign',expectedVersion:'wrong'}})).status,404);
  f.db.query("UPDATE locations SET w='<img src=x>',levels='<svg>',color='url(javascript:x)' WHERE id='empty'");
  const safe=(await f.request('/api/map/summary',{identity})).body.data.locations.find(l=>l.id==='empty');assert.equal(safe.w,80);assert.equal(safe.levels,1);assert.equal(safe.color,'#a5b4fc');
});
test('Map assignment revives a unique pair, validates geometry/levels and never changes stock',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  let shelf=(await f.request('/api/map/summary',{identity})).body.data.locations.find(s=>s.id==='shelf');
  const post=body=>f.request('/api/map/mutations',{method:'POST',identity,body});
  const body={operationId:'assign',action:'assign',locationId:'shelf',expectedVersion:shelf.version,itemId:'item',levelIndex:1,qty:3};
  assert.equal((await post(body)).status,200);assert.equal((await post(body)).status,200);assert.equal(f.db.query("SELECT COUNT(*) n FROM item_locations WHERE item_id='item' AND location_id='shelf'").rows[0].n,1);assert.equal(f.db.query("SELECT qty FROM item_locations WHERE id='link'").rows[0].qty,3);
  f.db.query("UPDATE item_locations SET deleted_at=NOW() WHERE id='link'");assert.equal((await post({...body,operationId:'revive'})).status,200);assert.equal(f.db.query("SELECT deleted_at FROM item_locations WHERE id='link'").rows[0].deleted_at,null);
  for(const [n,patch]of [{qty:-1},{levelIndex:20},{itemId:'gone'}].entries())assert.ok([400,404].includes((await post({...body,...patch,operationId:'invalid-'+n})).status));
  assert.equal((await post({operationId:'bad-shelf',action:'create',shelf:{label:'Bad',x:0,y:0,w:-1,h:50,levels:2}})).status,400);
  assert.equal((await post({operationId:'levels',action:'update',locationId:'shelf',expectedVersion:shelf.version,shelf:{levels:1}})).status,200);assert.equal(f.db.query("SELECT level_index FROM item_locations WHERE id='link'").rows[0].level_index,0);
  assert.equal((await post({operationId:'stale',action:'update',locationId:'shelf',expectedVersion:shelf.version,shelf:{label:'Stale'}})).status,409);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM inventory_events').rows[0].n,0);assert.equal(f.db.query("SELECT remaining FROM inventory_lots WHERE id='lot'").rows[0].remaining,2);
});
test('Map deletion removes all assignments atomically and preserves foreign sites and audit rows',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);const shelf=(await f.request('/api/map/summary',{identity})).body.data.locations.find(s=>s.id==='shelf');
  const body={operationId:'delete',action:'delete',locationId:'shelf',expectedVersion:shelf.version};
  f.db.exec("CREATE TRIGGER qa_map_failure BEFORE UPDATE ON locations BEGIN SELECT RAISE(ABORT,'QA shelf failure'); END");
  assert.equal((await f.request('/api/map/mutations',{method:'POST',identity,body})).status,500);assert.equal(f.db.query("SELECT deleted_at FROM item_locations WHERE id='link'").rows[0].deleted_at,null);f.db.exec('DROP TRIGGER qa_map_failure');
  assert.equal((await f.request('/api/map/mutations',{method:'POST',identity,body})).status,200);assert.ok(f.db.query("SELECT deleted_at FROM item_locations WHERE id='link'").rows[0].deleted_at);assert.equal(f.db.query("SELECT deleted_at FROM item_locations WHERE id='other-link'").rows[0].deleted_at,null);
  assert.equal((await f.request('/api/map/shelves/shelf/items',{identity})).status,404);
  await f.request('/api/users',{method:'POST',identity,body:{username:'map-reader',password:'map-reader-password',permissions:['inventory.read','items.edit']}});const reader=await f.login('map-reader','map-reader-password');
  assert.equal((await f.request('/api/map/summary',{identity:reader})).status,200);assert.equal((await f.request('/api/map/mutations',{method:'POST',identity:reader,body:{...body,operationId:'denied'}})).status,403);
});
test('Map sample shelves commit once in an empty active site',async t=>{
  const f=await securityServer(t),identity=await f.setup();
  const body={operationId:'seed',action:'seed'},post=body=>f.request('/api/map/mutations',{method:'POST',identity,body});
  f.db.exec("CREATE TRIGGER qa_seed_failure BEFORE INSERT ON locations WHEN NEW.label='A2' BEGIN SELECT RAISE(ABORT,'QA seed failure'); END");assert.equal((await post(body)).status,500);assert.equal(f.db.query('SELECT COUNT(*) n FROM locations').rows[0].n,0);f.db.exec('DROP TRIGGER qa_seed_failure');
  const first=await post(body);assert.equal(first.status,200);assert.equal(first.body.data.locationIds.length,8);assert.deepEqual((await post(body)).body.data,first.body.data);assert.equal((await post({...body,operationId:'another-seed'})).status,409);assert.equal(f.db.query('SELECT COUNT(*) n FROM locations').rows[0].n,8);
});
