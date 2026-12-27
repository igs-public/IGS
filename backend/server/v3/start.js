'use strict';
const path=require('node:path');
const {openStore}=require('./store');
const {schedule}=require('./backup');

async function main() {
  const data=process.env.IGS_DATA_DIR;
  if(process.env.IGS_V3!=='1'||!data||!process.env.IGS_BACKUP_PASSWORD ||
    path.resolve(process.env.SQLITE_DB_PATH)!==path.resolve(data,'igs-inventory.sqlite')) {
    throw new Error('Use the dedicated v3 Compose configuration');
  }
  const store={db:openStore(process.env.SQLITE_DB_PATH),dir:path.join(data,'imports')};
  const {startServer,installSignalHandlers}=require('../index');
  const server=await startServer({v3:store,localSetupDir:process.env.IGS_LOCAL_SETUP_DIR});
  server.on('close',()=>store.db.close());
  installSignalHandlers(server,require('../db/pool'));
  schedule(store,process.env.IGS_AUTO_BACKUP_DIR,process.env.IGS_BACKUP_PASSWORD);
}
main().catch(err=>{console.error(err);process.exit(1);});
