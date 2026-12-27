'use strict';
// Synthetic files at both supported row limits. Never touch a deployment.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'igs-import-'));
const db=require('../../backend/server/v3/store').openStore(path.join(root,'store.sqlite'));
const ledger=require('../../backend/server/v3/ledger').createLedger(db);
const load=require('../../backend/server/v3/imports').imports(db,ledger,root);
function exercise(name,header,size,row){
  const start=performance.now();
  const text=[header,...Array.from({length:size},(_,i)=>row(i))].join('\n');
  const input={name,content:Buffer.from(text).toString('base64'),supplier:'A',receive:true};
  const preview=load(input,1);
  assert.equal(preview.rows,size);
  load({...input,previewKey:preview.previewKey},1);
  assert.equal(load(input,1).duplicate,true);
  assert.throws(()=>load({...input,content:Buffer.from(text+'\n'+row(size)).toString('base64')},1),/Check the report/);
  console.log(name,size,Math.round(performance.now()-start),'ms, peak RSS',Math.round(process.resourceUsage().maxRSS/1024),'MiB');
}
try{
  db.exec("INSERT INTO users(username,password_hash) VALUES('test','disabled'); INSERT INTO suppliers(id,name) VALUES('A','Test')");
  exercise('test.csv','Invoice_No,Invoice_Delivery_Date,Category,Item_UPC,Item_SKU,Pack,Size,Description,Qty_Shipped,Cust_Cost_Each,Cust_Cost_Extended',
    10000,i=>'12,06/01/2026,1,'+(100000000001+i)+',SKU'+i+',6,1 CT,Item '+i+',1,15,15');
  exercise('test.ttx','"PLU Movement Report"\n"Printed On"\t06/02/2026\n"Quantity"\t"Weight"\t"Revenue"',
    50000,i=>['',String(100000000001+i),'','Unit','','','','','',1,0,15].join('\t'));
  for(const [table,count] of [['supplier_invoice_lines',10000],['pos_counters',50000],['import_batches',2]])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,count);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
}finally{db.close();fs.rmSync(root,{recursive:true,force:true});}
