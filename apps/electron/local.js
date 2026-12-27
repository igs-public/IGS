'use strict';
// Runs inside the staged backend, in its own Electron utility process.
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const express=require('express');
const port=process.parentPort;
async function start({dir,key}){
  const backups=path.join(dir,'backups'), imports=path.join(dir,'imports');
  for(const folder of [backups,imports])fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const file=path.join(dir,'igs-inventory.sqlite');
  const secret=path.join(dir,'backup-password.txt');
  if(!fs.existsSync(secret)){
    if(fs.existsSync(file)||fs.readdirSync(backups).length)throw Error('Restore backup-password.txt before continuing.');
    fs.writeFileSync(secret,randomBytes(32).toString('base64url'),{mode:0o600,flag:'wx'});
  }
  const password=fs.readFileSync(secret,'utf8').trim();
  if(!password)throw Error('Missing backup password');
  Object.assign(process.env,{NODE_ENV:'production',IGS_DATA_DIR:dir,IGS_V3:'1',SQLITE_DB_PATH:file,
    SESSION_SECRET:randomBytes(48).toString('hex'),IGS_CSRF_PROTECTION:'true',
    IGS_AUTO_BACKUP_DIR:backups,IGS_BACKUP_PASSWORD:password});
  const store={db:require('./v3/store').openStore(file),dir:imports};
  const {prepareApp,closeServer}=require('./index');
  const app=express();
  app.use((req,res,next)=>{
    if(req.headers.host!=='127.0.0.1:'+req.socket.localPort || req.headers['x-igs-desktop']!==key)
      return res.sendStatus(403);
    delete req.headers['x-igs-desktop'];
    res.set('X-Frame-Options','SAMEORIGIN');
    next();
  });
  app.use(express.static(path.resolve(__dirname,'../../frontend'),{index:'app.html'}));
  app.use(await prepareApp({v3:store}));
  const server=app.listen(0,'127.0.0.1',()=>{
    require('./v3/backup').schedule(store,backups,password);
    port.postMessage({origin:'http://127.0.0.1:'+server.address().port});
  });
  server.once('error',fail);
  port.once('message',async()=>{
    await closeServer(server,require('./db/pool'));
    store.db.close();
    process.exit(0);
  });
}
function fail(error){console.error(error);port.postMessage({error:error.message});process.exitCode=1;}
port.once('message',({data})=>start(data).catch(fail));
