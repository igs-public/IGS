'use strict';

// Quantities stay in ledger units until the UI formats them. Keep pounds out of unit totals.
function dashboard(db) {
  const totals=db.prepare(`SELECT count(*) totalItems,
    count(*) FILTER(WHERE coalesce(on_hand_quantity,0)=0) outOfStockCount,
    count(*) FILTER(WHERE on_hand_quantity<0) negativeStockCount,
    count(*) FILTER(WHERE on_hand_quantity>0 AND on_hand_quantity<=target_quantity) lowStockCount
    FROM items i LEFT JOIN stock_balances b ON i.id=b.item_id`).get();
  const days=Number(db.prepare("SELECT value FROM settings WHERE key='expiryWarningDays'").get()?.value)||7;
  const expiry=db.prepare(`SELECT count(*) total FROM stock_lots
    WHERE remaining_quantity>0 AND expiry_date<=date('now',?)`).get('+'+days+' days');
  const posImport=db.prepare(`SELECT strftime('%Y-%m-%dT%H:%M:%SZ',max(imported_at)) lastImportedAt
    FROM import_batches JOIN pos_reports USING(id)`).get();
  const weekly=db.prepare(`SELECT i.name itemName,i.stock_unit unit,
    sum(CASE WHEN m.pos_change_id IS NOT NULL OR m.allocation_id IS NOT NULL THEN -m.quantity_change ELSE 0 END) used,
    sum(CASE WHEN m.receipt_line_id IS NOT NULL THEN m.quantity_change ELSE 0 END) received,
    sum(CASE WHEN a.reason LIKE 'Discard: %' THEN -m.quantity_change ELSE 0 END) discarded
    FROM stock_movements m JOIN items i ON i.id=m.item_id
    LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id
    WHERE m.posted_at>=datetime('now','-7 days') GROUP BY i.id ORDER BY used DESC,i.id`).all();
  const total=field=>weekly.reduce((sum,row)=>{
    if(row.unit==='lb') sum.weight+=row[field];
    else sum.weekUnits+=row[field];
    return sum;
  },{weekUnits:0,weight:0});
  const top=weekly.find(row=>row.unit!=='lb' && row.used>0);
  return {...totals,expiry:{...expiry,days},posImport,received:total('received'),discarded:total('discarded'),
    consumption:{...total('used'),topItem:top && {itemName:top.itemName,totalQty:top.used}}};
}

function attachPackages(db,items){
  if(!items.length)return;
  const byId=new Map();
  for(const item of items){
    item.packages=[];
    byId.set(item.item_id??item.id,item.packages);
  }
  const packages=db.prepare(`SELECT id,item_id,name,stock_units FROM item_packages
    WHERE item_id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify([...byId.keys()]));
  for(const pack of packages)byId.get(pack.item_id).push(pack);
}

function inventory(db,params) {
  const q=String(params.q||'').trim().slice(0,180);
  const limit=[10,25,50,100].find(n=>n===Number(params.limit))||50;
  const page=Math.max(0,Math.min(100000,parseInt(params.page,10)||0));
  const order=new Map([['name|desc','i.name COLLATE NOCASE DESC'],['_totalQty|asc','quantity'],
    ['_totalQty|desc','quantity DESC'],['_nearestExpiry|asc','expiry NULLS LAST'],
    ['sku|asc','sku NULLS LAST'],['_departmentLabel|asc','department NULLS LAST']]);
  const from=`FROM items i LEFT JOIN departments d ON i.department_id=d.id`;
  const where=`
    WHERE ((?=0 AND instr(lower(i.name),lower(?)))
    OR i.id IN (SELECT item_id FROM item_barcodes WHERE barcode=? OR barcode=?)
    OR i.id IN (SELECT item_id FROM pos_codes WHERE pos_code=?)
    OR i.id IN (SELECT item_id FROM supplier_items WHERE supplier_sku=? COLLATE NOCASE))
    AND (?='' OR i.department_id=?)
    AND (?='' OR i.id IN (SELECT item_id FROM supplier_items WHERE supplier_id=?))`;
  const dept=String(params.department||''),supplier=String(params.supplier||'');
  const args=[Number(params.exact==='1'),q,q,/^\d{8,14}$/.test(q)?q.padStart(14,'0'):q,q,q,dept,dept,supplier,supplier];
  const total=db.prepare('SELECT count(*) n '+from+where).get(...args).n;
  const items=db.prepare(`SELECT i.*,d.name department,
    (SELECT revision FROM item_images WHERE item_id=i.id) photo,
    (SELECT group_concat(l.name,', ') FROM shelf_items s JOIN locations l ON l.id=s.location_id WHERE s.item_id=i.id) shelves,coalesce(b.on_hand_quantity,0) quantity,coalesce(b.revision,0) revision,
    (SELECT min(expiry_date) FROM stock_lots WHERE item_id=i.id AND remaining_quantity>0) expiry,
    (SELECT group_concat(barcode,', ') FROM item_barcodes WHERE item_id=i.id) codes,
    (SELECT group_concat(supplier_sku,', ') FROM supplier_items WHERE item_id=i.id) sku,
    (SELECT group_concat(s.name,', ') FROM supplier_items si JOIN suppliers s ON s.id=si.supplier_id WHERE si.item_id=i.id) supplier
    ${from} LEFT JOIN stock_balances b ON i.id=b.item_id ${where}
    ORDER BY ${order.get(params.sort)||'i.name COLLATE NOCASE'},i.id LIMIT ? OFFSET ?`).all(...args,limit,page*limit);
  if(params.packages==='1')attachPackages(db,items);
  return {items,more:(page+1)*limit<total,total};
}

function registerOffice(router,db) {
  router.get('/dashboard',(req,res)=>res.json(dashboard(db)));
  router.get('/context',(req,res)=>res.json({
    site:db.prepare('SELECT id,name,is_default FROM sites WHERE id=?').get(req.igsSiteId),
    discardReasons:JSON.parse(db.prepare("SELECT value FROM settings WHERE key='discardReasons'").get().value)
  }));
  router.get('/invoices',(req,res)=>res.json(db.prepare(`SELECT i.id,i.invoice_number invoiceNo,
    (SELECT issued_on FROM invoice_dates WHERE invoice_id=i.id) invoiceDate,i.delivery_date deliveryDate,b.imported_at importedAt,s.name supplierName,count(*) rowCount,
    sum(l.purchase_quantity=0) zeroQtyCount,sum(l.extended_cost_cents)/100.0 totalCost
    FROM supplier_invoices i JOIN suppliers s ON s.id=i.supplier_id JOIN import_batches b ON b.id=i.id
    JOIN supplier_invoice_lines l ON l.invoice_id=i.id GROUP BY i.id ORDER BY i.delivery_date DESC`).all()));
  router.get('/invoices/:id/lines',(req,res)=>res.json(db.prepare(`SELECT i.name,d.name department,
    l.supplier_sku sku,l.barcode upc,l.purchase_quantity qty,l.units_per_case pack,
    l.cost_per_case_10000ths/10000.0 costPerCase,l.extended_cost_cents/100.0 extendedCost,l.review_reason reviewReason
    FROM supplier_invoice_lines l JOIN items i ON i.id=l.item_id LEFT JOIN departments d ON d.id=i.department_id
    WHERE l.invoice_id=? ORDER BY l.line_number`).all(req.params.id)));
  router.get('/activity',(req,res)=>res.json(db.prepare(`SELECT m.*,i.name,i.stock_unit,a.reason FROM stock_movements m
    JOIN items i ON i.id=m.item_id LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id
    ORDER BY m.id DESC LIMIT 100`).all()));
}
module.exports={attachPackages,registerOffice,inventory,dashboard};
