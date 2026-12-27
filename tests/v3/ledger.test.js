'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTrial } = require('./ledger');

function fixture(t) {
  const {db, post, countersAt} = createTrial();
  t.after(() => db.close());
  return {post, countersAt, values: query => db.prepare(query).all().map(row => Object.values(row))};
}
const barcode = '00007025327143';
const code = barcode.padStart(20,'0');
function invoice() {
  return {kind:'invoice', name:'file.csv', hash:'a', supplier:'A', number:'123', date:'2026-05-01',
    rows:[{barcode, name:'Creamy', sku:'ABC', quantity:2, pack:12, cost:50000, extended:1000}]};
}
function report(day, ...rows) {
  return {kind:'pos', name:'file.ttx', hash:String(day), date:'2026-06-0'+day, rows};
}
function counter(code, quantity, weight = 0) {
  return {code, measure:code === '701' ? 'lb' : 'each', quantity, weight, revenue:0};
}

test('Exact barcodes survive shared prefixes and reused supplier SKUs', t => {
  const {post,values} = fixture(t);
  const f = invoice();
  f.rows.push({...f.rows[0], name:'Crunchy', barcode:'00007025327144', quantity:1});
  post(f);
  assert.deepEqual(values('SELECT count(distinct item_id) FROM supplier_invoice_lines'),[[2]]);
  assert.equal(post({...f,name:'renamed.csv'}),false);
  assert.throws(() => post({...f,hash:'different'}),/UNIQUE/);
  assert.deepEqual(values('SELECT count(*) FROM import_batches'),[[1]]);
});

test('First report, unchanged rows and missing codes preserve the baseline', t => {
  const {post,values} = fixture(t);
  post(invoice());
  post(report(1,counter(code,50)));
  post(report(2,counter(code,50)));
  post(report(3,counter('702',0)));
  assert.deepEqual(values('SELECT count(*) FROM pos_changes'),[[0]]);
  post(report(4,counter(code,53)));
  assert.deepEqual(values('SELECT on_hand_quantity FROM stock_balances'),[[21]]);
  assert.throws(() => post({...report(2,counter(code,51)),hash:'late'}),/out of order/);
});

test('Pounds use weight differences. Generic codes remain pending', t => {
  const {post,values} = fixture(t);
  post(report(1,counter('701',100,10125),counter('702',50)));
  post(report(2,counter('701',106,12375),counter('702',85)));
  assert.deepEqual(values('SELECT quantity_change FROM stock_movements'),[[-2250]]);
  assert.deepEqual(values("SELECT quantity_change FROM pos_changes WHERE status='group'"),[[35]]);
});

test('Resets and new counters require review. Unknown codes create no items', t => {
  const {post,values} = fixture(t);
  post(invoice());
  post(report(1,counter(code,20),counter('99',1)));
  post(report(2,counter(code,2),counter('99',3),counter('88',5)));
  assert.deepEqual(values('SELECT status FROM pos_changes ORDER BY id'),[['reset'],['unmatched'],['new_code']]);
  assert.deepEqual(values('SELECT count(*) FROM items'),[[2]]);
  assert.deepEqual(values('SELECT on_hand_quantity FROM stock_balances'),[[24]]);
});

test('Duplicate counter rolls back the whole report, including stock', t => {
  const {post,values} = fixture(t);
  post(invoice());
  post(report(1,counter(code,1)));
  assert.throws(() => post(report(2,counter(code,2),counter(code,3))),/Duplicate/);
  assert.deepEqual(values('SELECT quantity FROM pos_counters'),[[1]]);
  post(report(2,counter(code,3)));
  assert.deepEqual(values('SELECT on_hand_quantity FROM stock_balances'),[[22]]);
});

test('Unconfirmed carton sizes hold both receipt and sale', t => {
  const {post,values} = fixture(t);
  const f = invoice();
  f.rows[0].review = 'carton size';
  post(f);
  post(report(1,counter(code,0)));
  post(report(2,counter(code,1)));
  assert.deepEqual(values('SELECT status FROM pos_changes'),[['review']]);
  assert.deepEqual(values('SELECT count(*) FROM stock_movements'),[[0]]);
});

test('Reconstruction reverses resets and excludes later codes even with zero counters', t => {
  const {post,countersAt} = fixture(t);
  const before = {...counter(code,20), revenue:3400};
  post(report(1,before));
  post(report(2,counter('123',0)));
  post(report(3,counter(code,2)));
  assert.deepEqual(countersAt('2026-06-01').map(r => ({...r})),[before]);
  assert.equal(countersAt('2026-06-02').length,2);
  assert.equal(countersAt('2026-06-03').find(r => r.code === code).quantity,2);
});
