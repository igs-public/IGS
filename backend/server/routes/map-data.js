'use strict';
const crypto=require('node:crypto');
const { fail } = require('../validation/input');
const version=row=>crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
const locCols='id,name,label,zone,x,y,w,h,levels,barcode,color,notes,active,updated_at';
function display(row){
  const n=(value,fallback)=>value!=null&&Number.isFinite(Number(value))?Number(value):fallback;
  const w=Math.max(30,Math.min(1000,n(row.w,80))),h=Math.max(20,Math.min(700,n(row.h,50)));
  return {...row,label:String(row.label||row.name||'Shelf'),w,h,x:Math.max(0,Math.min(1000-w,n(row.x,0))),y:Math.max(0,Math.min(700-h,n(row.y,0))),
    levels:Math.max(1,Math.min(20,Math.trunc(n(row.levels,1)))),color:/^#[0-9a-fA-F]{6}$/.test(row.color||'')?row.color:'#a5b4fc',version:version(row)};
}
function location(db,site,id){const row=db.query(`SELECT ${locCols} FROM locations WHERE id=$1 AND site_id=$2 AND deleted_at IS NULL AND active=1`,[id,site]).rows[0];if(!row)fail('Shelf not found in active site',404);return display(row);}
// A shelf quantity is its recorded placement quantity, not another receipt or site balance.
function entriesSql(){return `SELECT il.id,il.item_id,il.location_id,il.level_index,il.qty,il.batch_id,
  i.name,i.sku,i.barcode,i.low_stock_threshold,i.image_path,i.image_updated_at,
  b.remaining,b.open_qty,b.quantity,
  CASE WHEN il.batch_id IS NULL THEN (SELECT MIN(NULLIF(l.expiry_date,'')) FROM inventory_lots l
    WHERE l.item_id=i.id AND l.site_id=$1 AND l.deleted_at IS NULL AND COALESCE(l.remaining,l.open_qty,l.quantity,0)>0)
    WHEN COALESCE(b.remaining,b.open_qty,b.quantity,0)>0 THEN b.expiry_date ELSE NULL END AS expiry_date
  FROM item_locations il JOIN locations loc ON loc.id=il.location_id
  JOIN items i ON i.id=il.item_id AND i.deleted_at IS NULL
  LEFT JOIN inventory_lots b ON b.id=il.batch_id AND b.item_id=i.id AND b.site_id=$1 AND b.deleted_at IS NULL
  WHERE loc.site_id=$1 AND loc.active=1 AND loc.deleted_at IS NULL AND il.deleted_at IS NULL`;}
function summary(db,site){return db.transaction(()=>{
  const locations=db.query(`SELECT ${locCols} FROM locations WHERE site_id=$1 AND active=1 AND deleted_at IS NULL ORDER BY zone,label,name,id`,[site]).rows;
  const counts=db.query(`WITH entries AS (${entriesSql()}) SELECT location_id,COUNT(DISTINCT item_id) AS itemCount,COUNT(*) AS placementCount,
    ROUND(SUM(COALESCE(qty,remaining,open_qty,quantity,0)),2) AS totalQty,
    SUM(CASE WHEN low_stock_threshold>0 AND COALESCE(qty,remaining,open_qty,quantity,0)<=low_stock_threshold THEN 1 ELSE 0 END) AS lowCount,
    SUM(CASE WHEN NULLIF(expiry_date,'') IS NOT NULL AND expiry_date<=date('now','+7 days') THEN 1 ELSE 0 END) AS expiringCount
    FROM entries GROUP BY location_id`,[site]).rows;
  const byId=new Map(counts.map(r=>[r.location_id,r]));return{siteId:site,locations:locations.map(row=>{const s=byId.get(row.id)||{itemCount:0,placementCount:0,totalQty:0,lowCount:0,expiringCount:0};return{...display(row),summary:{itemCount:s.itemCount,placementCount:s.placementCount,totalQty:s.totalQty,lowCount:s.lowCount,expiringCount:s.expiringCount,status:!s.itemCount?'empty':s.lowCount||s.expiringCount?'critical':'normal'}};})};
});}
function shelfItems(db,site,id,query){return db.transaction(()=>{
  const loc=location(db,site,id),size=Number(query.perPage??25);let page=Number(query.page??1);
  if(!Number.isSafeInteger(size)||size<1||size>100||!Number.isSafeInteger(page)||page<1)fail('Invalid shelf page');
  const sql=entriesSql()+' AND loc.id=$2',params=[site,id];
  const total=db.query(`SELECT COUNT(*) n FROM (${sql})`,params).rows[0].n;
  const order='COALESCE(level_index,2147483647),name COLLATE NOCASE,id';
  if(query.focusItemId){const focus=db.query(`SELECT rn FROM (SELECT item_id,ROW_NUMBER() OVER (ORDER BY ${order}) rn FROM (${sql})) WHERE item_id=$3 LIMIT 1`,[...params,query.focusItemId]).rows[0];if(focus)page=Math.floor((focus.rn-1)/size)+1;}
  page=Math.min(page,Math.max(1,Math.ceil(total/size)));
  const rows=db.query(`SELECT * FROM (${sql}) ORDER BY ${order} LIMIT $3 OFFSET $4`,[...params,size,(page-1)*size]).rows;
  return {location:loc,total,page,perPage:size,entries:rows.map(r=>({itemLocation:{id:r.id,itemId:r.item_id,locationId:r.location_id,levelIndex:r.level_index,qty:r.qty},
    item:{id:r.item_id,name:r.name,sku:r.sku,barcode:r.barcode,lowStockThreshold:r.low_stock_threshold,imagePath:r.image_path,imageUpdatedAt:r.image_updated_at},
    batch:{id:r.batch_id,remaining:r.remaining,openQty:r.open_qty,quantity:r.quantity,expiryDate:r.expiry_date}}))};
});}
function search(db,site,value){
  if(typeof value!=='string'||value.length>200)fail('Invalid Map search');const q=value.trim().toLowerCase();if(!q)return{results:[],locationIds:[]};
  const variants=JSON.stringify(require('../db/sqlite/inventory-functions').variants(value));
  const exact=field=>`(LOWER(COALESCE(${field},''))=$2 OR EXISTS (SELECT 1 FROM json_each(igs_barcode_variants(${field})) v JOIN json_each($3) q ON q.value=v.value))`;
  const rows=db.query(`WITH matches AS (
    SELECT loc.id AS location_id,NULL AS item_id,
      CASE WHEN LOWER(loc.barcode)=$2 OR LOWER(COALESCE(loc.label,loc.name))=$2 THEN 3 ELSE 6 END AS rank,
      'Shelf: '||COALESCE(loc.label,loc.name) AS match_label
    FROM locations loc WHERE loc.site_id=$1 AND loc.active=1 AND loc.deleted_at IS NULL
      AND (INSTR(LOWER(COALESCE(loc.label,loc.name,'')),$2)>0 OR INSTR(LOWER(COALESCE(loc.zone,'')),$2)>0 OR INSTR(LOWER(COALESCE(loc.barcode,'')),$2)>0)
    UNION ALL
    SELECT loc.id,i.id,CASE WHEN ${exact('i.barcode')} THEN 1 WHEN ${exact('i.sku')} THEN 2
      WHEN INSTR(LOWER(COALESCE(i.barcode,'')),$2)>0 OR INSTR(LOWER(COALESCE(i.sku,'')),$2)>0 THEN 4 ELSE 5 END,
      'Item: '||i.name FROM item_locations il JOIN locations loc ON loc.id=il.location_id
      JOIN items i ON i.id=il.item_id WHERE loc.site_id=$1 AND loc.active=1 AND loc.deleted_at IS NULL AND il.deleted_at IS NULL AND i.deleted_at IS NULL
      AND (${exact('i.barcode')} OR ${exact('i.sku')} OR INSTR(LOWER(COALESCE(i.name,'')),$2)>0 OR INSTR(LOWER(COALESCE(i.barcode,'')),$2)>0 OR INSTR(LOWER(COALESCE(i.sku,'')),$2)>0)
    ),ranked AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY location_id ORDER BY rank,COALESCE(item_id,'')) rn FROM matches)
    SELECT * FROM ranked WHERE rn=1 ORDER BY rank,location_id`,[site,q,variants]).rows;
  return{locationIds:rows.map(r=>r.location_id),results:rows.slice(0,12).map(r=>({locationId:r.location_id,rank:r.rank,matchedItemId:r.item_id,matchLabel:r.match_label}))};
}
function number(value,name,min,max,integer=false){if(!['number','string'].includes(typeof value)||String(value).trim()===''||!Number.isFinite(Number(value))||Number(value)<min||Number(value)>max||(integer&&!Number.isSafeInteger(Number(value))))fail('Invalid '+name);return Number(value);}
function shelfFields(patch,old={}){
  const r={...old,...patch};const text=(key,max)=>{if(typeof r[key]!=='string'||r[key].length>max)fail('Invalid shelf '+key);return r[key].trim();};
  const label=text('label',200);if(!label)fail('Shelf label required');
  const w=number(r.w??80,'width',30,1000),h=number(r.h??50,'height',20,700);
  const color=r.color||'#a5b4fc';if(!/^#[0-9a-fA-F]{6}$/.test(color))fail('Invalid shelf color');
  return{label,name:label,zone:textValue(r.zone,'zone',200),barcode:textValue(r.barcode,'barcode',200),notes:textValue(r.notes,'notes',2000),color,w,h,
    x:number(r.x??20,'X',0,1000-w),y:number(r.y??20,'Y',0,700-h),levels:number(r.levels??4,'levels',1,20,true)};
}
function textValue(value,name,max){if(value==null)return'';if(typeof value!=='string'||value.length>max)fail('Invalid shelf '+name);return value.trim();}
function mutate(db,site,body,user){
  const {hasPermission}=require('../auth/permissions');if(!hasPermission(user,'settings.manage'))fail('Missing permission: settings.manage',403);
  if(typeof body.operationId!=='string'||!body.operationId||body.operationId.length>100)fail('operationId required');
  const hash=crypto.createHash('sha256').update(JSON.stringify({...body,siteId:site})).digest('hex');
  return db.transaction(()=>{
    const old=db.query('SELECT * FROM inventory_operations WHERE id=$1',[body.operationId]).rows[0];
    if(old){if(old.payload_hash!==hash||String(old.user_id)!==String(user.id))fail('Operation ID already used for a different request',409);return JSON.parse(old.result);}
    let loc;if(!['create','seed'].includes(body.action)){loc=location(db,site,body.locationId);if(body.expectedVersion!==loc.version)fail('Shelf changed. Reload Map before saving.',409);}
    let result;
    if(body.action==='seed'){
      if(db.query('SELECT id FROM locations WHERE site_id=$1 AND active=1 AND deleted_at IS NULL LIMIT 1',[site]).rows.length)fail('Map already has shelves. Reload Map before seeding.',409);
      const seeds=[['A1','Dry Storage',40,40,100,50,4,'#a5b4fc'],['A2','Dry Storage',40,110,100,50,4,'#a5b4fc'],['A3','Dry Storage',40,180,100,50,4,'#a5b4fc'],['B1','Refrigerated',220,40,90,60,3,'#6ee7b7'],['B2','Refrigerated',220,120,90,60,3,'#6ee7b7'],['C1','Frozen',400,40,80,55,2,'#93c5fd'],['C2','Frozen',400,115,80,55,2,'#93c5fd'],['D1','Receiving',600,40,120,70,1,'#fcd34d']];
      result={locationIds:seeds.map(([label,zone,x,y,w,h,levels,color])=>{const id=crypto.randomUUID();db.query('INSERT INTO locations(id,site_id,name,label,zone,x,y,w,h,levels,color,barcode) VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[id,site,label,zone,x,y,w,h,levels,color,'LOC-'+label]);return id;})};
    }else if(['create','update'].includes(body.action)){
      if(!body.shelf||typeof body.shelf!=='object'||Array.isArray(body.shelf))fail('Shelf fields required');
      const fields=shelfFields(body.shelf,loc),id=loc?.id||crypto.randomUUID(),keys=Object.keys(fields),values=Object.values(fields);
      db.query(`INSERT INTO locations(id,site_id,${keys.join(',')}) VALUES ($1,$2,${keys.map((_,i)=>'$'+(i+3)).join(',')})
        ON CONFLICT(id) DO UPDATE SET ${keys.map((k,i)=>k+'=$'+(i+3)).join(',')},updated_at=NOW()`,[id,site,...values]);
      if(loc&&fields.levels<loc.levels)db.query('UPDATE item_locations SET level_index=$2,updated_at=NOW() WHERE location_id=$1 AND deleted_at IS NULL AND (level_index>=$3 OR level_index<0)',[id,fields.levels-1,fields.levels]);
      result={location:location(db,site,id)};
    }else if(body.action==='delete'){
      db.query('UPDATE item_locations SET deleted_at=NOW(),updated_at=NOW() WHERE location_id=$1 AND deleted_at IS NULL',[loc.id]);
      db.query('UPDATE locations SET deleted_at=NOW(),updated_at=NOW() WHERE id=$1',[loc.id]);result={deletedId:loc.id};
    }else if(body.action==='assign'){
      if(!hasPermission(user,'items.edit'))fail('Missing permission: items.edit',403);
      if(!db.query('SELECT id FROM items WHERE id=$1 AND deleted_at IS NULL',[body.itemId]).rows.length)fail('Item not found',404);
      const level=number(body.levelIndex,'level',0,Math.max(1,loc.levels||1)-1,true),qty=number(body.qty,'placement quantity',0,Number.MAX_SAFE_INTEGER);
      const existing=db.query('SELECT id FROM item_locations WHERE item_id=$1 AND location_id=$2',[body.itemId,loc.id]).rows[0];
      const id=existing?.id||crypto.randomUUID();db.query(`INSERT INTO item_locations(id,item_id,location_id,level_index,qty) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(item_id,location_id) DO UPDATE SET level_index=$4,qty=$5,deleted_at=NULL,updated_at=NOW()`,[id,body.itemId,loc.id,level,qty]);result={placementId:id};
    }else fail('Unknown Map action');
    db.query('INSERT INTO inventory_operations(id,user_id,payload_hash,result) VALUES ($1,$2,$3,$4)',[body.operationId,String(user.id),hash,JSON.stringify(result)]);return result;
  });
}
module.exports={summary,shelfItems,search,mutate};
