'use strict';
const crypto=require('node:crypto');
const { fail } = require('../validation/input');
const effective="CASE WHEN printed_at IS NOT NULL THEN 'printed' WHEN failed_at IS NOT NULL THEN 'failed' WHEN claimed_by IS NOT NULL OR claimed_at IS NOT NULL THEN 'claimed' WHEN status IN ('printed','failed','claimed') THEN status ELSE 'pending' END";
const version=row=>crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
const actor=user=>String(user.id);
const owns=(row,user)=>{try{return JSON.parse(row.claimed_by).user===actor(user);}catch{return Array.isArray(user.permissions)&&user.permissions.includes('*');}};
function decode(row,user){if(!row)return row;const out={...row,status:row.effective_status||row.status,version:version(row)};delete out.effective_status;try{out.label_data=typeof row.label_data==='string'?JSON.parse(row.label_data):row.label_data;}catch{out.label_data={};}out.canResolve=owns(row,user);out.claimToken=out.canResolve?row.claimed_by:null;return out;}
function config(db){const raw={};for(const row of db.query("SELECT key,value FROM settings WHERE key IN ('labelWidth','labelHeight','barcodeFormat','labelFields')").rows){raw[row.key]=row.value;}
 const dim=(v,f)=>Number.isFinite(Number(v))&&Number(v)>=5&&Number(v)<=300?Number(v):f;
 const fields={name:true,sku:true,price:true,barcode:true,qr:true,location:true,caseQty:true};for(const key of Object.keys(fields))if(typeof raw.labelFields?.[key]==='boolean')fields[key]=raw.labelFields[key];
 return{width:dim(raw.labelWidth,57),height:dim(raw.labelHeight,32),barcodeFormat:typeof raw.barcodeFormat==='string'&&/^[A-Z0-9]{1,20}$/i.test(raw.barcodeFormat)?raw.barcodeFormat:'CODE128',fields};}
function selected(db,siteId,id,deleted=false){const row=db.query(`SELECT *,${effective} effective_status FROM print_queue WHERE id=$1 AND site_id=$2${deleted?'':' AND deleted_at IS NULL'}`,[id,siteId]).rows[0];if(!row)fail('Print job not found',404);return row;}
function paging(db,siteId,query,user){const page=Number(query.page??1),perPage=Number(query.perPage??25),status=query.status||'pending';if(!['all','pending','printed','failed','claimed'].includes(status)||!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(perPage)||perPage<1||perPage>100)fail('Invalid print queue page');
 return db.transaction(()=>{const counts={all:0,pending:0,printed:0,failed:0,claimed:0};for(const r of db.query(`SELECT ${effective} state,COUNT(*) n FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL GROUP BY ${effective}`,[siteId]).rows){counts[r.state]=r.n;counts.all+=r.n;}
 const total=counts[status],current=Math.min(page,Math.max(1,Math.ceil(total/perPage))),filter=status==='all'?'':` AND (${effective})=$4`;
 const jobs=db.query(`SELECT *,${effective} effective_status FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL${filter} ORDER BY enqueued_at DESC,id DESC LIMIT $2 OFFSET $3`,status==='all'?[siteId,perPage,(current-1)*perPage]:[siteId,perPage,(current-1)*perPage,status]).rows;
 return{jobs:jobs.map(r=>decode(r,user)),counts,total,page:current,perPage,asOf:new Date().toISOString(),config:config(db)};});}
function copies(value=1){if(!['string','number'].includes(typeof value)||!String(value).trim()||!Number.isSafeInteger(Number(value))||Number(value)<1||Number(value)>100)fail('Copies must be a whole number from 1 to 100');return Number(value);}
function label(value){if(typeof value==='string'){try{value=JSON.parse(value);}catch{fail('Invalid label data');}}if(!value||typeof value!=='object'||Array.isArray(value)||JSON.stringify(value).length>20000)fail('Invalid label data');for(const v of Object.values(value))if(v!=null&&!['string','number','boolean'].includes(typeof v))fail('Label fields must be text or numbers');return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))));}
function enqueue(db,siteId,body,user){if(typeof body.id!=='string'||!body.id||body.id.length>200)fail('id required');if(body.site_id&&body.site_id!==siteId)fail('Request site does not match the active site',403);const count=copies(body.copies),json=label(body.label_data??{}),item=body.item_id||null;
 if(body.status&&body.status!=='pending')fail('New print jobs must be pending');return db.transaction(()=>{const old=db.query('SELECT * FROM print_queue WHERE id=$1',[body.id]).rows[0];if(old){if(old.site_id!==siteId)fail('Print job not found',404);if(old.item_id!==item||old.copies!==count||label(old.label_data)!==json)fail('Print job ID already used for different labels',409);return{replayed:true,job:decode(selected(db,siteId,old.id,true),user)};}
 db.query('INSERT INTO print_queue(id,site_id,item_id,label_data,copies,requested_by) VALUES($1,$2,$3,$4,$5,$6)',[body.id,siteId,item,json,count,actor(user)]);return{replayed:false,job:decode(selected(db,siteId,body.id),user)};});}
function cutoff(value){if(typeof value!=='string'||!Number.isFinite(Date.parse(value))||Date.parse(value)>Date.now()+60000)fail('Invalid queue snapshot');return new Date(value).toISOString();}
function rowsFor(db,siteId,jobs){if(!Array.isArray(jobs)||!jobs.length||jobs.length>200||new Set(jobs.map(j=>j?.id)).size!==jobs.length)fail('Select between 1 and 200 jobs');return jobs.map(j=>{const row=selected(db,siteId,j.id);if(j.version!==version(row))fail('The queue changed. Refresh before trying again.',409);return row;});}
function transition(db,row,status,now,token=null,error=null){db.query('UPDATE print_queue SET status=$2,claimed_by=$3,claimed_at=$4,printed_at=$5,failed_at=$6,error_msg=$7,updated_at=$8 WHERE id=$1',[row.id,status,token,status==='claimed'?now:null,status==='printed'?now:null,status==='failed'?now:null,error,now]);}
function action(db,siteId,body,user){if(body.siteId&&body.siteId!==siteId)fail('Active site changed. Reload Print.',409);if(typeof body.operationId!=='string'||!body.operationId||body.operationId.length>100)fail('operationId required');const hash=crypto.createHash('sha256').update(JSON.stringify({...body,siteId})).digest('hex');
 return db.transaction(()=>{const previous=db.query('SELECT * FROM inventory_operations WHERE id=$1',[body.operationId]).rows[0];if(previous){if(previous.payload_hash!==hash||previous.user_id!==actor(user))fail('Operation ID already used for another request',409);return JSON.parse(previous.result);}
 const now=new Date().toISOString();let result;
 if(body.action==='reserve'){
  let rows;if(body.allPending){const asOf=cutoff(body.asOf);rows=db.query(`SELECT *,${effective} effective_status FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL AND (${effective})='pending' AND enqueued_at<=$2 ORDER BY enqueued_at,id LIMIT 201`,[siteId,asOf]).rows;}else rows=rowsFor(db,siteId,body.jobs);
  if(!rows.length)fail('No pending labels to print',409);if(rows.length>200)fail('Select at most 200 jobs per print');if(rows.some(r=>r.effective_status!=='pending'))fail('A job is already claimed or completed',409);
  const total=rows.reduce((n,r)=>n+copies(r.copies),0);if(total>500)fail('Print at most 500 labels at a time. Select a smaller batch.');
  const token=JSON.stringify({user:actor(user),operation:body.operationId});for(const row of rows)transition(db,row,'claimed',now,token);
  result={claimToken:token,total,jobs:rows.map(r=>decode(selected(db,siteId,r.id),user))};
 }else if(body.action==='complete'||body.action==='release'){
  if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>200||new Set(body.ids).size!==body.ids.length)fail('Invalid print job IDs');
  const rows=body.ids.map(id=>selected(db,siteId,id));for(const row of rows)if(row.effective_status!=='claimed'||!owns(row,user)||row.claimed_by!==body.claimToken)fail('Print claim changed or belongs to another user',409);
  for(const row of rows)transition(db,row,body.action==='complete'?'printed':'pending',now);result={count:rows.length};
 }else if(body.action==='requeue'||body.action==='delete'){
  const rows=rowsFor(db,siteId,body.jobs);for(const row of rows){if(row.effective_status==='claimed')fail('Confirm completion or release the print claim first',409);if(body.action==='requeue')transition(db,row,'pending',now);else db.query('UPDATE print_queue SET deleted_at=$2,updated_at=$2 WHERE id=$1',[row.id,now]);}result={count:rows.length};
 }else if(body.action==='clearPrinted'){
  const asOf=cutoff(body.asOf);result={count:db.query(`UPDATE print_queue SET deleted_at=$2,updated_at=$2 WHERE site_id=$1 AND deleted_at IS NULL AND (${effective})='printed' AND COALESCE(printed_at,updated_at)<=$3 RETURNING id`,[siteId,now,asOf]).rows.length};
 }else fail('Unknown print action');
 db.query('INSERT INTO inventory_operations(id,user_id,payload_hash,result) VALUES($1,$2,$3,$4)',[body.operationId,actor(user),hash,JSON.stringify(result)]);return result;
 });}
module.exports={effective,version,owns,decode,config,selected,paging,copies,label,enqueue,action,transition,fail};
