'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openStore}=require('../../backend/server/v3/store');
const {createLedger}=require('../../backend/server/v3/ledger');
const {actions}=require('../../backend/server/v3/actions');
const {analysis}=require('../../backend/server/v3/planning');

function store(t){
  const db=openStore(':memory:');
  t.after(()=>db.close());
  db.exec("INSERT INTO users(username,password_hash) VALUES('clerk','disabled')");
  const execute=actions(db),ledger=createLedger(db);
  let seq=0;
  const send=(action,data)=>execute({operationId:'sale-'+ ++seq,action,...data},1);
  const supplier=send('supplier',{name:'Grocery'}).id;
  const invoice=(number,date,rows)=>ledger.post({supplier,number,date,rows,kind:'invoice',name:'receipt.csv',
    hash:'invoice-'+ ++seq,receive:true},1);
  return {db,ledger,send,invoice};
}
const line={name:'Packs',barcode:'00123456789012',sku:'P1',pack:10,quantity:3,cost:10000,extended:300};

test('365 trading days reconcile against independent pack and weight totals, including missing reports',t=>{
  const {db,send,invoice,ledger}=store(t);
  const packs=send('item',{name:'Packs',barcode:line.barcode,unit:'pack',code:'112'}).id;
  send('map',{item:packs,code:'113',multiplier:10,packageName:'Carton'});
  const produce=send('item',{name:'Bananas',unit:'lb',code:'701'}).id;
  const balance=db.prepare('SELECT * FROM stock_balances WHERE item_id=?');
  const change=(item,amount,waste=false)=>send(waste?'discard':'adjust',{item,change:amount,
    revision:balance.get(item)?.revision??0,reason:waste?'Spoiled':'Delivery weighed'});
  let singles=0,cartons=0,weight=0,received=0,weighed=0,waste=0,correction=0;
  // Future register dates keep the simulated sales after the wall-clock counts.
  const date=day=>new Date(Date.UTC(2098,11,31+day)).toISOString().slice(0,10);
  const report=day=>ledger.post({kind:'pos',hash:'pos-'+day,date:date(day),name:'register.ttx',
    rows:[['112',singles,0],['113',cartons,0],['701',day,weight]].map(([code,quantity,w])=>
      ({code,quantity,weight:w,measure:code==='701'?'lb':'each',revenue:day*100}))},1);
  report(0);
  for(let day=1;day<=365;day++){
    if(day%7===1){
      invoice(String(day),date(day),[line]);
      received+=30;
      change(produce,12500);
      weighed+=12500;
    }
    singles+=day%4;
    if(day%7===0)cartons++;
    weight+=1000+day%137;
    if(day%9===0){change(produce,-375,true);waste+=375;}
    if(day>=90&&day<97)continue;
    report(day);
    if(day%28===0){
      correction--;
      send('countItem',{item:packs,revision:balance.get(packs).revision,
        quantity:received-singles-cartons*10+correction});
    }
    assert.equal(balance.get(packs).on_hand_quantity,received-singles-cartons*10+correction,'packs day '+day);
    assert.equal(balance.get(produce).on_hand_quantity,weighed-weight-waste,'weight day '+day);
  }
  const rows=analysis(db,{});
  for(const [item,receipts,sold,wasted,adjusted] of [[packs,received,singles+cartons*10,0,correction],[produce,0,weight,waste,weighed]]){
    const r=rows.find(row=>row.id===item);
    assert.deepEqual([r.received,r.sold,r.wasted,r.adjusted,r.closing],
      [receipts,sold,wasted,adjusted,receipts-sold-wasted+adjusted]);
  }
});

test('Changed invoice, case size, conflicting SKU, return and out-of-order report never silently rewrite stock',t=>{
  const {db,invoice,ledger,send}=store(t);
  const date='2026-01-02';
  invoice('001',date,[line]);
  assert.throws(()=>invoice('001',date,[{...line,quantity:9}]),/unique/i);
  invoice('002',date,[{...line,pack:20},{...line,barcode:'99887766'},{...line,quantity:-1}]);
  const holds=db.prepare('SELECT id,review_reason FROM supplier_invoice_lines WHERE review_reason IS NOT NULL ORDER BY id').all();
  assert.deepEqual(holds.map(h=>h.review_reason),['case size changed','supplier SKU conflict','confirm physical return']);
  const total=()=>db.prepare('SELECT sum(quantity_change) n FROM stock_movements').get().n;
  assert.equal(total(),30);
  send('resolve',{kind:'invoice',id:holds[2].id,outcome:'post',quantity:10,reason:'One case returned'});
  assert.equal(total(),20);
  const report={kind:'pos',date,name:'day.ttx',hash:'new',rows:[{code:'123',measure:'each',quantity:1,weight:0,revenue:100}]};
  ledger.post(report);
  for(const d of ['2026-01-01',date])assert.throws(()=>ledger.post({...report,date:d,hash:d}),/out of order/);
  assert.equal(total(),20);
  assert.equal(db.prepare('SELECT count(*) n FROM import_batches').get().n,3);
});
