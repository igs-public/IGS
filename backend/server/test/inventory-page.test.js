'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

async function fixture(t) {
  const f = await securityServer(t);
  const identity = await f.setup();
  const page = async (params = {}, status = 200) => {
    const response = await f.request('/api/items/inventory-page?' + new URLSearchParams({ includeMeta: '1', ...params }), { identity });
    assert.equal(response.status, status, JSON.stringify(response.body));
    return response.body.data;
  };
  return { ...f, identity, page };
}

test('Inventory computes site balances, historical expiry and latest eligible placement before filtering', async t => {
  const f = await fixture(t), db = f.db;
  db.query("INSERT INTO sites(id,company_id,name) VALUES ('foreign','local-company','Foreign')");
  db.query("INSERT INTO departments(id,code,name) VALUES ('d','01','Food')");
  db.query("INSERT INTO departments(id,code,name,parent_id) VALUES ('sub','02','Fresh','d')");
  db.query("INSERT INTO suppliers(id,name) VALUES ('s','Current name')");
  for (const [id,name,supplier,supplierId] of [['zero','Alpha','Legacy','s'],['high','Beta','Same',null],['none','Gamma','Orphan',null]]) {
    db.query('INSERT INTO items(id,name,sku,department_id,subdepartment_id,supplier,supplier_id,low_stock_threshold) VALUES ($1,$2,$1,\'d\',\'sub\',$3,$4,2)',[id,name,supplier,supplierId]);
  }
  db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('zero','local-main-site',0),('high','local-main-site',20),('zero','foreign',999)");
  db.query("INSERT INTO inventory_lots(id,item_id,site_id,open_qty,remaining,expiry_date) VALUES ('depleted','zero','local-main-site',3,0,'2020-01-01'),('active','zero','local-main-site',10,10,'2030-01-01'),('foreignlot','zero','foreign',4,4,'2010-01-01')");
  db.query("INSERT INTO locations(id,name,label,zone,site_id) VALUES ('old','Old','Old','Dry','local-main-site'),('new','New','New','Cold','local-main-site'),('foreignloc','Foreign','Foreign','Foreign','foreign')");
  db.query("INSERT INTO item_locations(id,item_id,location_id,updated_at,level_index) VALUES ('a','zero','old','2026-01-01',2),('z','zero','new','2026-01-01',0),('foreign','zero','foreignloc','2027-01-01',9)");
  db.query("UPDATE items SET updated_at='2026-01-01'");
  const p = await f.page({zone:'Cold',departmentId:'d',subdepartmentId:'sub',supplier:'Current name',supplierId:'s',lowStock:'1'});
  assert.equal(p.total,1);
  assert.equal(p.lowStockCount,2);
  assert.equal(p.items[0]._totalQty,0,'zero balance wins over positive lots');
  assert.equal(p.items[0]._nearestExpiry,'2020-01-01','preserve historical depleted expiry');
  const current = await f.page({ activeExpiry: '1', sort: '_nearestExpiry', q: 'Alpha' });
  assert.equal(current.items[0]._nearestExpiry, '2030-01-01');
  assert.equal(current.total, 1);
  assert.ok(!Object.hasOwn(current.items[0], '_matchCount'));
  assert.equal((await f.page({ q: 'no-such-thing' })).total, 0);
  await f.page({ activeExpiry: 'bad' }, 400);
  assert.equal(p.items[0]._departmentLabel,'01 - Food / 02 - Fresh');
  assert.equal(p.items[0].department_name,'Food');
  assert.equal(p.items[0].subdepartment_name,'Fresh');
  assert.equal(p.items[0].location_id,'new');
  assert.equal(p.items[0].location_level_index,0);
  assert.equal((await f.page({zone:'Dry'})).total,0,'not any historical placement');
  assert.equal((await f.page({supplier:'Same'})).items[0].id,'high');
  assert.equal((await f.page({departmentId:"d' OR 1=1--"})).total,0);
  assert.equal((await f.page({q:'01 - Food / 02'})).total,3);
  assert.deepEqual((await f.page({sort:'_totalQty',dir:'desc'})).items.map(i=>i.id),['high','zero','none']);
  assert.equal((await f.page({sort:'_nearestExpiry'})).items[2].id,'zero','null expiry sorts as empty');
  assert.ok(p.supplierNames.includes('Orphan'));
});

test('Inventory search matches production barcode variants including UPC-E and literal wildcard text', async t => {
  const f = await fixture(t);
  const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
  const ctx = vm.createContext({window:{}});
  const utils = fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/utils-dom.js'),'utf8');
  vm.runInContext(utils.slice(utils.indexOf('window.IGSBarcode =')),ctx);
  const bc = ctx.window.IGSBarcode;
  const codes = ['001234567890','04252614','ABC-123','00012345678905','12345678901234'];
  f.db.runBatch('INSERT INTO items(id,name,sku,barcode) VALUES ($1,$2,$3,$4)',codes.map((code,n)=>['b'+n,'Barcode '+n,'not-a-match-'+n,code]));
  const queries = [...codes,...codes.flatMap(code=>Array.from(bc.variants(code))), '042100005264','%','_'];
  for (const q of queries) {
    const expected = codes.map((code,n)=>({code,n})).filter(({code})=>code.toLowerCase().includes(q.toLowerCase()) || bc.matches(code,q)).map(({n})=>'b'+n).sort();
    const actual = (await f.page({q})).items.map(i=>i.id).sort();
    assert.deepEqual(actual,expected,q);
  }
});

test('Inventory case-insensitive search and ordering retain JavaScript Unicode semantics', async t => {
  const f=await fixture(t);
  f.db.query("INSERT INTO items(id,name,sku) VALUES ('unicode','CAFÉ','UNICODE')");
  assert.equal((await f.page({q:'café'})).total,1);
});

test('Inventory text pages preserve lowercase UTF-16 order across supplementary/high-BMP values and stable ties', async t => {
  const f = await fixture(t);
  const values = ['😀','Ａ','𐀀','\uE000','A','a','İ','i\u0307'];
  const rows = Array.from({length:24}, (_,n) => ({
    id: 'utf-' + String(n).padStart(2,'0'), name: values[n % values.length],
    sku: values[n % values.length] + String(n % 3),
    category: values[n % values.length], updated_at: n % 2 ? '2026-02-01' : '2026-01-01',
  }));
  f.db.runBatch('INSERT INTO items(id,name,sku,category,updated_at) VALUES ($1,$2,$3,$4,$5)',
    rows.map(r=>[r.id,r.name,r.sku,r.category,r.updated_at]));
  const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  for (const sort of ['name','sku','_departmentLabel']) for (const dir of ['asc','desc']) {
    await t.test(sort + ' ' + dir, async () => {
      const expected = [...rows].sort((a,b) =>
        cmp(String(a[sort === '_departmentLabel' ? 'category' : sort]).toLowerCase(),
          String(b[sort === '_departmentLabel' ? 'category' : sort]).toLowerCase()) * (dir === 'asc' ? 1 : -1)
        || cmp(b.updated_at,a.updated_at) || cmp(b.id,a.id)).map(r=>r.id);
      const actual = [];
      for (const page of [1,2,3]) {
        const result = await f.page({sort,dir,page:String(page)});
        assert.equal(result.total,24);
        assert.equal(result.items.length,page === 3 ? 4 : 10);
        actual.push(...result.items.map(r=>r.id));
      }
      assert.deepEqual(actual,expected);
      assert.deepEqual((await f.page({sort,dir})).items.map(r=>r.id),expected.slice(0,10),'repeatable boundary');
    });
  }
});

test('Inventory HTTP first page materializes bounded rows at 2000 and 20000 items with lots and links', async t => {
  const f=await fixture(t), db=f.db;
  db.query("INSERT INTO locations(id,name,site_id) VALUES ('scale-shelf','Scale','local-main-site')");
  let start=0;
  for (const size of [2000,20000]) {
    const rows=Array.from({length:size-start},(_,n)=>[String(start+n).padStart(5,'0')]);
    db.runBatch("INSERT INTO items(id,name,sku) VALUES ($1,'Scale ' || $1,$1)",rows);
    db.runBatch("INSERT INTO inventory_lots(id,item_id,site_id,open_qty,remaining) VALUES ('lot' || $1,$1,'local-main-site',3,3)",rows);
    db.runBatch("INSERT INTO item_locations(id,item_id,location_id) VALUES ('link' || $1,$1,'scale-shelf')",rows);
    const original=db.query, captured=[];
    db.query=function(sql,...args){const result=original.call(this,sql,...args);if(sql.startsWith('SELECT'))captured.push({sql,rows:result.rows.length});return result;};
    let result;const began=performance.now();
    try{result=await f.page();}finally{db.query=original;}
    assert.equal(result.total,size); assert.equal(result.items.length,10);
    assert.ok(captured.every(q=>q.rows<=10),JSON.stringify(captured));
    const bounded=captured.find(q=>q.rows===10);
    assert.ok(bounded.sql.includes(' OFFSET '));
    const count=captured.find(q=>q.sql.startsWith('SELECT COUNT(*) AS total'));
    assert.ok(count,'the total must come from a dedicated count query');
    assert.doesNotMatch(count.sql,/inventory_lots|_nearestExpiry|location_level_index/,'the count must not compute display-only expiry or placement fields');
    t.diagnostic(JSON.stringify({size,ms:performance.now()-began,bytes:Buffer.byteLength(JSON.stringify(result)),materializedRows:captured.map(q=>q.rows)}));
    start=size;
  }
});

test('Inventory page respects active-site switches, deletions and inventory.read authorization', async t => {
  const f=await fixture(t);
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES ('second','local-company','Second')");
  f.db.query("INSERT INTO items(id,name,sku) VALUES ('visible','Visible','VISIBLE'),('deleted','Deleted','DELETED')");
  f.db.query("UPDATE items SET deleted_at='2026-01-01' WHERE id='deleted'");
  f.db.query("INSERT INTO inventory_balances(item_id,site_id,quantity) VALUES ('visible','local-main-site',3),('visible','second',44)");
  assert.equal((await f.page()).items[0]._totalQty,3);
  const selected=await f.request('/api/site-context',{method:'PUT',identity:f.identity,body:{siteId:'second'}});
  assert.equal(selected.status,200,JSON.stringify(selected.body));
  const p=await f.page(); assert.equal(p.total,1);assert.equal(p.items[0]._totalQty,44);
  assert.equal((await f.request('/api/items/inventory-page')).status,401);
  await f.request('/api/users',{method:'POST',identity:f.identity,body:{username:'no-read',password:'no-read-password',permissions:['phone.use']}});
  const denied=await f.login('no-read','no-read-password');
  assert.equal((await f.request('/api/items/inventory-page',{identity:denied})).status,403);
});

test('Inventory department label and sorting agree with legacy empty-code and null text semantics', async t => {
  const f=await fixture(t);
  f.db.query("INSERT INTO departments(id,code,name) VALUES ('blank-code','','Food')");
  f.db.query("INSERT INTO items(id,name,sku,department_id,category,updated_at) VALUES ('blank','éclair','BLANK','blank-code','Legacy','2026-01-01'),('a','Alpha',NULL,NULL,'','2026-01-01'),('z','alpha','Z',NULL,'','2026-01-01')");
  const p=await f.page();
  assert.equal(p.items.find(i=>i.id==='blank')._departmentLabel,'Food');
  assert.deepEqual(p.items.map(i=>i.id),['z','a','blank']);
  assert.deepEqual((await f.page({sort:'sku'})).items.map(i=>i.id),['a','blank','z']);
  assert.deepEqual((await f.page({sort:'name',dir:'desc'})).items.map(i=>i.id),['blank','z','a']);
  assert.deepEqual((await f.page({sort:'_departmentLabel'})).items.map(i=>i.id),['blank','z','a']);
});

test('Inventory page returns bounded deterministic pages and filtered totals over real HTTP', async t => {
  const f = await fixture(t);
  f.db.runBatch('INSERT INTO items(id,name,sku,updated_at) VALUES ($1,$2,$3,$4)',
    Array.from({ length: 24 }, (_, n) => [String(n).padStart(3,'0'), 'Same', 'SKU' + n, '2026-01-01']));
  const first = await f.page();
  assert.equal(first.items.length, 10);
  assert.equal(first.total, 24);
  assert.equal(first.page, 1);
  assert.equal(first.lowStockCount, 24);
  assert.deepEqual(first.items.map(i => i.id), ['023','022','021','020','019','018','017','016','015','014']);
  assert.equal((await f.page({itemId:'023'})).total,1);
  assert.equal((await f.page({itemId:"bad' /#"})).total,0);
  const second = await f.page({ page: 2 });
  assert.equal(second.items[0].id, '013');
  assert.equal((await f.page({ q: 'SKU23' })).total, 1);
  assert.equal((await f.page({ page: 999 })).page, 3);
  assert.equal((await f.page({ q: 'absent' })).total, 0);
  for (const params of [{ sort: 'name;DROP TABLE items' }, { dir: 'sideways' }, { page: -1 }, { perPage: 20000 }]) await f.page(params, 400);
  await f.page({ site_id: 'foreign' }, 403); // existing site middleware rejects overrides first
});

test('Inventory page skips invariant metadata unless the client explicitly requests it', async t => {
  const f = await fixture(t);
  f.db.query("INSERT INTO items(id,name,sku,supplier) VALUES ('meta','Metadata','META','Supplier')");
  const response = await f.request('/api/items/inventory-page', { identity: f.identity });
  assert.equal(response.status, 200);
  assert.equal(Object.hasOwn(response.body.data, 'lowStockCount'), false);
  assert.equal(Object.hasOwn(response.body.data, 'supplierNames'), false);
  const metadata = await f.page();
  assert.equal(metadata.lowStockCount, 1);
  assert.deepEqual(metadata.supplierNames, ['Supplier']);
});

test('Inventory lots reject malformed dates before they can be rendered back into Inventory', async t => {
  const f = await fixture(t);
  f.db.query("INSERT INTO items(id,name,sku) VALUES ('dated','Dated','DATED')");
  for (const [id, body] of [
    ['bad-expiry', { expiryDate: '<img src=x onerror=alert(1)>' }],
    ['bad-received', { receivedDate: '2026-02-30' }],
  ]) {
    const response = await f.request('/api/inventory-lots', {
      method: 'POST', identity: f.identity, body: { id, itemId: 'dated', quantity: 1, ...body },
    });
    assert.equal(response.status, 400, JSON.stringify(response.body));
  }
  const accepted = await f.request('/api/inventory-lots', {
    method: 'POST', identity: f.identity,
    body: { id: 'valid-date', itemId: 'dated', quantity: 1, expiryDate: '2026-12-31', receivedDate: '2026-10-24' },
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
});

test('Search totals span pages, clamp stale page numbers and reset after empty matches', async t => {
  const f = await fixture(t);
  f.db.runBatch('INSERT INTO items(id,name,sku) VALUES ($1,$2,$3)',
    Array.from({ length: 24 }, (_, n) => ['p' + n, n < 23 ? 'Tea' : 'Coffee', 'drink-' + n]));
  const ids = new Set();
  for (const page of [1, 2, 99]) {
    const result = await f.page({ q: 'tea', page });
    assert.equal(result.total, 23);
    assert.equal(result.items.length, page === 99 ? 3 : 10);
    for (const item of result.items) {
      assert.equal('_matchCount' in item, false);
      ids.add(item.id);
    }
  }
  assert.equal(ids.size, 23);
  assert.equal((await f.page({ q: 'juice' })).total, 0);
});
