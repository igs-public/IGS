'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {openStore}=require('../../backend/server/v3/store');
const {createLedger}=require('../../backend/server/v3/ledger');
const {actions}=require('../../backend/server/v3/actions');
const {archive,restore}=require('../../backend/server/v3/backup');

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'igs-crash-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'test.sqlite');
  const db=openStore(file);
  db.exec("INSERT INTO users(username,password_hash) VALUES('tester','disabled'); INSERT INTO suppliers(id,name) VALUES('a','Dairy')");
  actions(db)({action:'item',operationId:'one',name:'Milk',unit:'each',barcode:'111'},1);
  actions(db)({action:'adjust',operationId:'two',item:1,change:9,revision:0,reason:'Opening'},1);
  db.close();
  return {file,root};
}
function verify(db){
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal(db.prepare('SELECT on_hand_quantity FROM stock_balances').get().on_hand_quantity,9);
  for(const table of ['import_batches','supplier_invoices','goods_receipts','count_sessions','count_entries'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0,table);
  assert.equal(db.prepare('SELECT count(*) n FROM operation_receipts').get().n,2);
}
const invoice={kind:'invoice',supplier:'a',name:'milk.csv',number:'123',date:'2026-01-01',hash:'test',receive:true,
  rows:[{name:'Milk',barcode:'111',sku:'1',pack:12,quantity:1,cost:10000,extended:100}]};
const count={operationId:'count',action:'countItem',item:1,quantity:12,revision:1};
for(const operation of ['invoice','count']){
  test('Recover and retry after abrupt process death inside '+operation+' posting',t=>{
    const {file}=fixture(t);
    // A trigger gives a deterministic crash point inside the real write transaction.
    const child=spawnSync(process.execPath,['-e',`
      const db=require('./store').openStore(process.argv[1]);
      db.function('stop_here',()=>process.kill(process.pid,'SIGKILL'));
      db.exec('CREATE TEMP TRIGGER stop_write AFTER INSERT ON stock_movements BEGIN SELECT stop_here(); END');
      const input=JSON.parse(process.argv[2]);
      if(input.kind)require('./ledger').createLedger(db).post(input,1);
      else require('./actions').actions(db)(input,1);
    `,file,JSON.stringify(operation==='invoice'?invoice:count)],{cwd:path.resolve(__dirname,'../../backend/server/v3'),encoding:'utf8',timeout:10000});
    assert.equal(child.signal,'SIGKILL',child.stderr);
    const db=openStore(file);
    try{
      verify(db);
      const post=operation==='invoice'?()=>createLedger(db).post(invoice,1):()=>actions(db)(count,1);
      post();post();
      assert.equal(db.prepare('SELECT count(*) n FROM stock_movements').get().n,2);
      assert.equal(db.prepare('SELECT on_hand_quantity FROM stock_balances').get().on_hand_quantity,operation==='invoice'?21:12);
    }finally{db.close();}
  });
}

test('A full database rolls back a count and accepts its retry after space is freed',t=>{
  const {file}=fixture(t);
  const db=openStore(file);
  try{
    db.exec(`CREATE TABLE pressure(data BLOB);
      CREATE TEMP TRIGGER pressure_on_count AFTER INSERT ON stock_movements
      BEGIN INSERT INTO pressure VALUES(zeroblob(1048576)); END;`);
    const pages=db.prepare('PRAGMA page_count').get().page_count;
    db.exec('PRAGMA max_page_count='+pages);
    const execute=actions(db);
    assert.throws(()=>execute(count,1),{code:'ERR_SQLITE_ERROR',errcode:13});
    assert.equal(db.isTransaction,false);
    verify(db);
    db.exec('DROP TRIGGER pressure_on_count; PRAGMA max_page_count=100000');
    execute(count,1);
    assert.equal(db.prepare('SELECT on_hand_quantity FROM stock_balances').get().on_hand_quantity,12);
    assert.equal(db.prepare('SELECT count(*) n FROM stock_movements').get().n,2);
  }finally{db.close();}
});

test('SQLite storage exhaustion during an invoice leaves no partial records',t=>{
  const {file}=fixture(t);
  const db=openStore(file);
  try{
    const pages=db.prepare('PRAGMA page_count').get().page_count;
    db.exec('PRAGMA max_page_count='+pages);
    const rows=[...invoice.rows,{...invoice.rows[0],sku:'2',barcode:'222',name:'x'.repeat(65536)}];
    assert.throws(()=>createLedger(db).post({...invoice,rows},1),{code:'ERR_SQLITE_ERROR',errcode:13});
    assert.equal(db.isTransaction,false);
    assert.equal(db.prepare('SELECT count(*) n FROM items').get().n,1);
    verify(db);
  }finally{db.close();}
  const copy=openStore(file);
  try{verify(copy);}finally{copy.close();}
});

test('A truncated or damaged next backup leaves the last verified archive usable',async t=>{
  const {file,root}=fixture(t);
  const db=openStore(file),password=randomUUID();
  try{
    const data=await archive({db,dir:root},password);
    const previous=path.join(root,'safe.igsbackup');
    fs.writeFileSync(previous,data);
    const broken=Buffer.from(data);
    broken[broken.length-1]^=1;
    for(const bytes of [data.subarray(0,Math.floor(data.length/2)),broken]){
      const dest=path.join(root,'bad');
      assert.throws(()=>restore(bytes,password,dest));
      assert.equal(fs.existsSync(dest),false);
    }
    restore(fs.readFileSync(previous),password,path.join(root,'good'));
    const restored=openStore(path.join(root,'good','igs-inventory.sqlite'));
    try{verify(restored);}finally{restored.close();}
  }finally{db.close();}
});

test('Interrupting the daily backup before rename preserves the previous archive',async t=>{
  const {root,file}=fixture(t);
  const db=openStore(file),password=randomUUID();
  const old=path.join(root,'v3-1600000000000.igsbackup');
  try{fs.writeFileSync(old,await archive({db,dir:root},password));}finally{db.close();}
  const child=spawnSync(process.execPath,['-e',`
    const fs=require('node:fs');
    const db=require('./store').openStore(process.argv[1]);
    const rename=fs.renameSync;
    fs.renameSync=(from,to)=>{
      if(from.endsWith('.igsbackup.partial'))process.kill(process.pid,'SIGKILL');
      return rename(from,to);
    };
    require('./backup').schedule({db,dir:process.argv[2]},process.argv[2],process.env.TEST_KEY);
  `,file,root],{env:{...process.env,TEST_KEY:password},cwd:path.resolve(__dirname,'../../backend/server/v3'),encoding:'utf8',timeout:15000});
  assert.equal(child.signal,'SIGKILL',child.stderr);
  const files=fs.readdirSync(root);
  assert.equal(files.filter(name=>name.endsWith('.igsbackup.partial')).length,1);
  assert.deepEqual(files.filter(name=>name.endsWith('.igsbackup')),[path.basename(old)]);
  restore(fs.readFileSync(old),password,path.join(root,'restored'));
  const copy=openStore(path.join(root,'restored','igs-inventory.sqlite'));
  try{verify(copy);}finally{copy.close();}
});

test('daily backups rotate after publication, skip repeats and preserve manual backups',async t=>{
  const {dailyBackup}=require('../../backend/server/v3/backup');
  const {root,file}=fixture(t), db=openStore(file), password=randomUUID();
  t.after(()=>db.close());
  const day=86400000, start=1700000000000;
  const run=now=>dailyBackup({db,dir:root},root,password,now);
  const manual=path.join(root,'manual-1.igsbackup');
  fs.writeFileSync(manual,'untouched');
  for(let i=0;i<8;i++) await run(start+i*day);
  await run(start+7*day+1000);
  const names=fs.readdirSync(root).filter(n=>n.startsWith('v3-')).sort();
  assert.deepEqual(names,Array.from({length:7},(_,i)=>'v3-'+(start+(i+1)*day)+'.igsbackup'));
  assert.equal(fs.readFileSync(manual,'utf8'),'untouched');
  restore(fs.readFileSync(path.join(root,names.at(-1))),password,path.join(root,'latest'));
  const copy=openStore(path.join(root,'latest','igs-inventory.sqlite'));
  try{verify(copy);}finally{copy.close();}
});

test('failed workspace upgrade rolls back and retry keeps inventory and indexed lookups',t=>{
  const {file}=fixture(t);
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(file);
  db.exec('DROP TABLE item_images; CREATE INDEX offers_by_item ON supplier_items(item_id); CREATE INDEX invoice_history ON supplier_invoice_lines(invoice_id,line_number)');
  db.close();
  const original=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(name,...args)=>{
    const contents=original(name,...args);
    return String(name).endsWith('workspace.sql')?contents+'\nINVALID SQL;':contents;
  });
  assert.throws(()=>openStore(file),/syntax error/);
  t.mock.restoreAll();
  const old=new DatabaseSync(file);
  verify(old);
  assert.equal(old.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='item_images'").get().n,0);
  old.close();
  const next=openStore(file);
  try{
    verify(next);
    assert.equal(next.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('offers_by_item','invoice_history')").get().n,0);
    for(const query of ['SELECT * FROM supplier_items WHERE item_id=1',
      'SELECT * FROM supplier_invoice_lines WHERE invoice_id=1 ORDER BY line_number']){
      const plan=next.prepare('EXPLAIN QUERY PLAN '+query).all().map(r=>r.detail).join(' ');
      assert.match(plan,/SEARCH .*INDEX/);
      assert.doesNotMatch(plan,/TEMP B-TREE/);
    }
  }finally{next.close();}
});

test('report dates reject normalized February overflow and accept leap days',()=>{
  const {validDate}=require('../../backend/server/v3/date');
  assert(validDate('2024-02-29'));
  assert(!validDate('2026-02-29'));
  assert.throws(()=>require('../../backend/server/v3/planning').analysis(null,{start:'2026-02-30'}),/valid date range/);
});
