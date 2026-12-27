'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/map.js'),'utf8');
function fixture(){
  const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,{id,innerHTML:'',textContent:'',style:{},classList:{add(){},remove(){}},setAttribute(){},querySelector:()=>null,querySelectorAll:()=>[],insertAdjacentHTML(_where,html){this.innerHTML+=html;},remove(){},addEventListener(){}});return nodes.get(id);};
  const calls=[],window={IGS_PAGES:{},DB:{getMapSummary:async()=>({locations:[{id:'shelf',label:'Shelf',summary:{itemCount:1}}]}),getMapShelfItems:async()=>({entries:[],total:0,page:1,perPage:25})},IGSDiagnostics:{capture:(label,error)=>calls.push({label,error:error.message})}};
  const context=vm.createContext({window,AbortController,URLSearchParams,setTimeout,clearTimeout,escHtml:v=>String(v??'').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),showToast:(...args)=>calls.push(args),document:{getElementById:node,querySelectorAll:()=>[],createElement:()=>node('new')}});
  vm.runInContext(source,context);const container={};context._mapRenderShell=()=>{};context._mapBuildZoneFilter=()=>{};context._mapApplyFilter=()=>{};context._mapRenderShelves=()=>{calls.push('render');};context._mapResetState(container);
  return {node,window,context,calls,container,run:code=>vm.runInContext(code,context)};
}
test('Map reads one compact summary and ignores responses after cleanup or a newer refresh',async()=>{
  const f=fixture();let resolve;f.window.DB.getMapSummary=()=>new Promise(r=>{resolve=r;});const old=f.context._mapLoad();f.window.DB.getMapSummary=async()=>({locations:[{id:'new',summary:{}}]});await f.context._mapLoad();resolve({locations:[{id:'old',summary:{}}]});await old;assert.equal(f.run('_mapAllLocations[0].id'),'new');
  const g=fixture();g.window.DB.getMapSummary=()=>new Promise(r=>{resolve=r;});const pending=g.context._mapLoad();g.container._pageCleanup();resolve({locations:[]});await pending;assert.equal(g.calls.includes('render'),false);
});
test('a late Map drawer response cannot replace a newer drawer page',async()=>{
  const f=fixture();let resolve;f.window.DB.getMapShelfItems=(_id,q)=>q.page===1?new Promise(r=>{resolve=r;}):Promise.resolve({entries:[{item:{id:'new',name:'New item'},itemLocation:{qty:2}}],total:26,page:2,perPage:25});
  const old=f.context._mapLoadDrawerItems('shelf',1);await f.context._mapLoadDrawerItems('shelf',2);resolve({entries:[{item:{id:'old',name:'Old item'},itemLocation:{}}],total:26,page:1,perPage:25});await old;
  assert.match(f.node('map-drawer-items').innerHTML,/New item/);assert.doesNotMatch(f.node('map-drawer-items').innerHTML,/Old item/);
});
test('Map search escapes returned shelf/item text and discards superseded search results',async()=>{
  const f=fixture();f.run('_mapAllLocations=[{id:"shelf",label:"<img src=x>",zone:"<script>"}];_mapSearchQuery="old";');let resolve;f.window.DB.searchMap=q=>q==='old'?new Promise(r=>{resolve=r;}):Promise.resolve({locationIds:['shelf'],results:[{locationId:'shelf',matchLabel:'<img onerror=x>'}]});
  const old=f.context._mapApplySearch();f.run('_mapSearchQuery="new"');await f.context._mapApplySearch();resolve({locationIds:[],results:[]});await old;
  const html=f.node('map-search-results').innerHTML;assert.match(html,/&lt;img/);assert.doesNotMatch(html,/<img|<script/);
});
test('Map mutation submits once while pending and suppresses callbacks after navigation',async()=>{
  const f=fixture();let resolve,writes=0,refreshed=0;f.window.DB.mutateMap=()=>{writes++;return new Promise(r=>{resolve=r;});};const one=f.context._mapCommit({action:'delete'},null,()=>refreshed++);await f.context._mapCommit({action:'delete'},null,()=>refreshed++);assert.equal(writes,1);f.container._pageCleanup();resolve({});await one;assert.equal(refreshed,0);
});
test('Map search refreshes cannot reopen a dropdown over an open shelf drawer',async()=>{
  const f=fixture();f.run('_mapSelectedId="shelf";_mapSearchQuery="query";');f.window.DB.searchMap=async()=>({locationIds:[],results:[]});await f.context._mapApplySearch();assert.equal(f.node('map-search-results').style.display,'none');
  f.window.DB.searchMap=async()=>{throw Error('offline');};await f.context._mapApplySearch();assert.equal(f.node('map-search-results').style.display,'none');
});
test('Map adapter preserves operation identity after an uncertain mutation response',async()=>{
  const bodies=[],window={crypto:{randomUUID:()=>String(bodies.length)},IGSSite:{getActiveId:()=> 'main'}};
  const context={window,FormData,URLSearchParams,fetch:async(_url,options)=>{bodies.push(JSON.parse(options.body));if(bodies.length===1)throw Error('lost response');return{ok:true,headers:{get:()=>''},json:async()=>({ok:true,data:{deletedId:'shelf'}})};}};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/api-json.js'),'utf8') + '\n' + fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/db.js'),'utf8'),context);const body={action:'delete',locationId:'shelf',expectedVersion:'v'};
  await assert.rejects(window.DB.mutateMap(body),/lost/);await window.DB.mutateMap(body);assert.deepEqual(bodies[0],bodies[1]);
});
test('Map deletion confirmation sits above its drawer and cannot write after navigation',async()=>{
  const f=fixture(),modal={style:{}};let resolve,message;
  f.window.IGSAuth={hasPermission:()=>true};f.context.document.querySelector=()=>modal;
  f.context.confirmModalAsync=(_title,text)=>{message=text;return new Promise(r=>{resolve=r;});};f.window.DB.mutateMap=()=>assert.fail('stale confirmation wrote');
  const pending=f.context._mapConfirmDelete({id:'shelf',label:'<img src=x>',version:'v'});assert.equal(modal.style.zIndex,'400');assert.match(message,/&lt;img/);f.container._pageCleanup();resolve(true);await pending;
});
