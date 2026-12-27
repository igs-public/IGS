'use strict';
const { _electron }=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'igs-desktop-'));
const password=randomUUID();
let client;
async function launch(){
  const packaged=process.argv[2];
  client=await _electron.launch({executablePath:packaged||require('electron'),
    args:[...(packaged?[]:[path.resolve(__dirname,'..')]),'--user-data-dir='+profile],timeout:20000});
  client.process().stderr.on('data',s=>console.log(String(s).slice(0,450)));
  assert.equal(fs.realpathSync(await client.evaluate(({app})=>app.getPath('userData'))),fs.realpathSync(profile));
  const page=await client.firstWindow({timeout:30000});
  page.setDefaultTimeout(25000);
  return page;
}
async function login(page,setup){
  await page.waitForSelector('#loginSubmit:enabled');
  if(setup){
    await page.fill('#displayName','QA');
    await page.fill('#confirmPassword',password);
  }
  await page.fill('#username','desktop-test');
  await page.fill('#password',password);
  await page.click('#loginSubmit');
  await page.locator('nav.navbar').waitFor();
  await page.click('.navbar-links [href="#inventory"]');
  await page.waitForSelector('#btn-add-item');
}
async function reset(){
  const opened=client.waitForEvent('window',{timeout:10000});
  await client.evaluate(({Menu,dialog})=>{
    dialog.showMessageBox=async()=>({response:1});
    Menu.getApplicationMenu().items.find(i=>i.label==='Inventory').submenu.items[0].click();
  });
  const page=await opened;
  await page.waitForSelector('#url',{timeout:10000});
  return page;
}
async function select(page,mode){
  const opened=client.waitForEvent('window',{timeout:30000});
  await page.click('button[value='+mode+']');
  const next=await opened;
  next.setDefaultTimeout(25000);
  try{await next.waitForSelector('#loginSubmit:enabled');}
  catch(err){if(!page.isClosed())console.log(await page.textContent('#error'));throw err;}
  return next;
}
async function run(){
  let page=await launch();
  page=await select(page,'local');
  const origin=new URL(page.url()).origin;
  assert.equal((await fetch(origin+'/api/ready')).status,403);
  const notices=await page.evaluate(async()=> (await fetch('/licenses.html')).text());
  assert.match(notices,/igs-source\.zip/);
  assert(!fs.existsSync(path.resolve(__dirname,'../runtime/frontend/igs-source.zip')));
  await login(page,true);
  await page.click('#btn-add-item');
  await page.fill('dialog [name=name]','Desktop milk');
  await page.fill('dialog [name=barcode]','4859123456789');
  await page.click('#submit');
  await page.getByText('Desktop milk',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Photo',exact:true}).click();
  await page.setInputFiles('dialog [type=file]',path.resolve(__dirname,'../../../frontend/icons/icon-192.png'));
  await page.click('#submit');
  await page.waitForFunction(()=>document.querySelector('#inventory-tbody img')?.naturalWidth>0);
  await page.goto(origin+'/app.html#settings');
  await page.click("[data-tab=data]");
  await page.getByRole('button',{name:'Create verified backup'}).click();
  await page.getByText(/Verified manual-/).waitFor();
  assert(fs.readdirSync(path.join(profile,'local-v3/backups')).some(f=>f.startsWith('manual-')));
  console.log('Created local account, item, photo and verified backup');
  await client.close();
  page=await launch();
  await login(page,false);
  await page.getByText('Desktop milk',{exact:true}).first().waitFor();
  console.log('Local inventory persisted');
  const local=new URL(page.url()).origin;
  page=await reset();
  await assert.rejects(fetch(local+'/api/ready'));
  assert(!fs.existsSync(path.join(profile,'connection.json')));
  assert(fs.existsSync(path.join(profile,'local-v3/igs-inventory.sqlite')));
  if(process.env.IGS_TEST_SERVER){
    await page.fill('#url',process.env.IGS_TEST_SERVER);
    page=await select(page,'remote');
    assert.equal(new URL(page.url()).origin,process.env.IGS_TEST_SERVER);
    console.log('Remote login loaded');
    if(process.env.IGS_TEST_PRIVATE_REMOTE==='1'){
      assert.equal(new URL(page.url()).hostname,'127.0.0.1');
      await login(page,true);
      await page.waitForSelector('#inventory-tbody');
      assert.equal(await page.getByText('Desktop milk',{exact:true}).count(),0);
      console.log('Independent remote account and inventory verified');
    }
    page=await reset();
  }
  page=await select(page,'local');
  await login(page,false);
  await page.getByText('Desktop milk',{exact:true}).first().waitFor();
  console.log('Reset kept local data and stopped previous server');
}
run().catch(err=>{console.error(err);process.exitCode=1;}).finally(async()=>{
  await client?.close();
  fs.rmSync(profile,{recursive:true,force:true});
});
