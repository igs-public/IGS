'use strict';

// Local fixtures only. Requires a newly created, empty v3 test project.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const inputs=require('./fixtures').fixtures();
const {randomUUID}=require('node:crypto');
const {parseFile}=require('../../backend/server/v3/parser');
const base=`http://127.0.0.1:${process.env.IGS_TEST_PORT}/api/`;
let cookie='',csrf='';
async function request(route,body) {
  const response=await fetch(base+route,{method:body?'POST':'GET',redirect:'error',
    headers:{'Content-Type':'application/json','X-CSRF-Token':csrf,cookie},
    body:body?JSON.stringify(body):undefined});
  if(response.headers.has('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
  if(!response.ok)throw Error(route+' '+response.status+' '+(await response.text()).slice(0,150));
  return response.json();
}
const command=fields=>request('v3/actions',{...fields,operationId:randomUUID()});
async function run() {
  const api=await request('ready');
  assert.equal(api.app_version,require('../../backend/server/package.json').version);
  assert.equal(api.database_version,3);
  assert((await request('auth/setup-status')).setupRequired);
  const bootstrapToken=fs.readFileSync(process.env.IGS_V3_TEST_TOKEN,'utf8').trim();
  csrf=(await request('auth/csrf')).data.token;
  await request('auth/setup',{username:'fixture-admin',password:randomUUID(),bootstrapToken});
  csrf=(await request('auth/csrf')).data.token;
  const supplier=(await command({action:'supplier',name:'Fixture supplier'})).id;
  if(inputs.weightCode) await command({action:'item',name:'Produce',unit:'lb',code:inputs.weightCode});
  const files=[];
  for (const {name,filename,cartons} of inputs.files) {
    const file=parseFile(fs.readFileSync(filename),name,supplier,cartons);
    files.push({filename,name,cartons,date:file.date,kind:file.kind});
  }
  files.sort((a,b)=>a.kind.localeCompare(b.kind)||a.date.localeCompare(b.date));
  let group=false;
  for(const file of files){
    if(file.kind==='pos'&&inputs.groupCode&&!group) {
      const ids=[];
      for(const name of ['Test soda A','Test soda B']) ids.push((await command({action:'item',name,unit:'each'})).id);
      await command({action:'map',group:'Shared items',code:inputs.groupCode,items:ids});
      group=true;
    }
    const input={name:file.name,cartons:file.cartons,receive:true,supplier,content:fs.readFileSync(file.filename).toString('base64')};
    const preview=await request('v3/imports',input);
    assert(preview.previewKey);
    const result=await request('v3/imports',{...input,previewKey:preview.previewKey});
    assert.deepEqual(result.summary,preview.summary);
    assert((await request('v3/imports',input)).duplicate);
  }
  let compared=0;
  for(const f of files.filter(f=>f.kind==='pos')){
    const rows=(await request('v3/counters?date='+f.date));
    const reconstructed=new Map(rows.map(r=>[r.code+'/'+r.measure,r]));
    for(const original of parseFile(fs.readFileSync(f.filename),f.name).rows) {
      assert.deepEqual(reconstructed.get(original.code+'/'+original.measure),original);
      compared++;
    }
  }
  inputs.verify('counters',compared);
  const {summary}=await request('v3/inventory');
  inputs.verify('movements',summary.movements);
  console.log({compared,summary});
}
run().catch(err=>{console.error(err.message);process.exitCode=1;});
