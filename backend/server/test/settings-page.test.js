'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{securityServer}=require('./helpers/security-server');
test('Settings groups save atomically, replay lost responses, and reject stale/invalid drafts',async t=>{
 const f=await securityServer(t),identity=await f.setup(),request=(path,body)=>f.request('/api/settings'+path,{method:'POST',identity,body});
 const page=(await f.request('/api/settings/page',{identity})).body.data;
 const body={operationId:'prefs',changes:{expiryWarningDays:14,idleTimeoutMinutes:8},expectedVersions:{expiryWarningDays:page.versions.expiryWarningDays??null,idleTimeoutMinutes:page.versions.idleTimeoutMinutes??null}};
 f.db.exec("CREATE TRIGGER qa_settings_failure BEFORE INSERT ON settings WHEN NEW.key='idleTimeoutMinutes' BEGIN SELECT RAISE(ABORT,'QA settings failure'); END");assert.equal((await request('/batch',body)).status,500);assert.equal(f.db.query("SELECT COUNT(*) n FROM settings WHERE key='expiryWarningDays'").rows[0].n,0);f.db.exec('DROP TRIGGER qa_settings_failure');
 const first=await request('/batch',body);assert.equal(first.status,200,JSON.stringify(first.body));assert.deepEqual((await request('/batch',body)).body,first.body);
 assert.equal((await request('/batch',{...body,operationId:'stale'})).status,409);assert.equal(f.db.query("SELECT value FROM settings WHERE key='idleTimeoutMinutes'").rows[0].value,8);
 for(const [key,value]of [['idleTimeoutMinutes',2.5],['expiryWarningDays',0],['labelWidth',Infinity],['labelHeight',201],['labelFields',{qr:'false'}],['barcodeFormat','<svg>'],['discardReasons',[{name:'Bad'}]],['retentionDiscards',6]]){
  const r=await f.request('/api/settings/'+key,{method:'PUT',identity,body:{value}});assert.equal(r.status,400,key+JSON.stringify(r.body));}
});
test('Settings snapshot and metadata respect independent manager/print/read permissions',async t=>{
 const f=await securityServer(t),admin=await f.setup();f.db.query("INSERT INTO settings(key,value) VALUES('privatePreference','\"hidden\"'),('labelWidth','64')");
 for(const [name,permissions] of [['manager',['page.settings','settings.manage']],['printer',['page.settings','print.manage']],['reader',['inventory.read']]]){
  await f.request('/api/users',{method:'POST',identity:admin,body:{username:name,password:name+'-password',permissions}});const identity=await f.login(name,name+'-password');const page=await f.request('/api/settings/page',{identity});assert.equal(page.status,name==='reader'?403:200);
  if(name==='printer'){assert.equal(page.body.data.values.labelWidth,64);assert.equal(page.body.data.values.privatePreference,undefined);assert.equal((await f.request('/api/settings/batch',{method:'POST',identity,body:{operationId:'denied',changes:{labelWidth:70},expectedVersions:{labelWidth:null}}})).status,403);}
  if(name==='manager'){assert.equal((await f.request('/api/settings/organization',{identity})).status,200);assert.equal((await f.request('/api/settings/departments',{identity})).status,200);assert.equal((await f.request('/api/settings/suppliers?perPage=1',{identity})).status,200);}
 }
 assert.equal((await f.request('/api/settings/page')).status,401);
});
test('Settings supplier list is paged and searchable; diagnostics count beyond sample limits',async t=>{
 const f=await securityServer(t),identity=await f.setup();f.db.transaction(()=>{for(let n=0;n<130;n++)f.db.query('INSERT INTO suppliers(id,name) VALUES($1,$2)',['s'+n,'Supplier '+n]);for(let n=0;n<620;n++)f.db.query("INSERT INTO app_logs(scope,level,message,created_at) VALUES('client:sync','error','Old','2020-01-01')");});
 const list=await f.request('/api/settings/suppliers?perPage=25&page=2',{identity});assert.equal(list.body.data.rows.length,25);assert.equal(list.body.data.total,130);assert.equal((await f.request('/api/settings/suppliers?perPage=1000',{identity})).status,400);
 assert.equal((await f.request('/api/settings/suppliers?q=Supplier%20129',{identity})).body.data.total,1);
 const summary=(await f.request('/api/system/summary',{identity})).body.data;assert.equal(summary.errorLog,620);assert.equal(summary.syncEventLog,620);assert.equal(summary.serverLogs,620);
 await f.request('/api/settings/retentionSyncLog',{method:'PUT',identity,body:{value:30}});const review=(await f.request('/api/system/retention',{identity})).body.data;assert.equal(review.rows.find(r=>r.key==='retentionSyncLog').older,620);assert.equal(f.db.query('SELECT COUNT(*) n FROM app_logs').rows[0].n,620);
});
test('Settings site removal protects stock/history and revokes credentials in the same transaction',async t=>{
 const f=await securityServer(t),identity=await f.setup();const created=await f.request('/api/sites',{method:'POST',identity,body:{id:'retry-site',name:'Retry site'}});assert.equal(created.status,201);assert.equal((await f.request('/api/sites',{method:'POST',identity,body:{id:'retry-site',name:'Retry site'}})).status,200);
 f.db.query("INSERT INTO items(id,name) VALUES('item','Item')");f.db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES('item','retry-site',3)");assert.equal((await f.request('/api/sites/retry-site',{method:'DELETE',identity})).status,409);f.db.query("UPDATE inventory_balances SET quantity=0 WHERE site_id='retry-site'");
 f.db.query("INSERT INTO print_queue(id,site_id,label_data) VALUES('label','retry-site','{}')");assert.equal((await f.request('/api/sites/retry-site',{method:'DELETE',identity})).status,409);f.db.query("DELETE FROM print_queue WHERE id='label'");
 f.db.exec("CREATE TRIGGER qa_site_failure BEFORE UPDATE ON api_tokens BEGIN SELECT RAISE(ABORT,'QA token failure'); END");
 f.db.query("INSERT INTO api_tokens(id,user_id,token_hash,name,permissions,site_id) VALUES('test-token',$1,'test-hash','Test','[]','retry-site')",[identity.userId]);assert.equal((await f.request('/api/sites/retry-site',{method:'DELETE',identity})).status,500);assert.equal(f.db.query("SELECT deleted_at FROM sites WHERE id='retry-site'").rows[0].deleted_at,null);f.db.exec('DROP TRIGGER qa_site_failure');
 assert.equal((await f.request('/api/sites/retry-site',{method:'DELETE',identity})).status,200);assert.ok(f.db.query("SELECT revoked_at FROM api_tokens WHERE id='test-token'").rows[0].revoked_at);
});
