'use strict';
// Each run owns a new Compose project, random loopback port and credentials.
// Never inherit the operator's project, overrides, volumes or .env.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');

process.chdir(path.resolve(__dirname,'../..'));
const mode=process.argv[2];
assert(['full','browser','api','stress','smoke','soak','overnight','fixtures'].includes(mode));
const project='igs-test-'+randomUUID().slice(0,12);
const output=path.resolve('test-results',project);
const setup=path.resolve('.igs-deploy',project);
fs.mkdirSync(output,{recursive:true});
fs.mkdirSync(setup,{recursive:true,mode:0o700});
const env={...process.env,SESSION_SECRET:randomUUID()+randomUUID(),IGS_BACKUP_PASSWORD:randomUUID(),
  IGS_V3_SETUP_DIR:setup,IGS_V3_PORT:'0',IGS_V3_TEST_TOKEN:path.join(setup,'client-token'),
  IGS_TEST_PASSWORD:randomUUID(),IGS_TEST_OUTPUT:output};
for(const key of Object.keys(env))if(key.startsWith('COMPOSE_'))delete env[key];
if(!env.IGS_CHROME_CHANNEL && !fs.existsSync(require('playwright-core').chromium.executablePath()))
  env.IGS_CHROME_CHANNEL='chrome';
const steps=[];
function run(bin,args,capture=false){
  const result=spawnSync(bin,args,{env,encoding:'utf8',stdio:['ignore',capture?'pipe':'inherit','inherit']});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(bin+' '+args.join(' ')+' failed: '+(result.signal||result.status));
  return result.stdout?.trim();
}
const prebuilt=process.env.IGS_TEST_PREBUILT==='1';
const overlay=prebuilt?['-f','docker-compose.registry.yml']:[];
const compose=(args,capture)=>run('docker',['compose','--env-file','/dev/null','-p',project,'-f','docker-compose.yml',...overlay,...args],capture);
const script=(name,...args)=>run(process.execPath,['tests/v3/'+name+'.js',...args]);
function step(name,fn){
  const row={name,status:'FAIL',start:new Date().toISOString()};
  steps.push(row);
  console.log('\n## '+name);
  const start=Date.now();
  try{fn();row.status='PASS';}
  finally{
    row.seconds=(Date.now()-start)/1000;
    fs.writeFileSync(path.join(output,'steps.json'),JSON.stringify(steps,null,2));
    fs.writeFileSync(path.join(output,'report.md'),['# IGS v3 '+mode,'','| Step | Result | Seconds |','| --- | --- | ---: |',
      ...steps.map(s=>'| '+s.name+' | '+s.status+' | '+s.seconds+' |'),''].join('\n'));
  }
}
function address(){
  const mapping=compose(['port','web','80'],true);
  assert.match(mapping,/^127\.0\.0\.1:\d+$/);
  env.IGS_TEST_PORT=mapping.split(':')[1];
  env.IGS_TEST_API=compose(['ps','-q','api'],true);
}
let started=false;
try{
  if(mode==='stress')step('Five years and one million movements',()=>script('history','--large'));
  if(mode==='full'){
    step('Web and v3 unit tests',()=>run('npm',['test']));
    step('Two years of history and recovery',()=>script('history'));
  }
  step('Isolated Docker v3',()=>{
    started=true;
    compose(['up',...(prebuilt?['--no-build','--pull','never']:['--build']),'-d','--wait','--wait-timeout','120']);
    address();
    // The API owns the 0600 token on Linux. Read it as the container user.
    const token=compose(['exec','-T','api','cat','/run/igs-v3/token.txt'],true);
    assert(token);
    fs.writeFileSync(env.IGS_V3_TEST_TOKEN,token,{mode:0o600,flag:'wx'});
  });
  const browser=['full','browser'].includes(mode);
  if(browser){
    step('Setup, orders, deliveries and counting',()=>script('browser'));
    step('Restart and confirm persistence',()=>{
      compose(['restart']);
      compose(['up','--no-build','-d','--wait']);
      address();
      script('browser','--verify');
    });
    step('Settings, labels, photos, reports and invoices',()=>script('office-browser'));
    step('WebKit packages, offline retry and PLU import',()=>script('phone-packages'));
  }
  if(mode==='fixtures')step('Private import replay',()=>script('import-api'));
  else if(mode!=='browser'){
    step('Concurrent API sessions',()=>script('concurrent',mode));
    step('Restore backup in a fresh API container',()=>{
      const file=fs.readFileSync(path.join(output,'backup.txt'),'utf8');
      const metrics=fs.readFileSync(path.join(output,'sessions.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
      const expected=[...new Map(metrics.map(m=>[m.item,m])).values()];
      compose(['run','--rm','--no-deps','-T','api','node','-e',fs.readFileSync('tests/v3/verify-copy.js','utf8'),
        '/backups/'+file,JSON.stringify(expected)]);
    });
  }
} catch(err){
  console.error(err.message);
  process.exitCode=1;
} finally{
  try{
    if(started)step('Remove disposable stack',()=>compose(['down','--volumes','--rmi','local']));
  }finally{
    fs.rmSync(setup,{recursive:true,force:true});
    console.table(steps);
    console.log(path.join(output,'report.md'));
  }
}
