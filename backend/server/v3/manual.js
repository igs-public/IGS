'use strict';
const {validDate}=require('./date');

const {check}=require('./actions');
function manual(db,bytes,supplier,hash){
  const {invoice,rows}=JSON.parse(bytes.toString());
  check(invoice.supplierId===supplier&&validDate(invoice.invoiceDate)&&validDate(invoice.deliveryDate)&&
    typeof invoice.invoiceNo==='string'&&invoice.invoiceNo.trim()&&invoice.invoiceNo.length<=120,'Check invoice dates and number');
  check(Array.isArray(rows)&&rows.length>0&&rows.length<=1000&&new Set(rows.map(r=>r.itemId)).size===rows.length,'Check invoice items');
  const find=db.prepare(`SELECT i.id,i.name,i.stock_unit,s.supplier_sku,s.units_per_case,
    (SELECT min(barcode) FROM item_barcodes WHERE item_id=i.id) barcode
    FROM items i JOIN supplier_items s ON s.item_id=i.id JOIN suppliers v ON v.id=s.supplier_id
    WHERE i.id=? AND s.supplier_id=? AND s.supplier_sku=? AND v.active=1 AND v.deleted_at IS NULL`);
  return {kind:'invoice',supplier,hash,name:'manual-'+hash.slice(0,12)+'.json',number:invoice.invoiceNo.trim(),
    invoiceDate:invoice.invoiceDate,date:invoice.deliveryDate,rows:rows.map(r=>{
      const item=find.get(r.itemId,supplier,r.sku);
      check(item&&item.stock_unit!=='lb'&&item.units_per_case===r.pack,'Choose a current supplier offer and its case size');
      const raw=r.costPerCase*10000,cost=Math.round(raw);
      check(Number.isSafeInteger(r.qty)&&r.qty>0&&typeof r.costPerCase==='number'&&cost>=0&&
        Math.abs(raw-cost)<0.00001&&Number.isSafeInteger(cost*r.qty),'Use whole cases and a cost with up to four decimals');
      return {itemId:item.id,name:item.name,sku:item.supplier_sku,barcode:item.barcode||'',quantity:r.qty,
        pack:r.pack,cost,extended:Math.round(cost*r.qty/100)};
    })};
}
module.exports=manual;
