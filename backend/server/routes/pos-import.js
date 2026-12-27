'use strict';

const express=require('express'),crypto=require('node:crypto');
const requirePermission=require('../middleware/requirePermission');
const {hasPermission}=require('../auth/permissions');
const {variants}=require('../db/sqlite/inventory-functions');
const {allocateSaleFefo}=require('./stock-balance');
const router=express.Router();
const { fail, decimal, isCalendarDate } = require('../validation/input');
const clean=value=>String(value??'').replace(/\0/g,'').trim().replace(/^"|"$/g,'').trim();
const compact=value=>clean(value).replace(/[\s-]+/g,'').toLowerCase();
function codeKey(value){
  let code=compact(value);
  if (/^[01]\d{7}$/.test(code)) code=variants(code).find(v=>/^\d{12}$/.test(v))||code;
  return /^\d+$/.test(code)?code.replace(/^0+/,'')||'0':code;
}
function date(value) {
  if (!isCalendarDate(value)) fail('Valid reportDate (YYYY-MM-DD) required');
  return value;
}
function number(value,name,fallback){
  if(value==null||value===''){if(fallback!==undefined)return fallback;fail(`Invalid ${name}`);}
  return decimal(value, `Invalid ${name}`);
}
function normalizeRows(rows,previous=false){
  if(!Array.isArray(rows)||!rows.length||rows.length>50000)fail('PLU rows required (maximum 50000)');
  const groups=new Map();
  for(const raw of rows){
    if(!raw||typeof raw!=='object')fail('Invalid PLU row');
    const upc=clean(raw.upcRaw||raw.upc),key=codeKey(upc);
    if(!key||key==='0')fail('PLU UPC required');
    const isScale=raw.isScale===true||raw.isScale===1||raw.is_scale===true||raw.is_scale===1;
    const quantity=number(raw.quantity,'PLU quantity');
    if(quantity<0||(!isScale&&!previous&&!Number.isSafeInteger(quantity)))fail('PLU unit quantity must be a nonnegative integer');
    const description=clean(raw.description);
    if(!previous&&!description)fail('PLU description required');
    const groupKey=key+(isScale?':scale':':unit');
    const row={upc,upcRaw:upc,description,quantity,isScale,itype:isScale?'scale':'unit',dp:clean(raw.dp),
      sellPrice:number(raw.sellPrice,'sell price',0),revenue:number(raw.revenue,'revenue',0),cost:number(raw.cost,'cost',0),key};
    const existing=groups.get(groupKey);
    if(existing){
      existing.quantity+=quantity;existing.revenue+=row.revenue;existing.cost+=row.cost;
      if(![existing.quantity,existing.revenue,existing.cost].every(Number.isFinite)||(!isScale&&!previous&&!Number.isSafeInteger(existing.quantity)))fail('PLU quantity or amount overflow');
    }else groups.set(groupKey,row);
  }
  return [...groups.values()];
}
function latest(db,siteId){
  return db.query(`SELECT * FROM pos_imports WHERE site_id=$1 AND deleted_at IS NULL
    ORDER BY imported_at DESC,id DESC LIMIT 1`,[siteId]).rows[0]||null;
}
function matcher(items){
  const exactBarcode=new Map(),normalizedBarcode=new Map(),exactSku=new Map(),barcode=new Map(),sku=new Map();
  const add=(map,key,item)=>{if(!map.has(key))map.set(key,new Map());map.get(key).set(item.id,item);};
  for(const item of items){
    if(item.barcode){add(exactBarcode,compact(item.barcode),item);add(normalizedBarcode,codeKey(item.barcode),item);for(const v of variants(item.barcode))add(barcode,v,item);}
    if(item.sku){add(exactSku,compact(item.sku),item);for(const v of variants(item.sku))add(sku,v,item);}
  }
  const choose=(matches,allowUnmatched=false)=>{
    if(matches?.size>1){
      if(allowUnmatched)return null;
      fail('Ambiguous PLU barcode; resolve duplicate item codes before importing',409);
    }
    return matches?.values().next().value;
  };
  return row=>{
    const code=row.upcRaw||row.upc;
    const direct=choose(exactBarcode.get(compact(code)));
    if(direct)return direct;
    const normalized=choose(normalizedBarcode.get(codeKey(code)));
    if(normalized)return normalized;
    for(const [map,allowUnmatched] of [[barcode,true],[exactSku,false],[sku,true]]){
      const matches=new Map();
      for(const v of map===exactSku?[compact(code)]:variants(code))for(const [id,item] of map.get(v)||[]){
        const incoming=codeKey(code),stored=codeKey(map===barcode?item.barcode:item.sku);
        // A missing check digit may match a longer code, but two complete
        // numeric codes of equal length must not match by their shared prefix.
        if(/^\d+$/.test(incoming)&&/^\d+$/.test(stored)&&incoming.length===stored.length&&incoming!==stored)continue;
        matches.set(id,item);
      }
      const found=choose(matches,allowUnmatched);if(found)return found;
    }
    return null;
  };
}
function prepare(db,body,siteId){
  date(body.reportDate);
  if(body.siteId&&body.siteId!==siteId)fail('Request site does not match the active site',403);
  const rows=normalizeRows(body.rows),last=latest(db,siteId);
  if(last?.report_date&&body.reportDate<last.report_date)fail('Report date is earlier than the latest snapshot',409);
  const previous=last?normalizeRows(typeof last.rows==='string'?JSON.parse(last.rows):last.rows,true):[];
  const previousByKey=new Map(previous.map(row=>[row.key+(row.isScale?':scale':':unit'),row]));
  const previousMatchers=new Map([false,true].map(scale=>[scale,matcher(previous.filter(row=>row.isScale===scale).map((row,n)=>({...row,id:String(n),barcode:row.upc})))]));
  const match=matcher(db.query('SELECT id,name,barcode,sku FROM items WHERE deleted_at IS NULL ORDER BY id').rows);
  const usedPrevious=new Set();
  let resetWarning=false;
  const classified=rows.map(row=>{
    const old=previousByKey.get(row.key+(row.isScale?':scale':':unit'))||previousMatchers.get(row.isScale)(row);
    if(old)usedPrevious.add(old.key+(row.isScale?':scale':':unit'));
    const prevQty=old?.quantity||0,resetDetected=prevQty>0&&row.quantity<prevQty*0.5;
    resetWarning ||= resetDetected;
    const qtySold=last?Math.max(0,resetDetected?row.quantity:row.quantity-prevQty):0;
    const item=row.isScale?null:match(row);
    // A POS can maintain separate cumulative counters for alternate UPC forms
    // of the same item (for example UPC-E and its expanded UPC-A). Keep each
    // counter's baseline independent; executeImport aggregates their deltas by
    // item before applying one stock allocation.
    return {...row,prevQty,qtySold,resetDetected,status:row.isScale?'scale':item?'matched':'new_upc',itemId:item?.id||null,itemName:item?.name||null};
  });
  const semantic=rows.map(row=>[row.key,row.isScale,row.quantity]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const sourceKey=crypto.createHash('sha256').update(JSON.stringify([body.reportDate,semantic])).digest('hex');
  const uploadedKeys=new Set(rows.map(row=>row.key+(row.isScale?':scale':':unit')));
  const carried=previous.filter(row=>!uploadedKeys.has(row.key+(row.isScale?':scale':':unit'))&&!usedPrevious.has(row.key+(row.isScale?':scale':':unit')));
  if(rows.length+carried.length>50000)fail('PLU cumulative snapshot exceeds the maximum of 50000 counters');
  const previewKey=crypto.createHash('sha256').update(JSON.stringify([siteId,last?.id||null,classified.map(row=>[row.key,row.isScale,row.qtySold,row.itemId])])).digest('hex');
  return {classified,rows,carried,last,isBaseline:!last,resetWarning,sourceKey,previewKey,reportDate:body.reportDate,siteId};
}
function executeImport(db,body,user,siteId){
  if(typeof body.operationId!=='string'||!body.operationId||body.operationId.length>100)fail('operationId required');
  if(!hasPermission(user,'pos.manage'))fail('Missing permission: pos.manage',403);
  const hash=crypto.createHash('sha256').update(JSON.stringify([siteId,body])).digest('hex');
  return db.transaction(()=>{
    const replay=db.query('SELECT * FROM inventory_operations WHERE id=$1',[body.operationId]).rows[0];
    if(replay){
      if(replay.payload_hash!==hash||String(replay.user_id)!==String(user.id))fail('Operation ID already used for a different request',409);
      return typeof replay.result==='string'?JSON.parse(replay.result):replay.result;
    }
    if(!body.filename||typeof body.filename!=='string')fail('filename required');
    const prepared=prepare(db,body,siteId);
    if(db.query('SELECT id FROM pos_imports WHERE site_id=$1 AND source_key=$2 LIMIT 1',[siteId,prepared.sourceKey]).rows.length)fail('This PLU report was already imported for this date and site',409);
    if(!Object.hasOwn(body,'expectedPreviousId')||(body.expectedPreviousId||null)!==(prepared.last?.id||null))fail('The PLU baseline changed. Reload the preview before importing',409);
    if(body.previewKey&&body.previewKey!==prepared.previewKey)fail('PLU item matches changed. Reload the preview before importing',409);
    const snapshotId=crypto.randomUUID(),ts=new Date().toISOString();
    const snapshotRows=[...prepared.rows,...prepared.carried].map(row=>({upc:row.upc,quantity:row.quantity,...(row.isScale?{isScale:true}:{})}));
    db.query(`INSERT INTO pos_imports(id,site_id,source_key,filename,imported_at,report_date,row_count,prev_snapshot_id,rows,updated_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$5)`,[snapshotId,siteId,prepared.sourceKey,body.filename,ts,body.reportDate,prepared.rows.length,prepared.last?.id||null,JSON.stringify(snapshotRows)]);
    let stubsCreated=0,totalSold=0;
    const totals=new Map();
    if(!prepared.isBaseline)for(const row of prepared.classified){
      let itemId=row.itemId,itemName=row.itemName;
      if(row.status==='new_upc'){
        if(!hasPermission(user,'items.create'))fail('Missing permission: items.create for new PLU items',403);
        itemId=crypto.randomUUID();itemName=row.description;
        db.query(`INSERT INTO items(id,name,sku,barcode,category,retail_price,case_qty,unit,pos_stub)
          VALUES($1,$2,$3,$4,$5,$6,1,'ea',1)`,[itemId,itemName,'POS-'+itemId,row.upc,row.dp,row.sellPrice]);
        stubsCreated++;
      }
      db.query(`INSERT INTO pos_sales(id,snapshot_id,site_id,upc,description,item_id,item_name,qty_sold,cumulative_qty,is_scale,sell_price,revenue,cost,logged_at,needs_review,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [crypto.randomUUID(),snapshotId,siteId,row.upc,row.description,itemId,itemName,row.qtySold,row.quantity,row.isScale,row.sellPrice,row.revenue,row.cost,ts,row.isScale,ts]);
      if(!row.isScale){totalSold+=row.qtySold;if(!Number.isSafeInteger(totalSold))fail('PLU sales total overflow');totals.set(itemId,(totals.get(itemId)||0)+row.qtySold);}
    }
    for(const [itemId,quantity]of totals)if(quantity>0)allocateSaleFefo(db,itemId,siteId,quantity,'PLU sale allocation',{userId:user.id,snapshotId,reportDate:body.reportDate});
    const result={snapshotId,isBaseline:prepared.isBaseline,matched:prepared.classified.filter(row=>row.status==='matched').length,
      scale:prepared.classified.filter(row=>row.isScale).length,stubsCreated,totalSold,rowCount:prepared.rows.length,resetWarning:prepared.resetWarning};
    db.query('INSERT INTO inventory_operations(id,user_id,payload_hash,result) VALUES($1,$2,$3,$4)',[body.operationId,String(user.id),hash,JSON.stringify(result)]);
    return result;
  });
}
router.post('/preview',requirePermission('pos.manage'),(req,res,next)=>{
  try{
    const data=req.app.locals.db.transaction(()=>prepare(req.app.locals.db,req.body,req.igsSiteId));
    const {id,filename,report_date,imported_at}=data.last||{};
    res.json({ok:true,data:{classified:data.classified,isBaseline:data.isBaseline,resetWarning:data.resetWarning,siteId:data.siteId,previewKey:data.previewKey,
      previous:data.last?{id,filename,reportDate:report_date,importedAt:imported_at}:null}});
  }catch(err){next(err);}
});
router.get('/latest',requirePermission('reports.view'),(req,res,next)=>{
  try{
    const row=latest(req.app.locals.db,req.igsSiteId);
    res.json({ok:true,data:row?{id:row.id,filename:row.filename,reportDate:row.report_date,importedAt:row.imported_at,rowCount:row.row_count}:null});
  }catch(err){next(err);}
});
router.delete('/:id',requirePermission('pos.manage'),(req,res,next)=>{
  try{
    const db=req.app.locals.db;
    db.transaction(()=>{
      const row=latest(db,req.igsSiteId);
      if(!row||row.id!==req.params.id)fail('Snapshot is no longer the latest for this site',409);
      if(db.query('SELECT id FROM pos_sales WHERE snapshot_id=$1 LIMIT 1',[row.id]).rows.length||
          db.query('SELECT id FROM pos_imports WHERE prev_snapshot_id=$1 LIMIT 1',[row.id]).rows.length){
        fail('This snapshot has recorded sales or later imports. Its baseline cannot be deleted without reversing those movements',409);
      }
      db.query('UPDATE pos_imports SET deleted_at=NOW(),updated_at=NOW(),source_key=NULL WHERE id=$1',[row.id]);
    });
    res.json({ok:true});
  }catch(err){next(err);}
});
router.post('/',requirePermission('pos.manage'),(req,res,next)=>{
  try{res.json({ok:true,data:executeImport(req.app.locals.db,req.body,req.authUser||req.session.user,req.igsSiteId)});}catch(err){next(err);}
});
module.exports=router;
module.exports.executeImport=executeImport;
module.exports.prepare=prepare;
