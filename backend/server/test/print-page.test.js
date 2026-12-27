'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{securityServer}=require('./helpers/security-server');
async function fixture(t){const f=await securityServer(t),identity=await f.setup();f.db.query("INSERT INTO sites(id,company_id,name) VALUES('other','local-company','Other')");return{...f,identity,post:(path,body)=>f.request('/api/print'+path,{method:'POST',identity,body})};}
test('Print paging is bounded, scoped, and includes safe configuration and legacy effective states',async t=>{
 const f=await fixture(t);for(let n=0;n<31;n++)await f.post('',{id:'q'+n,labelData:{name:'Widget',barcode:'001234567890'},copies:2});
 f.db.query("INSERT INTO print_queue(id,site_id,label_data) VALUES('foreign','other','{}')");f.db.query("UPDATE print_queue SET printed_at=NOW() WHERE id='q0'");
 const r=await f.request('/api/print/page',{identity:f.identity});assert.equal(r.status,200);assert.equal(r.body.data.jobs.length,25);assert.equal(r.body.data.counts.all,31);assert.equal(r.body.data.counts.printed,1);assert.equal(r.body.data.counts.pending,30);assert.ok(r.body.data.jobs[0].version);assert.equal(r.body.data.config.width,57);
 assert.equal((await f.request('/api/print/page?perPage=1000',{identity:f.identity})).status,400);assert.equal((await f.request('/api/print/page')).status,401);
 assert.equal((await f.request('/api/print/status/foreign',{identity:f.identity})).status,404);
});
test('Print enqueue retries preserve an immutable job and reject invalid copies/data',async t=>{
 const f=await fixture(t),body={id:'retry',copies:2,labelData:{itemName:'Milk',barcode:'01234'}};
 assert.equal((await f.post('',body)).status,201);f.db.query("UPDATE print_queue SET printed_at=NOW(),status='printed' WHERE id='retry'");assert.equal((await f.post('',body)).status,200);assert.equal((await f.post('',{...body,copies:3})).status,409);
 for(const copies of [0,-1,1.5,101,'2x',true])assert.equal((await f.post('',{...body,id:'bad'+copies,copies})).status,400);
 assert.equal(f.db.query('SELECT COUNT(*) n FROM print_queue').rows[0].n,1);
});
test('Print reserves and completes atomically with replay and explicit release/requeue resets',async t=>{
 const f=await fixture(t);for(const id of ['one','two'])await f.post('',{id,labelData:{itemName:id},copies:2});
 const page=(await f.request('/api/print/page',{identity:f.identity})).body.data;
 const reserve={operationId:'reserve',action:'reserve',jobs:page.jobs.map(j=>({id:j.id,version:j.version}))};const first=await f.post('/actions',reserve);assert.equal(first.status,200,JSON.stringify(first.body));const data=first.body.data;
 assert.deepEqual((await f.post('/actions',reserve)).body.data,data);assert.equal((await f.post('/actions',{...reserve,operationId:'other'})).status,409);
 const done={operationId:'done',action:'complete',claimToken:data.claimToken,ids:['one','two']};
 f.db.exec("CREATE TRIGGER qa_print_fail BEFORE UPDATE ON print_queue WHEN NEW.id='two' AND NEW.status='printed' BEGIN SELECT RAISE(ABORT,'QA failure'); END");assert.equal((await f.post('/actions',done)).status,500);assert.equal(f.db.query("SELECT COUNT(*) n FROM print_queue WHERE status='printed'").rows[0].n,0);f.db.exec('DROP TRIGGER qa_print_fail');
 assert.equal((await f.post('/actions',done)).status,200);assert.equal((await f.post('/actions',done)).status,200);
 const printed=(await f.request('/api/print/page?status=printed',{identity:f.identity})).body.data.jobs[0];assert.equal((await f.post('/actions',{operationId:'requeue',action:'requeue',jobs:[{id:printed.id,version:printed.version}]})).status,200);
 const row=f.db.query('SELECT * FROM print_queue WHERE id=$1',[printed.id]).rows[0];assert.equal(row.printed_at,null);assert.equal(row.claimed_by,null);assert.equal(row.failed_at,null);assert.equal(row.status,'pending');
 assert.equal((await f.post('/actions',{operationId:'stale',action:'delete',jobs:[{id:printed.id,version:printed.version}]})).status,409);
});
test('Print claim ownership, limits, clear cutoff and permission are enforced',async t=>{
 const f=await fixture(t);await f.post('',{id:'one',labelData:{},copies:100});
 const claim=await f.post('/claim/one',{claimedBy:'agent'});assert.equal(claim.status,200);assert.equal(claim.body.job.status,'claimed');
 await f.request('/api/users',{method:'POST',identity:f.identity,body:{username:'printer',password:'printer-password',permissions:['print.manage']}});const other=await f.login('printer','printer-password');
 assert.equal((await f.request('/api/print/complete/one',{method:'POST',identity:other,body:{}})).status,409);assert.equal((await f.post('/complete/one',{})).status,200);
 const before=(await f.request('/api/print/page',{identity:f.identity})).body.data.asOf;
 const clear={operationId:'clear',action:'clearPrinted',asOf:before};assert.equal((await f.post('/actions',clear)).body.data.count,1);await f.post('',{id:'later',copies:1,labelData:{}});await f.post('/claim/later',{});await f.post('/complete/later',{});assert.equal((await f.post('/actions',clear)).body.data.count,1);assert.equal(f.db.query("SELECT deleted_at FROM print_queue WHERE id='later'").rows[0].deleted_at,null);
 for(let n=0;n<6;n++)await f.post('',{id:'big'+n,copies:100,labelData:{}});
 assert.equal((await f.post('/actions',{action:'reserve',operationId:'huge',allPending:true,asOf:new Date().toISOString()})).status,400);assert.equal(f.db.query("SELECT COUNT(*) n FROM print_queue WHERE status='claimed'").rows[0].n,0);
 await f.request('/api/users',{method:'POST',identity:f.identity,body:{username:'reader',password:'reader-password',permissions:['inventory.read']}});const reader=await f.login('reader','reader-password');assert.equal((await f.request('/api/print/page',{identity:reader})).status,403);
});

test('Print site writes, owner recovery, config and export retain the intended data',async t=>{
 const f=await fixture(t);f.db.query("INSERT INTO settings(key,value) VALUES('barcodeFormat','\"EAN13\"'),('labelWidth','-1'),('labelFields','{\"location\":false,\"caseQty\":true}')");
 await f.post('',{id:'one',labelData:{name:'Phone',barcode:'00123'},copies:2});const page=(await f.request('/api/print/page',{identity:f.identity})).body.data;assert.equal(page.config.barcodeFormat,'EAN13');assert.equal(page.config.width,57);assert.equal(page.config.fields.location,false);assert.equal(page.jobs[0].label_data.barcode,'00123');
 const exported=await f.request('/api/print/export?status=pending',{identity:f.identity});assert.equal(exported.body.data.length,1);assert.equal(exported.body.data[0].label_data.name,'Phone');
 f.db.query("UPDATE print_queue SET status='claimed',claimed_by='old-agent',claimed_at=NOW() WHERE id='one'");const old=(await f.request('/api/print/page?status=all',{identity:f.identity})).body.data.jobs[0];assert.equal(old.canResolve,true);
 assert.equal((await f.post('/actions',{operationId:'legacy-release',action:'release',claimToken:'old-agent',ids:['one']})).status,200);
 const before=JSON.stringify(f.db.query("SELECT * FROM print_queue WHERE id='one'").rows);
 assert.equal((await f.post('/actions',{operationId:'site-mismatch',siteId:'other',action:'reserve',allPending:true,asOf:new Date().toISOString()})).status,403);assert.equal(JSON.stringify(f.db.query("SELECT * FROM print_queue WHERE id='one'").rows),before);
 assert.equal((await f.post('',{id:'wrongsite',siteId:'other',labelData:{},copies:1})).status,403);
 await f.request('/api/site-context',{method:'PUT',identity:f.identity,body:{siteId:'other'}});assert.equal((await f.request('/api/print/page',{identity:f.identity})).body.data.total,0);
 assert.equal((await f.post('/actions',{operationId:'foreign-delete',action:'delete',jobs:[{id:'one',version:old.version}]})).status,404);
 assert.equal((await f.post('',{id:'one',labelData:{name:'Phone',barcode:'00123'},copies:2})).status,404);
});
