'use strict';
const {app,BrowserWindow,Menu,dialog,ipcMain,utilityProcess,shell}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {choice}=require('./mode');
const root=app.getPath('userData');
const config=path.join(root,'connection.json');
const dir=path.join(root,'local-v3');
let window,chooser,worker,busy=false,quitting=false;
function create(options={}){
  const win=new BrowserWindow({width:1280,height:840,minWidth:640,minHeight:520,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:randomUUID(),...options}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.on('closed',()=>{if(window===win)app.quit();});
  return win;
}
function replace(next){
  const previous=window;
  window=next;
  previous?.destroy();
}
async function stop(){
  const child=worker;
  if(!child)return;
  worker=null;
  await new Promise(resolve=>{
    const timer=setTimeout(()=>child.kill(),12000);
    child.once('exit',()=>{clearTimeout(timer);resolve();});
    child.postMessage('stop');
  });
}
async function local(key){
  const runtime=app.isPackaged?process.resourcesPath:path.join(__dirname,'..');
  const cwd=path.join(runtime,'runtime/backend/server');
  const env={};
  for(const k of ['PATH','HOME','USERPROFILE','SystemRoot','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA'])
    if(process.env[k])env[k]=process.env[k];
  const child=worker=utilityProcess.fork(path.join(cwd,'local.js'),[],{cwd,env,serviceName:'IGS Local Server'});
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Local startup timed out.')),30000);
    child.once('message',m=>{clearTimeout(timer);m.error?reject(Error(m.error)):resolve(m.origin);});
    child.once('exit',()=>{
      clearTimeout(timer);
      if(worker!==child)return;
      worker=null;
      reject(Error('Local server stopped.'));
      if(!busy&&!quitting)showSetup('Local server stopped. Reopen your inventory.');
    });
    child.postMessage({dir,key});
  });
}
function menu(connected=false){
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform==='darwin'?[{role:'appMenu'}]:[]),
    {label:'Inventory',submenu:[
      {label:'Change mode / Reset connection…',enabled:connected,click:async()=>{
        if(busy)return;
        const {response}=await dialog.showMessageBox(window,{type:'question',buttons:['Cancel','Reset connection'],
          message:'Sign out and choose another mode?',detail:'Save your work first. Local inventory, backups and server records will be kept.',cancelId:0,defaultId:0});
        if(response!==1)return;
        busy=true;
        try{fs.rmSync(config,{force:true});await showSetup();}finally{busy=false;}
      }},
      {label:'Open local data folder',enabled:!!worker,click:()=>shell.openPath(dir)},
      {role:'quit'}]},
    {role:'editMenu'},{role:'viewMenu'}
  ]));
}
async function showSetup(error='',origin=''){
  const next=create({preload:path.join(__dirname,'preload.js')});
  chooser=next.webContents;
  chooser.on('will-navigate',e=>e.preventDefault());
  replace(next);
  await stop();
  menu();
  await next.loadFile(path.join(__dirname,'setup.html'));
  chooser.send('initial',{error,origin});
}
async function connect(input){
  if(busy)return;
  busy=true;
  let next;
  try{
    const settings=choice(input);
    const key=settings.mode==='local'?randomUUID():null;
    const origin=key?await local(key):settings.origin;
    next=create();
    next.hide();
    const wc=next.webContents;
    const ses=wc.session;
    const allowed=url=>{try{return new URL(url).origin===origin;}catch{return false;}};
    wc.on('will-navigate',(e,url)=>{if(!allowed(url))e.preventDefault();});
    ses.webRequest.onBeforeRequest((r,done)=>done({cancel:!allowed(r.url)&&!r.url.startsWith('data:')}));
    if(key)ses.webRequest.onBeforeSendHeaders((r,done)=>{
      if(allowed(r.url))r.requestHeaders['X-IGS-Desktop']=key;
      done({requestHeaders:r.requestHeaders});
    });
    ses.setPermissionRequestHandler((sender,permission,done,details)=>
      done(sender===wc&&permission==='media'&&allowed(details.requestingUrl)&&details.mediaTypes?.every(t=>t==='video')===true));
    const response=await ses.fetch(origin+'/api/ready',{redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok|| (await response.json()).database_version!==3)throw Error('Expected an IGS v3 server.');
    await next.loadURL(origin+'/app.html');
    fs.writeFileSync(config,JSON.stringify(settings),{mode:0o600});
    chooser=null;
    replace(next);
    next.show();
    menu(true);
  }catch(err){
    next?.destroy();
    await stop();
    const message='Could not open inventory. '+err.message;
    if(!chooser)await showSetup(message,input?.origin);
    return message;
  }finally{busy=false;}
}
ipcMain.handle('choose',(event,input)=>{
  if(event.sender===chooser&&event.senderFrame===chooser.mainFrame)return connect(input);
});
app.on('before-quit',e=>{
  if(worker&&!quitting){e.preventDefault();quitting=true;stop().finally(()=>app.quit());}
});
if(!app.requestSingleInstanceLock())app.quit();
else{
  app.on('second-instance',()=>{window?.restore();window?.focus();});
  app.whenReady().then(async()=>{
    let saved;
    try{saved=choice(JSON.parse(fs.readFileSync(config,'utf8')));}catch{}
    if(saved)await connect(saved);else await showSetup();
  });
}
