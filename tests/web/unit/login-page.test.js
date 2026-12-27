'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/auth/login.js'),'utf8');
function fixture(handler=()=>{},search=''){
 const nodes=new Map(),calls=[],redirects=[],events={},intervals=new Map();let clears=0,warms=0,clock=10000,id=0;
 function node(name){if(!nodes.has(name))nodes.set(name,{value:'',disabled:false,hidden:false,style:{},listeners:{},attributes:{},addEventListener(type,fn){this.listeners[type]=fn;},setAttribute(key,value){this.attributes[key]=value;},removeAttribute(key){delete this.attributes[key];},focus(){this.focused=true;}});return nodes.get(name);}
 const ids=['loginForm','loginSubmit','loginRetry','username','password','confirmPassword','loginError','loginStatus','loginTitle','displayNameField','displayName','bootstrapTokenField','bootstrapToken','confirmPasswordField','loginVersion'];ids.forEach(node);node('loginForm').querySelectorAll=()=>['username','password','confirmPassword','displayName','bootstrapToken'].map(node);
 const response=(data,status=200,headers={})=>({ok:status<400,status,headers:{get:key=>headers[key]},json:async()=>data});
 const sandbox={window:{location:{search,assign:url=>redirects.push(url),reload:()=>redirects.push('reload')},IGSApi:{clearCsrfToken(){clears++;},async ensureCsrfToken(options){assert.ok(options.signal);warms++;}},addEventListener:(name,fn)=>{events[name]=fn;},removeEventListener(){}},document:{getElementById:node},AbortController,TextEncoder,URLSearchParams,Date:{now:()=>clock,parse:Date.parse},setTimeout:()=>++id,clearTimeout(){},setInterval:fn=>{intervals.set(++id,fn);return id;},clearInterval:key=>intervals.delete(key),
 fetch:async(url,options)=>{calls.push({url,options});const custom=await handler(url,options,response);if(custom)return custom;if(url==='/api/health')return response({app_version:'0.0.32'});if(url==='/api/auth/setup-status')return response({ok:true,setupRequired:false,bootstrapTokenRequired:false});if(url==='/api/auth/me')return response({authenticated:true,user:{username:'admin'}});return response({ok:true,user:{username:'admin'}});}};
 vm.runInNewContext(source,sandbox);return{node,calls,redirects,events,intervals,response,submit:()=>node('loginForm').listeners.submit({preventDefault(){}}),retry:()=>node('loginRetry').listeners.click(),advance(ms){clock+=ms;for(const fn of intervals.values())fn();},get clears(){return clears;},get warms(){return warms;}};
}
const settle=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));};
test('local token instructions only appear during local first setup', async () => {
  for (const localSetupFile of [true, false]) {
    const f = fixture((url, opts, res) => url === '/api/auth/setup-status'
      ? res({ setupRequired: true, bootstrapTokenRequired: true, localSetupFile }) : null);
    await settle();
    assert.equal(f.node('localSetupHint').hidden, !localSetupFile);
    assert.equal(f.node('bootstrapToken').required, true);
  }
});
test('Login waits for a verified setup state and never submits while status is unknown',async()=>{
 let release;const f=fixture((url,opts,res)=>url==='/api/auth/setup-status'?new Promise(r=>{release=()=>r(res({setupRequired:true,bootstrapTokenRequired:false}));}):null);f.node('username').value='admin';f.node('password').value='admin-pass';await f.submit();assert.equal(f.calls.some(c=>c.options.method==='POST'),false);assert.equal(f.node('loginSubmit').disabled,true);release();await settle();assert.equal(f.node('confirmPasswordField').hidden,false);assert.equal(f.node('loginSubmit').disabled,false);assert.equal(f.clears,1);
});
test('Setup-status failure stays retryable and cannot silently become a sign-in form',async()=>{
 let fail=true;const f=fixture((url,opts,res)=>url==='/api/auth/setup-status'?(fail?Promise.reject(Error('Offline')):res({setupRequired:false,bootstrapTokenRequired:false})):null);await settle();assert.equal(f.node('loginSubmit').disabled,true);assert.equal(f.node('loginRetry').hidden,false);fail=false;await f.retry();assert.equal(f.node('loginSubmit').disabled,false);assert.equal(f.node('displayNameField').hidden,true);
});
test('First setup requires matching passwords and submits one snapshotted attempt',async()=>{
 let release;const f=fixture((url,opts,res)=>{if(url==='/api/auth/setup-status')return res({setupRequired:true,bootstrapTokenRequired:false});if(url==='/api/auth/setup')return new Promise(r=>{release=()=>r(res({ok:true},201));});});await settle();f.node('username').value='admin';f.node('password').value='admin-pass';f.node('confirmPassword').value='different';await f.submit();assert.match(f.node('loginError').textContent,/do not match/);assert.equal(f.calls.filter(c=>c.options.method==='POST').length,0);f.node('confirmPassword').value='admin-pass';const pending=f.submit();await settle();await f.submit();assert.equal(f.calls.filter(c=>c.options.method==='POST').length,1);release();await pending;assert.deepEqual(f.redirects,['/app.html']);assert.equal(f.node('password').value,'');
});
test('Login only redirects after the same principal has an authenticated session',async()=>{
 for(const matching of [true,false]){const f=fixture((url,opts,res)=>url==='/api/auth/me'?res({authenticated:true,user:{username:matching?'admin':'other'}}):null,'?phone=1&desktop=1&next=https://example.invalid');await settle();f.node('username').value=' ADMIN ';f.node('password').value='password';await f.submit();assert.deepEqual(f.redirects,matching?['/phone.html']:[]);if(!matching)assert.match(f.node('loginError').textContent,/could not be confirmed/);}
});
test('Login performs one CSRF refresh retry and honors the server cooldown without more credential work',async()=>{
 let posts=0;const f=fixture((url,opts,res)=>{if(opts.method==='POST'){posts++;return posts===1?res({error:'Invalid CSRF token'},403):res({error:'Rate limited'},429,{'Retry-After':'2'});}});await settle();f.node('username').value='admin';f.node('password').value='password';await f.submit();assert.equal(posts,2);assert.equal(f.clears,2);assert.equal(f.node('loginSubmit').disabled,true);await f.submit();assert.equal(posts,2);f.advance(2100);assert.equal(f.node('loginSubmit').disabled,false);
});
test('Login recovers a lost response through session verification without reposting credentials',async()=>{
 let posts=0;const f=fixture((url,opts)=>{if(opts.method==='POST'){posts++;throw Error('Lost response');}});await settle();f.node('username').value='admin';f.node('password').value='password';await f.submit();assert.equal(posts,1);assert.deepEqual(f.redirects,['/app.html']);
});
test('Leaving Login suppresses a late authentication callback and bfcache return reloads fresh state',async()=>{
 let release;const f=fixture((url,opts,res)=>opts.method==='POST'?new Promise(r=>{release=()=>r(res({ok:true}));}):null);await settle();f.node('username').value='admin';f.node('password').value='password';const pending=f.submit();await settle();f.events.pagehide();release();await pending;assert.deepEqual(f.redirects,[]);f.events.pageshow({persisted:true});assert.deepEqual(f.redirects,['reload']);
});

test('A plain web sign-in opens the protected app instead of the root login redirect',async()=>{
 const f=fixture(()=>{},'');await settle();f.node('username').value='admin';f.node('password').value='password';await f.submit();assert.deepEqual(f.redirects,['/app.html']);
});
