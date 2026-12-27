'use strict';

// Offline operation only. A restored directory must never overwrite another store.
const fs=require('node:fs');
const path=require('node:path');
const {restore}=require('./backup');
const [source,target]=process.argv.slice(2);
if(!source||!target||!process.env.IGS_BACKUP_PASSWORD) {
  throw new Error('Provide an archive, a new directory and IGS_BACKUP_PASSWORD');
}
const destination=path.resolve(target);
const scratch=fs.mkdtempSync(path.join(path.dirname(destination),'.igs-restore-'));
try {
  const staged=path.join(scratch,'data');
  restore(fs.readFileSync(source),process.env.IGS_BACKUP_PASSWORD,staged);
  fs.mkdirSync(destination,{mode:0o700});
  fs.renameSync(staged,destination);
  console.log('Verified database and source files restored to',destination);
} finally {
  fs.rmSync(scratch,{recursive:true,force:true});
}
