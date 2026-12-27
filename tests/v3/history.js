'use strict';
// Two years of synthetic weekly register intervals. No real files or store access.
const {openStore}=require('../../backend/server/v3/store');
const {createLedger}=require('../../backend/server/v3/ledger');
const {archive,restore}=require('../../backend/server/v3/backup');
const {analysis}=require('../../backend/server/v3/planning');
const {gzipSync}=require('node:zlib');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'igs-history-'));
const dir=path.join(root,'sources');
fs.mkdirSync(dir);
const db=openStore(path.join(root,'history.sqlite'));
const ledger=createLedger(db);
async function run(){
  const large=process.argv.includes('--large');
  const size=large?25000:2000, weeks=large?260:104;
  const active=large?4000:size;
  const rows=Array.from({length:size},(_,id)=>({code:String(100000000001+id),quantity:1,weight:0,revenue:150,measure:'each'}));
  const product=db.prepare("INSERT INTO items(name,stock_unit) VALUES (?,'each')");
  const barcode=db.prepare("INSERT INTO item_barcodes VALUES (?,?)");
  db.exec('BEGIN');
  for(const r of rows)barcode.run(r.code,product.run('Product '+r.code).lastInsertRowid);
  db.exec('COMMIT');
  for(let week=0;week<=weeks;week++){
    const date=new Date(Date.UTC(2024,0,1+week*7)).toISOString().slice(0,10);
    // Rotate active lines while retaining cumulative counters for missed weeks.
    const batch=week===0?rows:Array.from({length:active},(_,i)=>rows[((week-1)*active+i)%size]);
    for(const row of batch){row.quantity++;row.revenue+=150;}
    const source=Buffer.from(JSON.stringify(batch));
    const hash=createHash('sha256').update(source).digest('hex');
    fs.writeFileSync(path.join(dir,hash+'.gz'),gzipSync(source));
    ledger.post({kind:'pos',hash,date,name:date+'.ttx',rows:batch});
  }
  const start=performance.now();
  const result=analysis(db,{});
  assert.equal(result.length,size);
  for(const r of result){
    const expected=Math.floor((weeks*active+size-r.id)/size);
    assert(r.sold===expected&&r.closing===-expected&&r.adjusted===0);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM stock_movements').get().n,weeks*active);
  const reportMs=Math.round(performance.now()-start);
  const password=randomUUID();
  const bytes=await archive({db,dir},password);
  restore(bytes,password,path.join(root,'restored'));
  const copy=openStore(path.join(root,'restored/igs-inventory.sqlite'));
  try{assert.deepEqual(analysis(copy,{}),result);}finally{copy.close();}
  console.log({weeks,items:size,movements:weeks*active,reportMs,backupBytes:bytes.length});
}
run().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
