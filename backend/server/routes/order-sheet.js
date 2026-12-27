'use strict';
const crypto=require('node:crypto');
const MAX_LINES=10000;
const { fail } = require('../validation/input');
const decode=value=>{if(typeof value!=='string')return Array.isArray(value)?value:[];try{const rows=JSON.parse(value);return Array.isArray(rows)?rows:[];}catch{return[];}};
function supplier(db,id){
  if(typeof id!=='string'||!id||id.length>200)fail('supplierId required');
  const row=db.query('SELECT id,name FROM suppliers WHERE id=$1 AND deleted_at IS NULL',[id]).rows[0];
  if(!row)fail('Supplier not found',404);return row;
}
const linked="(i.supplier_id=$2 OR (COALESCE(i.supplier_id,'')='' AND LOWER(TRIM(i.supplier))=LOWER(TRIM($3))))";
const revision=row=>crypto.createHash('sha256').update(JSON.stringify([row.id,row.order_date,row.updated_at,row.lines])).digest('hex');
function latest(db,siteId,s){
  const row=db.query(`SELECT id,order_date,ordered_at,updated_at,lines FROM order_history WHERE site_id=$1 AND deleted_at IS NULL
    AND (supplier_id=$2 OR (COALESCE(supplier_id,'')='' AND LOWER(TRIM(supplier_name))=LOWER(TRIM($3))))
    ORDER BY ordered_at DESC,id DESC LIMIT 1`,[siteId,s.id,s.name]).rows[0];
  if(!row)return null;
  return{id:row.id,version:revision(row),orderDate:row.order_date,orderedAt:row.ordered_at,lines:decode(row.lines)};
}
function itemRows(db,siteId,s,{limit,offset=0}={}){
  const params=[siteId,s.id,s.name];let page='';
  if(limit!=null){params.push(limit,offset);page=' LIMIT $4 OFFSET $5';}
  return db.query(`WITH selected AS (
    SELECT i.id,i.name,i.sku,i.barcode,i.case_qty FROM items i
    WHERE i.deleted_at IS NULL AND ${linked} ORDER BY i.name COLLATE NOCASE,i.id${page})
    SELECT i.*,COALESCE(b.quantity,0) AS on_hand,
      COALESCE((SELECT SUM(s.qty_sold) FROM pos_sales s LEFT JOIN pos_imports p ON p.id=s.snapshot_id
        WHERE s.item_id=i.id AND COALESCE(s.site_id,p.site_id,'local-main-site')=$1 AND s.deleted_at IS NULL
          AND (s.is_scale IS NULL OR s.is_scale=0 OR s.is_scale='false')),0) AS sold
    FROM selected i LEFT JOIN inventory_balances b ON b.item_id=i.id AND b.site_id=$1
    ORDER BY i.name COLLATE NOCASE,i.id`,params).rows.map(r=>({id:r.id,name:r.name,sku:r.sku||'',barcode:r.barcode||'',
      caseQty:Number.isSafeInteger(Number(r.case_qty))&&Number(r.case_qty)>0?Number(r.case_qty):1,onHand:Number(r.on_hand),sold:Number(r.sold)}));
}
function previousLines(order){return new Map((order?.lines||[]).filter(l=>l&&l.itemId!=null).map(l=>[String(l.itemId),Number.isFinite(Number(l.orderTotal))&&Number(l.orderTotal)>=0?Number(l.orderTotal):0]));}
function sheetPage(db,siteId,query){
  const page=Number(query.page??1),perPage=Number(query.perPage??25);
  if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(perPage)||perPage<1||perPage>100)fail('Invalid Orders page');
  return db.transaction(()=>{
    const s=supplier(db,query.supplierId),order=latest(db,siteId,s),last=previousLines(order);
    const total=db.query(`SELECT COUNT(*) n FROM items i WHERE i.deleted_at IS NULL AND ${linked}`,[siteId,s.id,s.name]).rows[0].n;
    const current=Math.min(page,Math.max(1,Math.ceil(total/perPage)));
    return {supplier:s,siteId,total,page:current,perPage,lastOrder:order?{id:order.id,version:order.version,orderDate:order.orderDate,orderedAt:order.orderedAt}:null,
      items:itemRows(db,siteId,s,{limit:perPage,offset:(current-1)*perPage}).map(item=>({...item,lastOrderTotal:last.get(String(item.id))??null}))};
  });
}
function quantity(value,name,{signed=false,integer=true}={}){
  if(!['number','string'].includes(typeof value)||String(value).trim()===''||!Number.isFinite(Number(value))||Math.abs(Number(value))>Number.MAX_SAFE_INTEGER||(!signed&&Number(value)<0)||(integer&&!Number.isSafeInteger(Number(value))))fail(`Invalid ${name}`);
  return Number(value);
}
function split(total,pack){return total<0?{cases:0,units:total}:{cases:Math.floor(total/pack),units:Number((total%pack).toFixed(8))};}
function buildSheet(db,siteId,body){
  if(typeof body.orderDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(body.orderDate)||!Number.isFinite(Date.parse(body.orderDate))||new Date(body.orderDate).toISOString().slice(0,10)!==body.orderDate)fail('A valid order date is required');
  if(!Array.isArray(body.lines)||body.lines.length>MAX_LINES)fail('Invalid order lines');
  const s=supplier(db,body.supplierId),order=latest(db,siteId,s);
  if(!Object.hasOwn(body,'expectedLastOrderId')||body.expectedLastOrderId!==(order?.id??null))fail('A newer order exists. Reload the sheet before saving.',409);
  if(body.expectedLastOrderVersion!=null && body.expectedLastOrderVersion!==order?.version)fail('The previous order changed. Reload the sheet before saving.',409);
  const items=itemRows(db,siteId,s,{limit:MAX_LINES+1});
  if(items.length>MAX_LINES)fail('Supplier sheets support at most 10,000 items');
  if(!items.length)fail('No active items linked to this supplier');
  const byId=new Map(items.map(i=>[String(i.id),i])),drafts=new Map(),last=previousLines(order);
  for(const line of body.lines){
    if(!line||typeof line!=='object'||typeof line.itemId!=='string'||drafts.has(line.itemId))fail('Invalid or duplicate order item');
    const item=byId.get(line.itemId);if(!item)fail('An order item is no longer linked to this supplier',409);
    if(quantity(line.expectedCaseQty,'case size')!==item.caseQty)fail('An item case size changed. Reload the sheet before saving.',409);
    drafts.set(line.itemId,{onHandCases:quantity(line.onHandCases,'on-hand cases'),onHandUnits:quantity(line.onHandUnits,'on-hand units',{signed:true,integer:false}),
      orderCases:quantity(line.orderCases,'order cases'),orderUnits:quantity(line.orderUnits,'order units')});
  }
  const lines=items.map(item=>{
    const oh=split(item.onHand,item.caseQty),ord=split(last.get(String(item.id))||0,item.caseQty);
    const d=drafts.get(String(item.id))||{onHandCases:oh.cases,onHandUnits:oh.units,orderCases:ord.cases,orderUnits:ord.units};
    const onHandTotal=d.onHandCases*item.caseQty+d.onHandUnits,orderTotal=d.orderCases*item.caseQty+d.orderUnits;
    if(!Number.isFinite(onHandTotal)||Math.abs(onHandTotal)>Number.MAX_SAFE_INTEGER||!Number.isSafeInteger(orderTotal)||orderTotal<0)fail('Order quantity is too large or not a whole unit');
    return {itemId:item.id,name:item.name,sku:item.sku,barcode:item.barcode,upc:item.caseQty,...d,onHandTotal,orderTotal,soldTotal:item.sold};
  });
  return {supplier:s,orderDate:body.orderDate,lastOrderDate:order?.orderDate||order?.orderedAt?.slice(0,10)||null,lastOrderedAt:order?.orderedAt||null,lines};
}
function saveSheet(db,siteId,body,userId){
  if(typeof body.operationId!=='string'||!body.operationId||body.operationId.length>100)fail('operationId required');
  const payload={...body,siteId},hash=crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return db.transaction(()=>{
    const previous=db.query('SELECT * FROM inventory_operations WHERE id=$1',[body.operationId]).rows[0];
    if(previous){if(previous.payload_hash!==hash||String(previous.user_id)!==String(userId))fail('Operation ID already used for a different request',409);return JSON.parse(previous.result);}
    const sheet=buildSheet(db,siteId,body),id=crypto.randomUUID();
    // Millisecond ties must not make a random UUID choose the older snapshot.
    const orderedAt=new Date(Math.max(Date.now(),(Date.parse(sheet.lastOrderedAt)||0)+1)).toISOString();
    const row=db.query(`INSERT INTO order_history(id,site_id,supplier_id,supplier_name,order_date,lines,ordered_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,order_date,ordered_at,updated_at,lines`,[id,siteId,sheet.supplier.id,sheet.supplier.name,sheet.orderDate,JSON.stringify(sheet.lines),orderedAt]).rows[0];
    const result={id:row.id,version:revision(row),orderDate:row.order_date,orderedAt:row.ordered_at,lineCount:sheet.lines.length};
    db.query('INSERT INTO inventory_operations(id,user_id,payload_hash,result) VALUES ($1,$2,$3,$4)',[body.operationId,String(userId),hash,JSON.stringify(result)]);
    return result;
  });
}
function printSheet(db,siteId,body){
  if(!body.savedOrderId)return buildSheet(db,siteId,body);
  const row=db.query('SELECT * FROM order_history WHERE id=$1 AND site_id=$2 AND deleted_at IS NULL',[body.savedOrderId,siteId]).rows[0];
  if(!row)fail('Saved order not found',404);
  return {supplier:{id:row.supplier_id,name:row.supplier_name},orderDate:row.order_date||row.ordered_at.slice(0,10),lastOrderDate:null,lines:decode(row.lines)};
}
module.exports={sheetPage,buildSheet,saveSheet,printSheet};
