'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {securityServer}=require('./helpers/security-server');
function seed(db){
  db.query("INSERT INTO suppliers(id,name) VALUES ('a','Supplier A'),('b','Supplier B')");
  db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  db.query("INSERT INTO items(id,name,sku,supplier_id,supplier,case_qty) VALUES ('one','One','ONE','a','Supplier A',12),('two','Two','TWO',NULL,'supplier a',6),('wrong','Wrong','WRONG','b','Supplier A',1)");
  db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('one','local-main-site',25),('one','other',99)");
  db.query("INSERT INTO pos_sales(id,item_id,site_id,qty_sold,is_scale) VALUES ('sale','one','local-main-site',14,0),('scale','one','local-main-site',3.5,1),('elsewhere','one','other',90,0)");
}
test('Orders sheet is bounded, supplier-correct and site-scoped with canonical last-order totals',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  f.db.query("INSERT INTO order_history(id,supplier_id,site_id,order_date,ordered_at,lines) VALUES ('last','a','local-main-site','2026-10-23','2026-10-24T12:00:00Z',$1)",[JSON.stringify([{itemId:'one',orderTotal:26}])]);
  const r=await f.request('/api/orders/sheet?supplierId=a&perPage=1',{identity});assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.data.total,2);assert.equal(r.body.data.items.length,1);assert.equal(r.body.data.items[0].onHand,25);assert.equal(r.body.data.items[0].sold,14);assert.equal(r.body.data.items[0].lastOrderTotal,26);assert.equal(r.body.data.lastOrder.orderDate,'2026-10-23');
  assert.equal((await f.request('/api/orders/sheet?supplierId=a&page=2&perPage=1',{identity})).body.data.items[0].id,'two');
  assert.equal((await f.request('/api/orders/sheet?supplierId=a&perPage=10000',{identity})).status,400);
  assert.equal((await f.request('/api/orders/sheet?supplierId=missing',{identity})).status,404);
});
test('Orders save builds a full validated snapshot, retries once and rejects stale or malformed drafts',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  const body={operationId:'sheet-1',supplierId:'a',orderDate:'2026-10-25',expectedLastOrderId:null,lines:[{itemId:'one',expectedCaseQty:12,onHandCases:2,onHandUnits:1,orderCases:3,orderUnits:2,name:'Forged',soldTotal:999}]};
  const post=body=>f.request('/api/orders/sheet',{method:'POST',identity,body});
  const r=await post(body);assert.equal(r.status,201,JSON.stringify(r.body));assert.deepEqual((await post(body)).body.data,r.body.data);
  const row=f.db.query('SELECT * FROM order_history').rows[0],lines=JSON.parse(row.lines);assert.equal(lines.length,2);assert.equal(lines[0].name,'One');assert.equal(lines[0].soldTotal,14);assert.equal(lines[0].orderTotal,38);assert.equal(lines[0].onHandTotal,25);assert.equal(row.site_id,'local-main-site');
  assert.equal(f.db.query('SELECT COUNT(*) n FROM inventory_events').rows[0].n,0);assert.equal(f.db.query('SELECT quantity FROM inventory_balances WHERE item_id=$1 AND site_id=$2',['one','local-main-site']).rows[0].quantity,25);
  assert.equal((await post({...body,operationId:'stale'})).status,409);
  for(const [index,patch] of [{orderDate:'2026-02-30'},{lines:[{...body.lines[0],orderCases:-1}]},{lines:[{...body.lines[0],orderUnits:1.5}]},{lines:[{...body.lines[0],itemId:'wrong'}]},{lines:[{...body.lines[0],expectedCaseQty:6}]}].entries())assert.equal((await post({...body,operationId:'invalid-'+index,expectedLastOrderId:row.id,...patch})).status,index<3?400:409);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM order_history').rows[0].n,1);
  const beforeEdit=(await f.request('/api/orders/sheet?supplierId=a',{identity})).body.data.lastOrder;
  f.db.query('UPDATE order_history SET notes=$1,updated_at=$2 WHERE id=$3',['Edited externally','2026-10-25T15:00:00Z',row.id]);
  assert.equal((await post({...body,operationId:'stale-edit',expectedLastOrderId:row.id,expectedLastOrderVersion:beforeEdit.version})).status,409);
  f.db.query('UPDATE order_history SET ordered_at=$1 WHERE id=$2',[new Date(Date.now()+60000).toISOString(),row.id]);
  const second=await post({...body,operationId:'sheet-2',expectedLastOrderId:row.id,lines:[]});assert.equal(second.status,201);assert.equal(JSON.parse(f.db.query('SELECT lines FROM order_history WHERE id=$1',[second.body.data.id]).rows[0].lines)[0].orderTotal,38);
  assert.equal((await f.request('/api/orders/sheet?supplierId=a',{identity})).body.data.lastOrder.id,second.body.data.id);
});
test('Orders print expands the full sheet without writes and saved prints keep historical stock',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  const body={supplierId:'a',orderDate:'2026-10-25',expectedLastOrderId:null,lines:[]};
  const preview=await f.request('/api/orders/sheet/print',{method:'POST',identity,body});assert.equal(preview.status,200);assert.equal(preview.body.data.lines.length,2);assert.equal(f.db.query('SELECT COUNT(*) n FROM order_history').rows[0].n,0);
  const saved=await f.request('/api/orders/sheet',{method:'POST',identity,body:{...body,operationId:'print-snapshot'}});
  f.db.query("UPDATE inventory_balances SET quantity=99 WHERE item_id='one'");
  const historical=await f.request('/api/orders/sheet/print',{method:'POST',identity,body:{savedOrderId:saved.body.data.id}});assert.equal(historical.body.data.lines[0].onHandTotal,25);
  await f.request('/api/site-context',{method:'PUT',identity,body:{siteId:'other'}});assert.equal((await f.request('/api/orders/sheet/print',{method:'POST',identity,body:{savedOrderId:saved.body.data.id}})).status,404);
});
test('concurrent Orders writers share one baseline and replay remains bound to its actor',async t=>{
  const f=await securityServer(t),admin=await f.setup();seed(f.db);
  await f.request('/api/users',{method:'POST',identity:admin,body:{username:'writer',password:'writer-password',permissions:['orders.manage','reports.view','inventory.read']}});const writer=await f.login('writer','writer-password');
  const bodies=['admin-save','writer-save'].map(operationId=>({operationId,supplierId:'a',orderDate:'2026-10-25',expectedLastOrderId:null,lines:[]}));
  const results=await Promise.all([admin,writer].map((identity,index)=>f.request('/api/orders/sheet',{method:'POST',identity,body:bodies[index]})));
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);assert.equal(f.db.query('SELECT COUNT(*) n FROM order_history').rows[0].n,1);
  const winner=results.findIndex(r=>r.status===201),other=winner===0?writer:admin;
  assert.equal((await f.request('/api/orders/sheet',{method:'POST',identity:other,body:bodies[winner]})).status,409);
});
test('Orders failed saves roll back and active sites, permissions and tombstones stay isolated',async t=>{
  const f=await securityServer(t),identity=await f.setup();seed(f.db);
  const body={operationId:'failure',supplierId:'a',orderDate:'2026-10-25',expectedLastOrderId:null,lines:[]};
  f.db.exec("CREATE TRIGGER qa_orders_failure BEFORE INSERT ON inventory_operations BEGIN SELECT RAISE(ABORT,'QA replay failure'); END");
  assert.equal((await f.request('/api/orders/sheet',{method:'POST',identity,body})).status,500);assert.equal(f.db.query('SELECT COUNT(*) n FROM order_history').rows[0].n,0);f.db.exec('DROP TRIGGER qa_orders_failure');
  const saved=await f.request('/api/orders/sheet',{method:'POST',identity,body});assert.equal(saved.status,201);
  assert.equal((await f.request('/api/site-context',{method:'PUT',identity,body:{siteId:'other'}})).status,200);
  assert.equal((await f.request('/api/orders/sheet?supplierId=a',{identity})).body.data.lastOrder,null);
  assert.equal((await f.request('/api/orders/'+saved.body.data.id,{identity})).status,404);
  assert.equal((await f.request('/api/orders/'+saved.body.data.id,{method:'DELETE',identity})).status,404);
  await f.request('/api/users',{method:'POST',identity,body:{username:'reader',password:'reader-password',permissions:['reports.view','inventory.read']}});const reader=await f.login('reader','reader-password');
  assert.equal((await f.request('/api/orders/sheet?supplierId=a',{identity:reader})).status,200);assert.equal((await f.request('/api/orders/sheet',{method:'POST',identity:reader,body:{...body,operationId:'denied'}})).status,403);
  await f.request('/api/site-context',{method:'PUT',identity,body:{siteId:'local-main-site'}});await f.request('/api/orders/'+saved.body.data.id,{method:'DELETE',identity});
  assert.equal((await f.request('/api/orders/sheet?supplierId=a',{identity})).body.data.lastOrder,null);
});
