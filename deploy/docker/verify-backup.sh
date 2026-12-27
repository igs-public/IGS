#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
docker compose exec -T api node --no-warnings - "${1:-}" <<'NODE'
const fs=require('node:fs');
const {restore}=require('./v3/backup');
const files=fs.readdirSync('/backups').filter(name=>name.endsWith('.igsbackup'));
const file=process.argv[2]||files.sort((a,b)=>fs.statSync('/backups/'+b).mtimeMs-fs.statSync('/backups/'+a).mtimeMs)[0];
if(!files.includes(file)) throw Error('Provide an existing backup filename');
const root=fs.mkdtempSync('/tmp/verify-');
try{
  restore(fs.readFileSync('/backups/'+file),process.env.IGS_BACKUP_PASSWORD,root+'/data');
  console.log('Restored and verified',file);
}finally{fs.rmSync(root,{recursive:true,force:true});}
NODE
