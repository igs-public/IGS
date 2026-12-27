'use strict';
// Independent cookie jars and one TCP connection per simulated device.
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {setTimeout:wait}=require('node:timers/promises');
const mode=process.argv[2];
const duration={smoke:1/60,soak:2,overnight:8}[mode]||0;
const {execFileSync}=require('node:child_process');
const sizes=mode==='stress'?[5,10]:[2,3];
const output=process.env.IGS_TEST_OUTPUT;
const agents=[];
const action=(action,data={})=>({operationId:randomUUID(),action,...data});
let stats;

function session(){
  const agent=new http.Agent({keepAlive:true,maxSockets:1});
  agents.push(agent);
  const user={cookie:'',csrf:''};
  user.request=(route,body,allowed=[200,201],actor=user)=>new Promise((resolve,reject)=>{
    const start=performance.now();
    const req=http.request({
      host:'127.0.0.1',port:Number(process.env.IGS_TEST_PORT),path:'/api/'+route,agent,
      method:body?'POST':'GET',headers:{cookie:actor.cookie,'X-CSRF-Token':actor.csrf,'Content-Type':'application/json'}
    },res=>{
      const port=res.socket.localPort;
      let text='';
      res.setEncoding('utf8');
      res.on('data',chunk=>text+=chunk);
      res.on('error',reject);
      res.on('end',()=>{
        try{
          if(res.headers['set-cookie'])actor.cookie=res.headers['set-cookie'][0].split(';')[0];
          const result=JSON.parse(text),status=res.statusCode;
          assert(allowed.includes(status),route+' '+status+' '+result.error);
          if(status===409)assert.match(result.error,/Stock changed/);
          if(stats){
            stats.times.push(performance.now()-start);
            if(status===409)stats.conflicts++;
          }
          resolve({result,status,port});
        }catch(err){reject(err);}
      });
    });
    req.on('error',reject);
    req.setTimeout(15000,()=>req.destroy(Error('API timeout')));
    req.end(body?JSON.stringify(body):undefined);
  });
  user.refresh=async()=>user.csrf=(await user.request('auth/csrf')).result.data.token;
  return user;
}

async function seedCatalogue(admin){
  const supplier=(await admin.request('v3/actions',action('supplier',{name:'Test supplier'}))).result.id;
  const csv=['Invoice_No,Invoice_Delivery_Date,Category,Item_UPC,Item_SKU,Pack,Size,Description,Qty_Shipped,Cust_Cost_Each,Cust_Cost_Extended'];
  for(let i=0;i<3000;i++)csv.push('01,06/01/2026,1,'+(100000000001+i)+',A'+i+',6,1 CT,Item '+i+',2,15,30');
  const input={supplier,receive:true,content:Buffer.from(csv.join('\n')).toString('base64'),name:'seed.csv'};
  const {previewKey,rows}=(await admin.request('v3/imports',input)).result;
  assert.equal(rows,3000);
  assert(previewKey);
  await admin.request('v3/imports',{...input,previewKey});
  assert.equal((await admin.request('v3/imports',input)).result.duplicate,true);
  return supplier;
}

async function exercise(clients,supplier){
  const n=clients.length,admin=clients[0],name='Concurrent-'+n;
  const item=(await admin.request('v3/actions',action('item',{name,unit:'each'}))).result.id;
  const start=performance.now();
  let rounds=0,revision=0,quantity=0;
  stats={conflicts:0,times:[]};
  async function wave(fn){
    const responses=await Promise.all(clients.map(fn));
    assert.equal(new Set(responses.map(r=>r.port)).size,n);
    return responses;
  }
  async function check(){
    const rows=await wave(c=>c.request('v3/inventory?q='+name));
    const first=rows[0].result.items[0];
    assert.equal(first.id,item);
    assert.equal(first.quantity,quantity);
    assert(first.revision>revision);
    for(const row of rows)assert.deepEqual(row.result.items[0],first);
    revision=first.revision;
  }
  function report(){
    const times=stats.times.slice().sort((a,b)=>a-b);
    const summary={clients:n,rounds,quantity,item,revision,requests:times.length,conflicts:stats.conflicts,
      elapsedMs:Math.round(performance.now()-start),p95ms:Math.ceil(times[Math.ceil(.95*times.length)-1]),maxMs:Math.ceil(times.at(-1))};
    if(duration){
      const status=execFileSync('docker',['exec',process.env.IGS_TEST_API,'cat','/proc/1/status'],{encoding:'utf8'});
      summary.apiRssKiB=Number(status.match(/VmRSS:\s+(\d+)/)[1]);
    }
    console.log(summary);
    fs.appendFileSync(path.join(output,'sessions.jsonl'),JSON.stringify(summary)+'\n');
  }
  const stop=start+duration*3600000/sizes.length;
  do{
    const tick=performance.now();
    if(rounds%10===0)await wave(c=>c.request('auth/activity',{}));
    const counts=clients.map((_,i)=>100+rounds*n+i);
    const results=await wave((c,i)=>c.request('v3/actions',
      action('countItem',{item,quantity:counts[i],revision}),[200,409]));
    assert.equal(results.filter(r=>r.status===200).length,1);
    quantity=counts[results.findIndex(r=>r.status===200)];
    await check();

    // Retry one operation as the original actor over all connections.
    const discard=action('discard',{item,revision,change:-1,reason:'Damaged'});
    const replies=await wave(c=>c.request('v3/actions',discard,[200],clients[rounds%n]));
    for(const reply of replies)assert.deepEqual(reply.result,replies[0].result);
    quantity--;
    await check();
    const views=['dashboard','orders?supplier='+supplier+'&due=2027-01-01','analysis','reports','invoices'];
    await wave((c,i)=>c.request('v3/'+(i===0?views[rounds%views.length]:i%2?'history?item='+item:'inventory')));
    rounds++;
    if(duration){
      if(rounds%20===0)report();
      await wait(Math.max(0,Math.min(stop,tick+3000)-performance.now()));
    }
  }while(duration?performance.now()<stop:rounds<(mode==='stress'?100:40));
  assert.equal(stats.conflicts,rounds*(n-1));
  report();
  stats=null;
}

async function main(){
  const admin=session(),clients=[admin];
  assert.equal((await admin.request('ready')).result.database_version,3);
  const setup=(await admin.request('auth/setup-status')).result.setupRequired;
  assert.equal(setup,mode!=='full');
  await admin.refresh();
  const credentials={username:'igs-test',password:process.env.IGS_TEST_PASSWORD};
  if(setup)credentials.bootstrapToken=fs.readFileSync(process.env.IGS_V3_TEST_TOKEN,'utf8').trim();
  await admin.request(setup?'auth/setup':'auth/login',credentials);
  await admin.refresh();
  const supplier=duration?await seedCatalogue(admin):'';
  for(const n of sizes){
    while(clients.length<n){
      const worker=session(),username='counter'+clients.length,password=randomUUID();
      await admin.request('users',{username,password,role:'worker'});
      await worker.refresh();
      await worker.request('auth/login',{username,password});
      await worker.refresh();
      await worker.request('users',null,[403]);
      await worker.request('v3/backup',{},[403]);
      await worker.request('v3/actions',action('supplier',{name:'Denied'}),[403]);
      clients.push(worker);
    }
    assert.equal(new Set(clients.map(c=>c.cookie)).size,n);
    await exercise(clients,supplier);
  }
  // A second tab still carrying the old cookie must lose access after logout.
  const worker=clients.at(-1),stale={cookie:worker.cookie,csrf:worker.csrf};
  await worker.request('auth/logout',{});
  await worker.request('v3/inventory',null,[401],stale);
  await worker.request('v3/actions',action('countItem',{item:1,revision:0,quantity:42}),[401,403],stale);
  const {name}=(await admin.request('v3/backup',{})).result;
  assert.match(name,/^manual-\d+\.igsbackup$/);
  fs.writeFileSync(path.join(output,'backup.txt'),name);
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>agents.forEach(a=>a.destroy()));
