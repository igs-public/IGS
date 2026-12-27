'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('invoice HTTP flow prevents two-session duplicate receipts and exposes consistent downstream data', async t => {
  const f = await securityServer(t), first = await f.setup(), second = await f.login('admin','security-admin-password');
  const request = { action:'invoice', invoice:{invoiceNo:'HTTP-1',invoiceDate:'2026-10-01',deliveryDate:'2026-10-03',supplierName:'North'},
    rows:[{name:'Soup, Large',sku:'HTTP-SOUP',upc:'001234567890',qty:2,pack:6,costPerCase:12,dcSuggestedRetail:3,_department:'Dry'},
      {name:'Not shipped',sku:'HTTP-ZERO',upc:'009876543210',qty:0,pack:1,costPerCase:4}] };
  const results = await Promise.all([first,second].map((identity,i)=>f.request('/api/inventory-operations',{
    identity,method:'POST',body:{...request,operationId:'client-'+i}})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const saved = results.find(r=>r.status===200).body.data;
  assert.equal(saved.invoice.total_value,24); assert.equal(saved.invoice.zero_qty_count,1);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM inventory_documents').rows[0].n,1);
  const lines = await f.request(`/api/invoices/${saved.invoice.id}/lines`,{identity:second});
  assert.equal(lines.status,200); assert.equal(lines.body.lines.length,2);
  assert.equal(lines.body.lines[0].meta.pack,6); assert.equal(lines.body.lines[0].meta.department,'Dry');
  const inventory = await f.request('/api/items/inventory-page?q=HTTP-SOUP',{identity:second});
  assert.equal(inventory.body.data.items[0]._totalQty,12);
  const activity = await f.request('/api/reports/activity?type=invoice_in',{identity:second});
  assert.equal(activity.status,200); assert.equal(activity.body.summary.units_in,12);
  const reports = await f.request('/api/reports/list?kind=received',{identity:second});
  assert.equal(reports.status,200); assert.equal(reports.body.summary.units,12);
  const dashboard = await f.request('/api/dashboard/summary',{identity:second});
  assert.equal(dashboard.status,200);
  const changed = await f.request(`/api/invoices/${saved.invoice.id}`,{identity:first,method:'PUT',body:{supplier_name:'Renamed'}});
  assert.equal(changed.status,200); assert.equal(changed.body.data.supplier_name,'Renamed');
});

test('invoice permissions and a malformed middle row roll back all related writes over HTTP', async t => {
  const f = await securityServer(t), identity = await f.setup();
  const body={operationId:'invalid',action:'invoice',invoice:{invoiceNo:'BAD'},rows:[
    {name:'Valid',sku:'VALID',qty:1,pack:6,costPerCase:12},
    {name:'Invalid',sku:'INVALID',qty:1,pack:6,costPerCase:12,dcSuggestedRetail:'not-a-number'}]};
  assert.equal((await f.request('/api/inventory-operations',{identity,method:'POST',body})).status,400);
  for(const table of ['items','inventory_documents','inventory_document_lines','inventory_events','inventory_balances','inventory_operations']) {
    assert.equal(f.db.query(`SELECT COUNT(*) n FROM ${table}`).rows[0].n,0,table);
  }
  f.db.query("UPDATE users SET role='custom',permissions=$1 WHERE username='admin'",[JSON.stringify(['invoices.import'])]);
  assert.equal((await f.request('/api/inventory-operations',{identity,method:'POST',body:{...body,rows:[body.rows[0]]}})).status,403);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM inventory_documents').rows[0].n,0);
});

test('invoice snapshots survive sync backup restore', async t => {
  const f = await securityServer(t), identity=await f.setup();
  const response=await f.request('/api/sync/push',{identity,method:'POST',body:{clientId:'invoice-restore',ops:[
    {table:'inventory_documents',operation:'upsert',recordId:'restore-invoice',updatedAt:'2026-10-24T00:00:00Z',payload:{id:'restore-invoice',invoice_no:'RESTORE',site_id:'local-main-site'}},
    {table:'inventory_document_lines',operation:'upsert',recordId:'restore-line',updatedAt:'2026-10-24T00:00:00Z',payload:{id:'restore-line',invoice_id:'restore-invoice',qty_received:-2,unit_cost:12,meta:{pack:6,department:'Frozen',upc:'001234567890'}}},
  ]}});
  assert.equal(response.status,200,JSON.stringify(response.body));
  assert.equal(response.body.rejected?.length || 0,0,JSON.stringify(response.body));
  const line=f.db.query("SELECT * FROM inventory_document_lines WHERE id='restore-line'").rows[0];
  assert.equal(line.meta.pack,6);assert.equal(line.meta.department,'Frozen');assert.equal(line.qty_received*line.unit_cost,-24);
});

test('manual invoices select the specified item, protect duplicate receipts, and require receive permission over HTTP', async t => {
  const f = await securityServer(t), first = await f.setup(), second = await f.login('admin','security-admin-password');
  f.db.query("INSERT INTO suppliers(id,name) VALUES ('manual-supplier','Manual Supplier')");
  f.db.query("INSERT INTO items(id,name,sku,barcode,retail_price,cost_price) VALUES ('manual-item','Manual Item','MANUAL','12345',9,2),('other-item','Other Item','OTHER','12345',7,1)");
  const payload = { action:'invoice', invoice:{source:'manual',supplierId:'manual-supplier',supplierName:'Manual Supplier',invoiceNo:'MANUAL-HTTP',invoiceDate:'2026-10-01',deliveryDate:'2026-10-01'},
    rows:[{itemId:'manual-item',name:'Manual Item',sku:'MANUAL',upc:'12345',qty:2,pack:6,costPerCase:12}] };
  const attempts = await Promise.all([first,second].map((identity,index)=>f.request('/api/inventory-operations',{identity,method:'POST',body:{...payload,operationId:`manual-http-${index}`}})));
  assert.deepEqual(attempts.map(x=>x.status).sort(),[200,409]);
  const saved = attempts.find(x=>x.status===200).body.data;
  assert.equal(saved.invoice.total_value,24);
  assert.equal(f.db.query("SELECT quantity FROM inventory_balances WHERE item_id='manual-item'").rows[0].quantity,12);
  assert.equal(f.db.query("SELECT COUNT(*) n FROM inventory_balances WHERE item_id='other-item'").rows[0].n,0);
  assert.equal(f.db.query("SELECT retail_price FROM items WHERE id='manual-item'").rows[0].retail_price,9);
  f.db.query("UPDATE users SET role='custom',permissions=$1 WHERE username='admin'",[JSON.stringify(['invoices.import','items.edit'])]);
  const forbidden=await f.request('/api/inventory-operations',{identity:first,method:'POST',body:{...payload,operationId:'manual-forbidden',invoice:{...payload.invoice,invoiceNo:'MANUAL-NO-RECEIVE'}}});
  assert.equal(forbidden.status,403);
  assert.equal(f.db.query('SELECT COUNT(*) n FROM inventory_documents').rows[0].n,1);
});
