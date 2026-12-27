'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=name=>fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/'+name),'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
test('site selection ignores previous account storage and serializes refresh and rapid selections',async()=>{
  const events=[],writes=[],held=deferred(),sites=[{id:'main',is_default:true},{id:'other'}];let server='main';
  const window={dispatchEvent:e=>events.push(e.detail.siteId),DB:{getAllSites:async()=>sites,getSiteContext:async()=>({id:server}),setSiteContext:async id=>{writes.push(id);if(id==='other')await held.promise;server=id;return{id};}}};
  vm.runInNewContext(source('core/site-context.js'),{window,localStorage:{getItem:()=> 'other',setItem(){}},CustomEvent:class{constructor(_name,opts){Object.assign(this,opts);}}});
  await window.IGSSite.ready;assert.equal(window.IGSSite.getActiveId(),'main');
  const a=window.IGSSite.setActiveId('other'),b=window.IGSSite.setActiveId('main'),c=window.IGSSite.refresh();
  await Promise.resolve();assert.deepEqual(writes,['other']);held.resolve();await Promise.all([a,b,c]);
  assert.equal(server,'main');assert.equal(window.IGSSite.getActiveId(),'main');assert.deepEqual(writes,['other','main']);assert.deepEqual(events,['main','other','main','main']);
});
test('a failed site change does not block later changes',async()=>{
  const window={dispatchEvent(){},DB:{getAllSites:async()=>[{id:'main'},{id:'other'}],getSiteContext:async()=>({id:'main'}),setSiteContext:async()=>{throw Error('offline');}}};
  vm.runInNewContext(source('core/site-context.js'),{window,localStorage:{setItem(){}},CustomEvent:class{}});
  await window.IGSSite.ready;await assert.rejects(window.IGSSite.setActiveId('other'),/offline/);
  window.DB.setSiteContext=async id=>({id});await window.IGSSite.setActiveId('other');assert.equal(window.IGSSite.getActiveId(),'other');
});
test('item cache discards an older site response and invalidates cached quantities on site change',async()=>{
  let site='main',calls=0;const held=deferred();
  const window={IGSSite:{ready:Promise.resolve(),getActiveId:()=>site}};
  vm.runInNewContext(source('modules/item-cache.js'),{window,getAllItems:()=>{calls++;return calls===1?held.promise:Promise.resolve([{id:'item',site,quantity:site==='other'?4:9}]);}});
  const old=window.ItemCache.get();await new Promise(resolve=>setImmediate(resolve));site='other';const fresh=await window.ItemCache.get();held.resolve([{id:'item',quantity:9}]);
  assert.equal((await old)[0].quantity,4);assert.equal(fresh[0].quantity,4);assert.equal(calls,2);
  site='main';assert.equal(window.ItemCache.peek(),null);assert.equal((await window.ItemCache.get())[0].quantity,9);
});
