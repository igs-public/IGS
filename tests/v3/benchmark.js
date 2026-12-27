'use strict';

// Local measurement only. Private inputs are read-only.
const fs = require('node:fs');
const inputs = require('./fixtures').fixtures();
const assert = require('node:assert/strict');
const { gzipSync, gunzipSync } = require('node:zlib');
const { createTrial } = require('./ledger');
const {parseFile} = require('../../backend/server/v3/parser');
const {db,post,countersAt} = createTrial({weightCode:inputs.weightCode ?? null, groupCode:inputs.groupCode ?? null});
const query = statement => db.prepare(statement).all();
const sizes = () => query('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size')[0].bytes;
let archiveBytes = 0;
try {
  const files = [];
  for (const {name, filename, cartons} of inputs.files) {
    const bytes = fs.readFileSync(filename);
    const compressed = gzipSync(bytes,{level:9});
    assert(gunzipSync(compressed).equals(bytes));
    archiveBytes += compressed.length;
    files.push(parseFile(bytes,name,'Fixture supplier',cartons));
  }
  // Build the invoice catalogue before resolving historical register codes.
  files.sort((a,b) => a.kind.localeCompare(b.kind) || a.date.localeCompare(b.date));
  for (const file of files) {
    assert(post(file));
    assert.equal(post(file),false);
  }
  let compared = 0;
  const expected = new Map();
  for (const file of files.filter(f => f.kind === 'pos')) {
    for (const row of file.rows) expected.set(row.code + '/' + row.measure, row);
    const actual = countersAt(file.date);
    assert.equal(actual.length, expected.size);
    for (const row of actual) {
      const key = row.code + '/' + row.measure;
      assert.deepEqual({...row},expected.get(key));
      compared++;
    }
  }
  console.log('Verified historical counters', compared);
  const tableCounts = {};
  for (const {name} of query("SELECT name FROM sqlite_schema WHERE type='table'")) {
    tableCounts[name] = query('SELECT count(*) AS n FROM '+name)[0].n;
  }
  console.log({bytes:sizes(), archiveBytes,tableCounts});
  console.table(query(`SELECT status, count(*) AS changes,
    sum(CASE WHEN measure='each' THEN quantity_change ELSE 0 END) AS units,
    sum(weight_change_milli_lb) AS milli_lb FROM pos_changes
    JOIN pos_counters ON counter_id=pos_counters.id GROUP BY status`));
  const check = (sql,expected) => assert.equal(db.prepare(sql).get().n,expected);
  inputs.verify('invoices', tableCounts.supplier_invoices);
  inputs.verify('invoiceLines', tableCounts.supplier_invoice_lines);
  inputs.verify('barcodes', tableCounts.item_barcodes);
  inputs.verify('reports', tableCounts.pos_reports);
  inputs.verify('units', db.prepare(`SELECT sum(quantity_change) n FROM pos_changes JOIN pos_counters c ON c.id=counter_id
    WHERE measure='each'`).get().n);
  check(`SELECT count(*) n FROM pos_changes p JOIN pos_counters c ON c.id=p.counter_id
    LEFT JOIN stock_movements m ON m.pos_change_id=p.id
    WHERE (p.status='posted') <> (m.id IS NOT NULL)
       OR m.quantity_change <> -CASE WHEN c.measure='lb' THEN p.weight_change_milli_lb ELSE p.quantity_change END`,0);
  check(`SELECT count(*) n FROM supplier_invoice_lines l LEFT JOIN invoice_receipt_matches x ON x.invoice_line_id=l.id LEFT JOIN stock_movements m ON m.receipt_line_id=x.receipt_line_id
    WHERE (l.purchase_quantity<>0 AND l.review_reason IS NULL) <> (m.id IS NOT NULL)
       OR m.quantity_change <> l.purchase_quantity*l.units_per_case`,0);
  inputs.verify('cartonReviews', db.prepare("SELECT count(*) n FROM supplier_invoice_lines WHERE review_reason LIKE '%confirm carton conversion%'").get().n);
  inputs.verify('weight', db.prepare("SELECT sum(weight_change_milli_lb) n FROM pos_changes JOIN pos_counters c ON c.id=counter_id WHERE ltrim(pos_code,'0')=?").get(inputs.weightCode ?? null).n);
  inputs.verify('groupUnits', db.prepare("SELECT sum(quantity_change) n FROM pos_changes WHERE status='group'").get().n);
  check("SELECT count(*) n FROM supplier_invoice_lines l JOIN item_barcodes b ON l.barcode=b.barcode WHERE l.item_id<>b.item_id",0);
  check('SELECT count(*) n FROM pragma_foreign_key_check',0);
  assert.equal(query('PRAGMA integrity_check')[0].integrity_check,'ok');
} finally {
  db.close();
}
