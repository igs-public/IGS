#!/bin/sh
# Keep manual and pre-update snapshots outside the automatic rotation.
set -eu
cd "$(dirname "$0")/../.."
docker compose exec -T api node --no-warnings <<'NODE'
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {archive}=require('./v3/backup');
const db=new DatabaseSync(process.env.SQLITE_DB_PATH,{readOnly:true});
archive({db,dir:'/data/imports'},process.env.IGS_BACKUP_PASSWORD).then(bytes=>{
  const file='/backups/manual-'+Date.now()+'.igsbackup';
  fs.writeFileSync(file+'.partial',bytes,{flag:'wx',mode:0o600,flush:true});
  fs.renameSync(file+'.partial',file);
  console.log('Verified backup',file,bytes.length,'bytes');
}).finally(()=>db.close());
NODE
