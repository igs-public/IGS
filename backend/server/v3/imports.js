'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {gzipSync,gunzipSync}=require('node:zlib');
const {parseFile}=require('./parser');
const {check}=require('./actions');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function imports(db,ledger,dir) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return (input,actor)=>{
    check(typeof input.name==='string' && input.name.length<=180 && !/[\\/\0]/.test(input.name),'Invalid filename');
    check(typeof input.content==='string' && input.content.length<=16*1024*1024,'Choose a file up to 12 MiB');
    const bytes=Buffer.from(input.content,'base64');
    let file;
    if(input.name==='manual.json'){
      try{file=require('./manual')(db,bytes,input.supplier,digest(bytes));}
      catch(err){check(false,err.status?err.message:'Check the manual invoice');}
    }else try { file=parseFile(bytes,input.name,input.supplier,input.cartons===true); }
    catch { check(false,'Check the report format, dates, quantities and supplier'); }
    const old=db.prepare('SELECT id FROM import_batches WHERE file_hash=?').get(file.hash);
    if(old) return {id:old.id,duplicate:true};
    file.receive=input.receive===true;
    file.matches=input.matches??{};
    const revision=db.prepare(`SELECT (SELECT count(*) FROM operation_receipts) AS writes,
      (SELECT max(id) FROM import_batches) AS last`).get();
    const key=digest(JSON.stringify([file.hash,file.supplier,file.receive,file.matches,input.cartons,actor,revision]));
    if(!input.previewKey) return {...ledger.post(file,actor,true),previewKey:key,date:file.date,rows:file.rows.length};
    check(input.previewKey===key,'Data changed. Preview the file again.',409);
    const target=path.join(dir,file.hash+'.gz');
    const pending=target+'.'+randomUUID();
    let created=false;
    try {
      if(!fs.existsSync(target)) {
        fs.writeFileSync(pending,gzipSync(bytes),{flag:'wx',mode:0o600,flush:true});
        fs.renameSync(pending,target);
        created=true;
      }
      check(digest(gunzipSync(fs.readFileSync(target)))===file.hash,'Archive verification failed');
      return ledger.post(file,actor);
    } catch(error) {
      if(created) fs.rmSync(target,{force:true});
      throw error;
    } finally {
      fs.rmSync(pending,{force:true});
    }
  };
}
module.exports={imports};
