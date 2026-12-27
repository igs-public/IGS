'use strict';
const {backup,DatabaseSync}=require('node:sqlite');
const {gzipSync,gunzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {encryptArchive,decryptArchive}=require('../services/recovery');
const magic=Buffer.from('IGSB3');

function sources(db,dir) {
  const files={};
  for(const {file_hash:hash} of db.prepare('SELECT file_hash FROM import_batches').all()) {
    if(!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid archive path');
    const bytes=fs.readFileSync(path.join(dir,hash+'.gz'));
    if(createHash('sha256').update(gunzipSync(bytes)).digest('hex')!==hash) throw new Error('Damaged source');
    files[hash]=bytes.toString('base64');
  }
  return files;
}

// Restore into a new directory only. Never replace an existing data volume.
function restore(bytes,password,destination) {
  const data=JSON.parse(gunzipSync(decryptArchive(bytes,password,magic),{maxOutputLength:512*1024*1024}));
  fs.mkdirSync(destination,{mode:0o700});
  const filename=path.join(destination,'igs-inventory.sqlite'),dir=path.join(destination,'imports');
  fs.mkdirSync(dir,{mode:0o700});
  fs.writeFileSync(filename,Buffer.from(data.database,'base64'),{mode:0o600,flag:'wx'});
  for(const [hash,content] of Object.entries(data.files)) {
    if(!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid source hash');
    fs.writeFileSync(path.join(dir,hash+'.gz'),Buffer.from(content,'base64'),{mode:0o600,flag:'wx'});
  }
  const db=new DatabaseSync(filename,{readOnly:true});
  try {
    if(db.prepare('PRAGMA application_id').get().application_id!==1229411123 ||
       db.prepare('PRAGMA user_version').get().user_version!==3 ||
       db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok' ||
       db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Database verification failed');
    sources(db,dir);
  } finally {db.close();}
}

async function archive(store,password) {
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'igs-v3-'));
  try {
    const filename=path.join(scratch,'db.sqlite');
    await backup(store.db,filename);
    const snapshot=new DatabaseSync(filename);
    let files;
    try {
      snapshot.exec('DELETE FROM session; PRAGMA wal_checkpoint(TRUNCATE)');
      files=sources(snapshot,store.dir);
    } finally {snapshot.close();}
    const bytes=encryptArchive(gzipSync(JSON.stringify({database:fs.readFileSync(filename,'base64'),files})),password,magic);
    restore(bytes,password,path.join(scratch,'verify'));
    return bytes;
  } finally {fs.rmSync(scratch,{recursive:true,force:true});}
}

// A successful publication must precede rotation. Manual and partial files
// are outside this retention policy.
async function dailyBackup(store,folder,password,now=Date.now()) {
  if (!store.db.prepare('SELECT 1 FROM users LIMIT 1').get()) return;
  const names=fs.readdirSync(folder).filter(f=>/^v3-\d{13}\.igsbackup$/.test(f)).sort().reverse();
  if(names.length && now-Number(names[0].slice(3,16))<86400000) return;
  const bytes=await archive(store,password);
  const target=path.join(folder,'v3-'+now+'.igsbackup');
  const partial=target+'.partial';
  try {
    fs.writeFileSync(partial,bytes,{mode:0o600,flush:true,flag:'wx'});
    fs.renameSync(partial,target);
  } catch(error) {
    if(error.code!=='EEXIST') fs.rmSync(partial,{force:true});
    throw error;
  }
  for(const name of names.slice(6)) fs.unlinkSync(path.join(folder,name));
}

function schedule(store,folder,password) {
  let busy=false;
  async function check() {
    if(busy) return;
    busy=true;
    try {await dailyBackup(store,folder,password);}
    catch(error) {console.error('V3 backup failed',error.message);}
    finally {busy=false;}
  }
  check();
  setInterval(check,60000).unref();
}
module.exports={archive,restore,schedule,dailyBackup};
