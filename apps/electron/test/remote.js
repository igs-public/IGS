'use strict';
// Run the packaged desktop smoke test against an independent v3 database.
// The runtime directory is staged by build.js for this runner's OS and CPU.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createRequire}=require('node:module');
const runtime=path.resolve(__dirname,'../runtime');
const backend=createRequire(path.join(runtime,'backend/server/package.json'));

async function run(){
  const executable=path.resolve(process.argv[2]);
  const originalDir=process.cwd();
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'igs-remote-'));
  const file=path.join(dir,'igs-inventory.sqlite');
  const backups=path.join(dir,'backups');
  fs.mkdirSync(backups);
  // The server loads .env relative to cwd. Never read the operator's file.
  process.chdir(dir);
  for(const name of Object.keys(process.env)){
    if(/^(IGS_|SESSION_|SQLITE_|DATABASE_URL$|DISABLE_AUTH$|TRUST_PROXY$)/.test(name))delete process.env[name];
  }
  const clientEnv={...process.env};
  Object.assign(process.env,{NODE_ENV:'production',IGS_V3:'1',IGS_DATA_DIR:dir,SQLITE_DB_PATH:file,
    SESSION_SECRET:randomUUID()+randomUUID(),IGS_CSRF_PROTECTION:'true',IGS_AUTO_BACKUP_DIR:backups,IGS_BACKUP_PASSWORD:randomUUID()});
  const express=backend('express');
  const store={db:backend('./v3/store').openStore(file),dir:path.join(dir,'imports')};
  const {prepareApp,closeServer}=backend('./index');
  const app=express();
  let server;
  try{
    app.use(express.static(path.join(runtime,'frontend')));
    app.use(await prepareApp({v3:store}));
    server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const child=spawn(process.execPath,[path.join(__dirname,'smoke.js'),executable],
      {stdio:'inherit',env:{...clientEnv,IGS_TEST_SERVER:origin,IGS_TEST_PRIVATE_REMOTE:'1'}});
    const [code]=await once(child,'exit');
    if(code!==0)throw Error('Desktop smoke test failed');
  }finally{
    if(server)await closeServer(server,backend('./db/pool'));
    store.db.close();
    process.chdir(originalDir);
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
