'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {securityServer}=require('./helpers/security-server');

async function fixture(t){
  const f=await securityServer(t),identity=await f.setup();
  f.db.query("INSERT INTO items(id,name,sku,barcode) VALUES ('milk','Milk','MILK','00012345678905')");
  f.db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('milk','local-main-site',24)");
  f.db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity,created_at) VALUES ('receipt','milk','local-main-site','invoice_in',24,'2026-10-01T12:00:00Z')");
  f.db.query("INSERT INTO inventory_lots(id,item_id,site_id,quantity,remaining,expiry_date) VALUES ('early','milk','local-main-site',10,10,'2026-11-01'),('later','milk','local-main-site',14,14,'2026-12-01')");
  const send=(body,who=identity)=>f.request('/api/pos/import',{identity:who,method:'POST',body});
  const row=(quantity,upc='012345678905',extra={})=>({upc,quantity,description:'Milk',isScale:false,sellPrice:3,...extra});
  const baseline={operationId:'baseline',filename:'baseline.ttx',expectedPreviousId:null,reportDate:'2026-10-02',rows:[row(100)]};
  return {...f,identity,send,row,baseline};
}

test('PLU import atomically saves baseline, period sales, FEFO allocation, actor and replay result',async t=>{
  const f=await fixture(t);
  const base=await f.send(f.baseline);assert.equal(base.status,200,JSON.stringify(base.body));
  assert.equal(base.body.data.isBaseline,true);assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_sales').rows[0].n,0);
  const request={...f.baseline,operationId:'period',filename:'period.ttx',expectedPreviousId:base.body.data.snapshotId,reportDate:'2026-10-09',rows:[f.row(113)]};
  const result=await f.send(request);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.data.totalSold,13);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,11);
  assert.deepEqual(f.db.query('SELECT remaining FROM inventory_lots ORDER BY expiry_date').rows.map(r=>r.remaining),[0,11]);
  assert.ok(f.db.query("SELECT user_id FROM inventory_events WHERE type='plu_out'").rows.every(r=>r.user_id===f.identity.userId));
  assert.deepEqual((await f.send(request)).body,result.body);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_sales').rows[0].n,1);
});

test('PLU duplicate and stale-preview protection cover concurrent sessions without partial imports',async t=>{
  const f=await fixture(t),other=await f.login('admin','security-admin-password');
  const base=(await f.send(f.baseline)).body.data;assert.ok(base);
  const body={...f.baseline,expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[f.row(103)]};
  const replies=await Promise.all([f.send({...body,operationId:'first'}),f.send({...body,operationId:'second'},other)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_imports').rows[0].n,2);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,21);
  const invalid=await f.send({...body,operationId:'invalid',rows:[f.row(105),f.row('2oops','999')]});
  assert.equal(invalid.status,400);assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_imports').rows[0].n,2);
  assert.equal((await f.send({...body,operationId:'stale',rows:[f.row(108)]})).status,409);
});

test('PLU preview and report use the active site and include invoice receipts and returns',async t=>{
  const f=await fixture(t);
  const report=await f.request('/api/pos/reconciliation/report',{identity:f.identity});
  assert.equal(report.status,200);assert.equal(report.body.data.rows.find(r=>r.itemId==='milk')?.received,24);
  const base=(await f.send(f.baseline)).body.data;assert.ok(base);
  const preview=await f.request('/api/pos/import/preview',{identity:f.identity,method:'POST',body:{reportDate:'2026-10-09',rows:[f.row(103)]}});
  assert.equal(preview.status,200);assert.equal(preview.body.data.classified[0].qtySold,3);assert.equal(preview.body.data.classified[0].itemId,'milk');
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  await f.request('/api/site-context',{identity:f.identity,method:'PUT',body:{siteId:'other'}});
  const otherPreview=await f.request('/api/pos/import/preview',{identity:f.identity,method:'POST',body:{reportDate:'2026-10-09',rows:[f.row(103)]}});
  assert.equal(otherPreview.status,200);assert.equal(otherPreview.body.data.isBaseline,true);
  const otherReport=await f.request('/api/pos/reconciliation/report',{identity:f.identity});assert.equal(otherReport.body.data.rows.length,0);
});

test('failed allocation rolls back the snapshot, sales, stubs, ledger and balance together',async t=>{
  const f=await fixture(t),base=(await f.send(f.baseline)).body.data;
  f.db.exec("CREATE TRIGGER qa_fail_plu BEFORE INSERT ON inventory_events WHEN NEW.type='plu_out' BEGIN SELECT RAISE(ABORT,'injected allocation failure'); END");
  const body={...f.baseline,operationId:'rollback',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[f.row(103),f.row(2,'999999999991',{description:'New product'})]};
  assert.equal((await f.send(body)).status,500);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_imports').rows[0].n,1);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_sales').rows[0].n,0);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM items').rows[0].n,1);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,24);
  f.db.exec('DROP TRIGGER qa_fail_plu');
  assert.equal((await f.send(body)).status,200);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_sales').rows[0].n,2);
});

test('counter aggregation, padded UPCs, reset and scale quantities are deterministic',async t=>{
  const f=await fixture(t);
  const base=(await f.send({...f.baseline,rows:[f.row(40),f.row(60,'00012345678905'),f.row(2.5,'200000000001',{isScale:true})]})).body.data;
  const preview=await f.request('/api/pos/import/preview',{identity:f.identity,method:'POST',body:{reportDate:'2026-10-09',rows:[f.row(103),f.row(4.75,'200000000001',{isScale:true})]}});
  assert.equal(preview.status,200);assert.equal(preview.body.data.classified[0].qtySold,3);assert.equal(preview.body.data.classified[1].qtySold,2.25);
  const result=await f.send({...f.baseline,operationId:'reset',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[f.row(4),f.row(4.75,'200000000001',{isScale:true})]});
  assert.equal(result.status,200);assert.equal(result.body.data.resetWarning,true);assert.equal(result.body.data.totalSold,4);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM items').rows[0].n,1,'scale products do not create unit stubs');
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,20);
});

test('alternate UPC counters for one item retain independent baselines and aggregate stock movement',async t=>{
  const f=await fixture(t);
  f.db.query("UPDATE items SET barcode='012345678905' WHERE id='milk'");
  const rows=(shortQty,longQty)=>[
    f.row(shortQty,'01234567890',{description:'Milk UPC without check digit'}),
    f.row(longQty,'012345678905',{description:'Milk UPC with check digit'}),
  ];
  const base=(await f.send({...f.baseline,rows:rows(40,60)})).body.data;
  assert.ok(base);assert.equal(base.isBaseline,true);
  const period=await f.send({...f.baseline,operationId:'alternate-upc-period',expectedPreviousId:base.snapshotId,
    reportDate:'2026-10-09',rows:rows(43,64)});
  assert.equal(period.status,200,JSON.stringify(period.body));assert.equal(period.body.data.totalSold,7);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,17);
  assert.equal(f.db.query("SELECT COUNT(*) n FROM pos_sales WHERE item_id='milk'").rows[0].n,2);
});

test('ambiguous fuzzy UPC variants create an exact POS stub instead of deducting the wrong item',async t=>{
  const f=await fixture(t);
  f.db.query("UPDATE items SET barcode='00003890000947' WHERE id='milk'");
  f.db.query("INSERT INTO items(id,name,sku,barcode) VALUES ('sibling','Sibling','SIB','00000000003890000940')");
  const incoming='00000000000389000094';
  const base=(await f.send({...f.baseline,rows:[f.row(10,incoming)]})).body.data;
  assert.ok(base);
  const period=await f.send({...f.baseline,operationId:'ambiguous-fuzzy-period',expectedPreviousId:base.snapshotId,
    reportDate:'2026-10-09',rows:[f.row(12,incoming)]});
  assert.equal(period.status,200,JSON.stringify(period.body));assert.equal(period.body.data.stubsCreated,1);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,24);
  const sale=f.db.query('SELECT item_id FROM pos_sales WHERE upc=$1',[incoming]).rows[0];
  assert.notEqual(sale.item_id,'milk');assert.notEqual(sale.item_id,'sibling');
  assert.equal(f.db.query('SELECT barcode FROM items WHERE id=$1',[sale.item_id]).rows[0].barcode,incoming);
});

test('reconciliation handles credits, known discards, physical count variance and historical closing stock',async t=>{
  const f=await fixture(t),base=(await f.send(f.baseline)).body.data;
  await f.send({...f.baseline,operationId:'sale',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[f.row(103)]});
  f.db.query("INSERT INTO inventory_events(id,item_id,site_id,type,quantity,variance,created_at) VALUES ('credit','milk','local-main-site','invoice_return',-6,NULL,'2026-10-08'),('discard','milk','local-main-site','discard',-2,NULL,'2026-10-08'),('count','milk','local-main-site','count_adjust',11,-2,'2026-10-09'),('later-receipt','milk','local-main-site','batch_in',10,NULL,'2026-10-15')");
  f.db.query("UPDATE inventory_balances SET quantity=21 WHERE item_id='milk'");
  const get=async params=>(await f.request('/api/pos/reconciliation/report'+(params?'?'+new URLSearchParams(params):''),{identity:f.identity})).body.data.rows.find(row=>row.itemId==='milk');
  const all=await get();assert.equal(all.received,28);assert.equal(all.sold,3);assert.equal(all.adjustments,-2);assert.equal(all.expected,23);assert.equal(all.scanned,21);assert.equal(all.variance,-2);
  const period=await get({dateFrom:'2026-10-03',dateTo:'2026-10-09'});
  assert.equal(period.opening,24);assert.equal(period.received,-6);assert.equal(period.expected,13);assert.equal(period.scanned,11);assert.equal(period.variance,-2);
  const invalid=await f.request('/api/pos/reconciliation/report?dateFrom=2026-10-10&dateTo=2026-10-01',{identity:f.identity});assert.equal(invalid.status,400);
});

test('omitted counters carry forward and missing create permission cannot leave a half-saved period',async t=>{
  const f=await fixture(t),other=f.row(50,'999999999991',{description:'Other'});
  const base=(await f.send({...f.baseline,rows:[f.row(100),other]})).body.data;
  const period=(await f.send({...f.baseline,operationId:'omitted',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[{...other,quantity:55}]})).body.data;
  assert.ok(period);
  const preview=await f.request('/api/pos/import/preview',{identity:f.identity,method:'POST',body:{reportDate:'2026-10-16',rows:[f.row(101),{...other,quantity:56}]}});
  assert.deepEqual(preview.body.data.classified.map(r=>r.qtySold),[1,1]);
  f.db.query("UPDATE users SET role='custom',permissions=$1 WHERE username='admin'",[JSON.stringify(['pos.manage','reports.view'])]);
  const denied=await f.send({...f.baseline,operationId:'no-create',expectedPreviousId:period.snapshotId,reportDate:'2026-10-16',rows:[f.row(102),f.row(1,'999999999992',{description:'Needs create'})]});
  assert.equal(denied.status,403);assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_imports').rows[0].n,2);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='milk'").rows[0].quantity,24);
});

test('applied PLU baselines cannot be deleted and reconciliation snapshots cannot cross sites',async t=>{
  const f=await fixture(t),base=(await f.send(f.baseline)).body.data;
  const movement=(await f.send({...f.baseline,operationId:'period',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows:[f.row(103)]})).body.data;
  assert.equal((await f.request('/api/pos/import/'+movement.snapshotId,{identity:f.identity,method:'DELETE'})).status,409);
  assert.equal((await f.request('/api/pos/reconciliations',{identity:f.identity,method:'POST',body:{id:'main-saved',rows:[{itemId:'milk',expected:21}]}})).status,200);
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('other','local-company','Other')");
  await f.request('/api/site-context',{identity:f.identity,method:'PUT',body:{siteId:'other'}});
  assert.equal((await f.request('/api/pos/reconciliations/main-saved',{identity:f.identity})).status,404);
  assert.equal((await f.request('/api/pos/reconciliations',{identity:f.identity})).body.reconciliations.length,0);
  assert.equal((await f.request('/api/pos/reconciliations',{identity:f.identity,method:'POST',body:{id:'main-saved',rows:[]}})).status,404);
  assert.equal((await f.send({...f.baseline,operationId:'wrong-site',siteId:'local-main-site'})).status,403);
});

test('an item-code edit after preview cannot redirect the confirmed stock deduction',async t=>{
  const f=await fixture(t),base=(await f.send(f.baseline)).body.data;
  const rows=[f.row(103)];
  const preview=await f.request('/api/pos/import/preview',{identity:f.identity,method:'POST',body:{reportDate:'2026-10-09',rows}});
  f.db.query("UPDATE items SET barcode='different-code' WHERE id='milk'");
  const response=await f.send({...f.baseline,operationId:'changed-match',expectedPreviousId:base.snapshotId,reportDate:'2026-10-09',rows,previewKey:preview.body.data.previewKey});
  assert.equal(response.status,409);assert.match(response.body.error,/matches changed/);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM pos_imports').rows[0].n,1);
});
