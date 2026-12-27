'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {openStore}=require('../../backend/server/v3/store');
const {createLedger}=require('../../backend/server/v3/ledger');
const {actions}=require('../../backend/server/v3/actions');

function fixture(t) {
  const db=openStore(':memory:');
  t.after(()=>db.close());
  db.exec("INSERT INTO users(username,password_hash) VALUES ('tester','disabled')");
  const ledger=createLedger(db), execute=actions(db);
  let index=0;
  const send=(action,fields={})=>execute({action,operationId:'request-'+ ++index,...fields},1);
  const supplier=send('supplier',{name:'Dairy'}).id;
  const product=(name,barcode)=>send('item',{name,barcode,unit:'each',offer:{supplier,sku:barcode,pack:12}}).id;
  const milk=product('Milk','00123456789123');
  const stock=()=>db.prepare('SELECT on_hand_quantity FROM stock_balances WHERE item_id=?').get(milk)?.on_hand_quantity??0;
  return {db,ledger,send,milk,supplier,stock,product};
}

test('Wrong database refused unchanged. New store reopens without schema conversion', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-version-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const old=path.join(dir,'old.sqlite'),fresh=path.join(dir,'new.sqlite');
  const v2=new DatabaseSync(old);
  v2.exec('PRAGMA user_version=2; CREATE TABLE sentinel(id INTEGER)');
  v2.close();
  const before=fs.readFileSync(old);
  assert.throws(()=>openStore(old),/fresh directory/);
  assert.deepEqual(fs.readFileSync(old),before);
  openStore(fresh).close();
  const store=openStore(fresh);
  assert.equal(store.prepare('pragma user_version').get().user_version,3);
  store.close();
});

test('Partial deliveries, matched invoices, retries and excess quantities', t=>{
  const {db,ledger,send,supplier,stock}=fixture(t);
  const order=send('order',{supplier,due:'2026-06-02',lines:[{offer:1,pack:12,revision:0,cases:10,loose:0}]}).id;
  send('place',{order});
  assert.equal(stock(),0);
  const delivery={operationId:'truck',order,reference:'1',date:'2026-06-02',lines:[{id:1,quantity:72}]};
  send('receive',delivery);
  send('receive',delivery);
  assert.equal(stock(),72);
  assert.equal(db.prepare('SELECT outstanding_quantity n FROM outstanding_orders').get().n,48);
  const f={kind:'invoice',name:'milk.csv',hash:'invoice',number:'001',supplier,date:delivery.date,
    matches:{1:1},rows:[{name:'Milk',barcode:'00123456789123',sku:'00123456789123',quantity:6,pack:12,cost:55000,extended:3300}]};
  ledger.post(f,1);
  assert.equal(stock(),72);
  assert.throws(()=>send('receive',{...delivery,operationId:'extra',reference:'2'}),/outstanding/);
  send('receive',{...delivery,operationId:'final',reference:'2',lines:[{id:1,quantity:48}]});
  assert.equal(stock(),120);
  assert.equal(db.prepare('SELECT status FROM purchase_orders').get().status,'received');
});

test('Two locations, a skipped line and shared POS sales reconcile exactly once',t=>{
  const {db,send,milk,stock,ledger,product}=fixture(t);
  const other=product('Other','111');
  send('adjust',{item:milk,change:20,reason:'opening',revision:0});
  send('map',{code:'702',group:'Shared',items:[milk,other]});
  for(const n of [1,2]) ledger.post({kind:'pos',hash:String(n),name:'test.ttx',date:'2026-06-0'+n,
    rows:[{code:'702',measure:'each',quantity:n*4,weight:0,revenue:0}]},1);
  const session=send('count',{items:[milk,other]}).id;
  const time=()=>db.prepare('SELECT counted_at t FROM count_entries WHERE id=1').get().t;
  for(const location of ['floor','back']) send('observe',{entry:1,location,quantity:7,version:time(),revision:1});
  const finalize={session,versions:{1:time()},allocations:[{change:1,lines:[{item:milk,quantity:4}]}]};
  send('finalize',finalize);
  assert.equal(stock(),14);
  assert.equal(db.prepare('SELECT quantity_change n FROM stock_movements WHERE count_entry_id=1').get().n,-2);
  assert.equal(db.prepare('SELECT observed_quantity n FROM count_entries WHERE item_id=?').get(other).n,null);
  assert.throws(()=>send('finalize',finalize),/closed/);
});

test('An intervening movement prevents a stale count overwriting stock', t=>{
  const {send,db,milk,stock}=fixture(t);
  const session=send('count',{items:[milk]}).id;
  send('observe',{entry:1,location:'all',quantity:0,version:null,revision:0});
  send('adjust',{item:milk,change:12,reason:'opening',revision:0});
  const version=db.prepare('select counted_at t from count_entries').get().t;
  assert.throws(()=>send('finalize',{session,versions:{1:version}}),/Stock changed/);
  assert.equal(stock(),12);
});

test('Preview, source archive, verified backup and restore to a fresh directory',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'igs-v3-recovery-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const {db,ledger,supplier}=fixture(t);
  const dir=path.join(root,'sources');
  const {imports}=require('../../backend/server/v3/imports');
  const {archive,restore}=require('../../backend/server/v3/backup');
  const upload=imports(db,ledger,dir);
  const text='Invoice_No,Invoice_Delivery_Date,Category,Item_UPC,Item_SKU,Pack,Size,Description,Qty_Shipped,Cust_Cost_Each,Cust_Cost_Extended\n12,06/01/2026,1,0077,EX,6,1 CT,Example,1,15,15';
  const file={name:'test.csv',supplier,receive:true,content:Buffer.from(text).toString('base64')};
  const preview=upload(file,1);
  assert.equal(db.prepare('SELECT count(*) n FROM import_batches').get().n,0);
  assert.deepEqual(fs.readdirSync(dir),[]);
  assert.throws(()=>upload({...file,receive:false,previewKey:preview.previewKey},1),/Preview/);
  upload({...file,previewKey:preview.previewKey},1);
  assert(upload({...file,name:'again.csv'},1).duplicate);
  const password='qa-backup-only';
  const bytes=await archive({db,dir},password);
  const target=path.join(root,'restored');
  assert.throws(()=>restore(bytes,'wrong-password',target),/password/);
  restore(bytes,password,target);
  assert.throws(()=>restore(bytes,password,target),/EEXIST/);
  const restored=openStore(path.join(target,'igs-inventory.sqlite'));
  assert.equal(restored.prepare('SELECT sum(quantity_change) n FROM stock_movements').get().n,6);
  restored.close();
  const source=fs.readdirSync(dir)[0];
  assert.deepEqual(fs.readFileSync(path.join(target,'imports',source)),fs.readFileSync(path.join(dir,source)));
});

test('Held receipt decisions are atomic, retain the supplier quantity and post once',t=>{
  const {db,ledger,send,stock,supplier}=fixture(t);
  const row={name:'Milk',barcode:'00123456789123',sku:'00123456789123',quantity:2,pack:12,cost:10000,extended:200};
  ledger.post({kind:'invoice',name:'held.csv',hash:'abc',number:'1',supplier,date:'2026-06-01',rows:[row]},1);
  assert.equal(stock(),0);
  const resolution={kind:'invoice',id:1,outcome:'post',quantity:24,reason:'Checked delivery'};
  send('resolve',resolution);
  assert.throws(()=>send('resolve',resolution),/resolved/);
  assert.equal(stock(),24);
  assert.equal(db.prepare('select purchase_quantity n from supplier_invoice_lines').get().n,2);
});

test('Cartons and packs share one balance and one set of counters per code',t=>{
  const {db,send,ledger}=fixture(t);
  const item=send('item',{name:'Packs',unit:'pack',code:'112'}).id;
  send('map',{item,code:'113',multiplier:10,packageName:'Carton'});
  send('adjust',{item,change:50,reason:'start',revision:0});
  for(const n of [1,2]) ledger.post({kind:'pos',name:'PLU',hash:String(n),date:'2026-06-0'+n,
    rows:['112','113'].map(code=>({code,measure:'each',quantity:n*(code==='112'?3:1),weight:0,revenue:0}))},1);
  assert.equal(db.prepare('SELECT on_hand_quantity n FROM stock_balances WHERE item_id=?').get(item).n,37);
});

test('Late register data requires review after counting. Acknowledgement never deducts twice',t=>{
  const {db,send,ledger,milk,stock}=fixture(t);
  const f=n=>({kind:'pos',name:'late.ttx',hash:'late'+n,date:'2020-01-0'+n,rows:[
    {code:'00123456789123',measure:'each',quantity:n,weight:0,revenue:0}]});
  ledger.post(f(1),1);
  const session=send('count',{items:[milk]}).id;
  send('observe',{entry:1,version:null,revision:0,location:'floor',quantity:10});
  send('finalize',{session,versions:{1:db.prepare('SELECT counted_at t FROM count_entries').get().t}});
  ledger.post(f(2),1);
  assert.equal(db.prepare('SELECT status FROM pos_changes').get().status,'review');
  send('resolve',{kind:'pos',id:1,outcome:'acknowledge',reason:'Already counted'});
  assert.equal(stock(),10);
});

test('Earliest expiry is depleted first, with immutable receipt quantities',t=>{
  const {db,send,milk,stock,supplier}=fixture(t);
  const order=send('order',{supplier,due:'2026-06-03',lines:[{offer:1,pack:12,cases:2,loose:0,revision:0}]}).id;
  send('place',{order});
  send('receive',{order,date:'2026-06-03',reference:'D1',lines:[
    {id:1,quantity:12,expiry:'2026-07-12'},{id:1,quantity:12,expiry:'2026-07-01'}]});
  send('adjust',{item:milk,change:-14,revision:2,reason:'test removal'});
  assert.equal(stock(),10);
  assert.deepEqual(db.prepare('SELECT * FROM stock_lots ORDER BY expiry_date').all()
    .map(r=>[r.received_quantity,r.remaining_quantity]),[[12,0],[12,10]]);
  assert.equal(db.prepare('SELECT sum(quantity) n FROM lot_allocations').get().n,14);
});

test('Office and phone use one ledger, with exact scans and stale count protection',t=>{
  const {db,send,milk,stock,supplier}=fixture(t);
  const {dashboard,inventory}=require('../../backend/server/v3/office');
  const department=send('department',{name:'Dairy',code:'D'}).id;
  send('details',{item:milk,previousName:'Milk',name:'Whole milk',department});
  assert.equal(inventory(db,{q:'milk',exact:'1'}).total,0);
  assert.equal(inventory(db,{q:'123456789123',exact:'1'}).items[0].id,milk);
  assert.equal(inventory(db,{q:'milk',supplier,department}).items[0].department,'Dairy');
  send('countItem',{item:milk,quantity:6,revision:0});
  assert.throws(()=>send('countItem',{item:milk,quantity:9,revision:0}),/Stock changed/);
  const revision=inventory(db,{}).items[0].revision;
  assert.throws(()=>send('discard',{item:milk,revision,change:-7,reason:'Expired'}),/available stock/);
  send('discard',{item:milk,revision,change:-2,reason:'Expired'});
  const fruit=send('item',{name:'Bananas',unit:'lb'}).id;
  send('adjust',{item:fruit,revision:0,change:1200,reason:'Opening'});
  send('discard',{item:fruit,revision:inventory(db,{q:'Bananas'}).items[0].revision,change:-375,reason:'Spoiled'});
  assert.equal(stock(),4);
  assert.deepEqual(dashboard(db).discarded,{weekUnits:2,weight:375});
  assert.equal(db.prepare('SELECT count(*) n FROM count_sessions WHERE finalized_at IS NOT NULL').get().n,1);
});

test('Weekly usage includes known waste and suppresses suggestions on stale counts', t=>{
  const {db,send,milk}=fixture(t);
  const {countHistory,analysis,enrich}=require('../../backend/server/v3/planning');
  const revision=()=>db.prepare('SELECT max(id) rev FROM stock_movements').get().rev;
  send('countItem',{item:milk,quantity:20,revision:0});
  send('discard',{item:milk,revision:revision(),change:-2,reason:'Expired'});
  send('countItem',{item:milk,quantity:14,revision:revision()});
  assert.equal(countHistory(db).get(milk).estimated_use,4);
  const [item]=analysis(db,{});
  assert.equal(item.wasted,2);
  assert.equal(item.closing,14);
  assert.equal(item.sold,0);
  const offer={item_id:milk,quantity:14,target_quantity:40,incoming:12,units_per_case:12};
  enrich(db,[offer]);
  assert.equal(offer.suggested,2);
  db.exec("UPDATE count_entries SET counted_at='2020-01-01T00:00:00.000Z'");
  enrich(db,[offer]);
  assert.equal(offer.suggested,null);
  assert.deepEqual(offer.warnings,['Count older than 7 days']);
});

test('A stale selection rolls back every decision in a batch and a late delivery cannot double count', t=>{
  const {db,ledger,send,stock,supplier,milk}=fixture(t);
  const row={name:'Milk',barcode:'00123456789123',sku:'00123456789123',quantity:2,pack:12,cost:10000,extended:200};
  for(const number of ['1','2'])ledger.post({kind:'invoice',name:number+'.csv',hash:number,number,supplier,date:'2020-06-01',rows:[row]},1);
  send('countItem',{item:milk,quantity:48,revision:0});
  const fields={kind:'invoice',reason:'Already included in count'};
  assert.throws(()=>send('resolve',{...fields,id:1,outcome:'post',quantity:24}),/later count/);
  assert.throws(()=>send('bulkReview',{...fields,ids:[1,999],outcome:'acknowledge'}),/unavailable/);
  assert.equal(db.prepare('SELECT count(*) n FROM review_decisions').get().n,0);
  send('bulkReview',{...fields,ids:[1,2],outcome:'acknowledge'});
  assert.equal(db.prepare('SELECT count(*) n FROM review_decisions').get().n,2);
  assert.equal(stock(),48);
});

test('All open supplier orders remain actionable beyond 100 orders and closed history pages independently',t=>{
  const {db,send,supplier,stock}=fixture(t);
  const {supplierOrders}=require('../../backend/server/v3/planning');
  const sheet=page=>supplierOrders(db,supplier,page);
  const draft=(incoming,revision=0)=>send('order',{supplier,due:'2027-01-01',
    lines:[{offer:1,pack:12,revision,incoming,cases:1,loose:0}]}).id;
  const placed=draft(0);
  send('place',{order:placed});
  const partial=draft(12);
  send('place',{order:partial});
  send('receive',{order:partial,reference:'first',date:'2027-01-01',lines:[{id:2,quantity:4}]});
  const pending=draft(20,1);
  const closed=[];
  for(let i=1;i<=101;i++){
    const order=draft(20,1);
    send('cancel',{order});
    closed.unshift(order);
    if([96,97,98].includes(i)){
      const {orders,history}=sheet(0);
      assert.equal(history.total+history.openCount,i+3);
      assert.deepEqual(orders.slice(0,3).map(o=>o.id),[pending,partial,placed]);
    }
  }
  const seen=[];
  for(let page=0;page<6;page++){
    const {orders,history}=sheet(page);
    assert.deepEqual(history,{page,pages:6,total:101,openCount:3});
    assert.deepEqual(orders.slice(0,3).map(o=>o.status),['draft','partial','placed']);
    assert.equal(orders[1].lines[0].outstanding_quantity,8);
    assert.equal(orders[2].lines[0].outstanding_quantity,12);
    seen.push(...orders.slice(3).map(o=>o.id));
  }
  assert.deepEqual(seen,closed);
  assert.equal(sheet(-1).history.page,0);
  assert.equal(sheet(999).history.page,5);
  assert.equal(supplierOrders(db,send('supplier',{name:'Other'}).id,1).orders.length,0);
  send('cancel',{order:placed});
  send('receive',{order:partial,reference:'last',date:'2027-01-01',lines:[{id:2,quantity:8}]});
  assert.equal(stock(),12);
  assert.equal(sheet().history.openCount,1);
  assert.equal(db.prepare('SELECT count(*) n FROM outstanding_orders').get().n,0);
});

test('Phone lookups return the same package sizes as count sessions for both barcodes and register codes',t=>{
  const {db,send,milk}=fixture(t);
  const {inventory,attachPackages}=require('../../backend/server/v3/office');
  send('map',{item:milk,code:'91045',multiplier:10,packageName:'Carton'});
  send('map',{item:milk,code:'91046',multiplier:40,packageName:'Case'});
  const entries=[{item_id:milk,id:200},{item_id:999,id:201}];
  attachPackages(db,entries);
  assert.deepEqual(entries[1].packages,[]);
  for(const q of ['91045','91046','00123456789123']){
    const {items}=inventory(db,{q,exact:'1',packages:'1'});
    assert.equal(items.length,1);
    assert.deepEqual(items[0].packages,entries[0].packages);
    assert.deepEqual(items[0].packages.map(p=>p.stock_units),[10,40]);
  }
});

test('Concurrent location edits require fresh observations and final review after any change',t=>{
  const {db,milk,send,stock}=fixture(t);
  const session=send('count',{items:[milk]}).id;
  const version=()=>db.prepare('SELECT counted_at t FROM count_entries').get().t;
  const observe=(location,quantity,stamp)=>send('observe',{entry:1,revision:0,location,quantity,version:stamp});
  observe('Floor',10,null);
  const first=version();
  assert.throws(()=>observe('Backroom',5,null),/Another count/);
  observe('Backroom',5,first);
  observe('floor',9,version());
  assert.throws(()=>send('finalize',{session,versions:{1:first}}),/latest/);
  assert.equal(stock(),0);
  send('finalize',{session,versions:{1:version()}});
  assert.equal(stock(),14);
  assert.throws(()=>observe('Floor',99,version()),/closed/);
});

test('A replay cannot change quantity or submit a second delivery under the same supplier reference',t=>{
  const {send,stock,supplier}=fixture(t);
  const order=send('order',{supplier,due:'2027-01-01',lines:[{offer:1,pack:12,cases:2,loose:0,revision:0}]}).id;
  send('place',{order});
  const delivery={order,date:'2027-01-01',reference:'DELIVERY',operationId:'original',lines:[{id:1,quantity:8}]};
  send('receive',delivery);
  assert.throws(()=>send('receive',{...delivery,lines:[{id:1,quantity:12}]}),/already used/);
  assert.throws(()=>send('receive',{...delivery,operationId:'other'}),/unique/i);
  assert.equal(stock(),8);
});

test('Malformed CSV and a preview invalidated by a second user cannot post or archive lines',t=>{
  const {db,ledger,supplier,milk,stock}=fixture(t);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'igs-bad-import-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const upload=require('../../backend/server/v3/imports').imports(db,ledger,root);
  const csv='Invoice_No,Invoice_Delivery_Date,Category,Item_UPC,Item_SKU,Pack,Size,Description,Qty_Shipped,Cust_Cost_Each,Cust_Cost_Extended\n01,06/01/2026,1,00123456789123,00123456789123,12,1 CT,Milk,1,15,15';
  const file=text=>({supplier,name:'example.csv',content:Buffer.from(text).toString('base64'),receive:true});
  assert.throws(()=>upload(file(csv.replace('Milk,1','Milk,invalid')),1),/format/);
  const preview=upload(file(csv),1);
  db.exec("INSERT INTO users(username,password_hash) VALUES('other','disabled')");
  actions(db)({action:'adjust',operationId:'elsewhere',item:milk,change:5,reason:'Other till',revision:0},2);
  assert.throws(()=>upload({...file(csv),previewKey:preview.previewKey},1),/Preview/);
  assert.deepEqual(fs.readdirSync(root),[]);
  assert.equal(stock(),5);
  assert.equal(db.prepare('SELECT count(*) n FROM import_batches').get().n,0);
});
