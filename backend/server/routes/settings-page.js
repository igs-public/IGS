'use strict';
const crypto=require('node:crypto');
const { fail } = require('../validation/input');
const PRINT_KEYS=['labelWidth','labelHeight','barcodeFormat','labelFields'];
const UI_KEYS=[...PRINT_KEYS,'discardReasons','expiryWarningDays','idleTimeoutMinutes','retentionStockLog','retentionDiscards','retentionConsumption','retentionSyncLog'];
const version=row=>row?crypto.createHash('sha256').update(JSON.stringify([row.value,row.updated_at])).digest('hex'):null;
function snapshot(db,printingOnly=false){const values={},versions={};for(const r of db.query('SELECT key,value,updated_at FROM settings ORDER BY key').rows){if(printingOnly&&!PRINT_KEYS.includes(r.key))continue;values[r.key]=r.value;versions[r.key]=version(r);}return{values,versions};}
function validate(key,value){
 const ranges={expiryWarningDays:[1,365],idleTimeoutMinutes:[1,120],labelWidth:[10,200],labelHeight:[10,200]};
 if(ranges[key]){const [min,max]=ranges[key];if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(!key.startsWith('label')&&!Number.isInteger(value)))fail(`${key} must be ${key.startsWith('label')?'a number':'a whole number'} from ${min} to ${max}`);}
 if(key.startsWith('retention')&&UI_KEYS.includes(key)&&value!==null&&(!Number.isInteger(value)||value<7||value>3650))fail('Retention days must be a whole number from 7 to 3650, or blank');
 if(key==='barcodeFormat'&&!['CODE128','EAN13','EAN8','UPC','UPC_E','CODE39','ITF14'].includes(value))fail('Unsupported barcode format');
 if(key==='labelFields'&&(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([k,v])=>!['name','sku','price','barcode','qr','location','caseQty'].includes(k)||typeof v!=='boolean')))fail('Invalid label fields');
 if(key==='discardReasons'&&(!Array.isArray(value)||value.length>200||value.some(v=>typeof v!=='string'||!v.trim()||v.length>200)||new Set(value.map(v=>v.trim().toLowerCase())).size!==value.length))fail('Discard reasons must be unique non-empty text values');
 if(key==='branding')fail('Use the branding settings endpoint');
 if(typeof key!=='string'||!key||key.length>100||value===undefined||JSON.stringify(value).length>100000)fail('Invalid setting');
 return value;
}
function batch(db,body,userId){
 if(typeof body.operationId!=='string'||!body.operationId||body.operationId.length>100)fail('operationId required');
 if(!body.changes||typeof body.changes!=='object'||Array.isArray(body.changes)||!Object.keys(body.changes).length||Object.keys(body.changes).length>20)fail('Invalid settings group');
 for(const [key,value] of Object.entries(body.changes)){if(!UI_KEYS.includes(key))fail('Unsupported settings group key');validate(key,value);}
 const hash=crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
 return db.transaction(()=>{
  const old=db.query('SELECT * FROM inventory_operations WHERE id=$1',[body.operationId]).rows[0];if(old){if(old.payload_hash!==hash||String(old.user_id)!==String(userId))fail('Operation ID already used for another request',409);return JSON.parse(old.result);}
  for(const key of Object.keys(body.changes)){const row=db.query('SELECT value,updated_at FROM settings WHERE key=$1',[key]).rows[0];if(!Object.hasOwn(body.expectedVersions||{},key)||body.expectedVersions[key]!==version(row))fail('These settings changed in another session. Reload this section before saving.',409);}
  for(const [key,value]of Object.entries(body.changes))db.query('INSERT INTO settings(key,value,updated_at) VALUES($1,$2,NOW()) ON CONFLICT(key) DO UPDATE SET value=$2,updated_at=NOW()',[key,JSON.stringify(value)]);
  const all=snapshot(db),result={values:{},versions:{}};for(const key of Object.keys(body.changes)){result.values[key]=all.values[key];result.versions[key]=all.versions[key];}
  db.query('INSERT INTO inventory_operations(id,user_id,payload_hash,result) VALUES($1,$2,$3,$4)',[body.operationId,String(userId),hash,JSON.stringify(result)]);return result;
 });
}
function suppliers(db,query){const perPage=Number(query.perPage??25),page=Number(query.page??1),q=String(query.q||'').trim();if(!Number.isSafeInteger(perPage)||perPage<1||perPage>100||!Number.isSafeInteger(page)||page<1||q.length>100)fail('Invalid supplier page');
 return db.transaction(()=>{const needle='%'+q.replace(/[\\%_]/g,'\\$&')+'%',filter="deleted_at IS NULL AND (name LIKE $1 ESCAPE '\\' OR COALESCE(contact,'') LIKE $1 ESCAPE '\\')",total=db.query(`SELECT COUNT(*) n FROM suppliers WHERE ${filter}`,[needle]).rows[0].n,current=Math.min(page,Math.max(1,Math.ceil(total/perPage)));
 const rows=db.query(`SELECT * FROM suppliers WHERE ${filter} ORDER BY name COLLATE NOCASE,id LIMIT $2 OFFSET $3`,[needle,perPage,(current-1)*perPage]).rows;return{rows,total,page:current,perPage};});}
module.exports={snapshot,batch,validate,suppliers};
