'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/worker-page.js'),'utf8');
function setup(){
  const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,{style:{},innerHTML:'',textContent:'',addEventListener(){},removeEventListener(){},querySelectorAll:()=>[]});return nodes.get(id);};
  const window={DB:{lookupItems:async()=>[]},ItemCache:{get:()=>assert.fail('catalog load')},IGSDiagnostics:{capture:(_name,err)=>{throw err;}}};
  const context={window,escHtml:String,fmtDateShort:String,clearTimeout,setTimeout,document:{addEventListener(){},removeEventListener(){}}};vm.runInNewContext(source,context);
  const wp=window.WorkerPage.create({querySelector:selector=>node(selector.slice(1))},{remoteLookup:true,dropdownId:'results',inlinePanelId:'camera'});
  return {wp,window,node};
}
test('remote worker lookup ignores superseded and destroyed requests without loading the catalog',async()=>{
  const s=setup();await s.wp.init();const pending=new Map();s.window.DB.lookupItems=q=>new Promise(r=>pending.set(q,r));
  const old=s.wp.runSearch('old',()=>{}),fresh=s.wp.runSearch('fresh',()=>{});
  pending.get('fresh')([{id:'2',name:'Fresh'}]);await fresh;pending.get('old')([{id:'1',name:'Old'}]);await old;
  assert.match(s.node('results').innerHTML,/Fresh/);assert.doesNotMatch(s.node('results').innerHTML,/Old/);
  const gone=s.wp.runSearch('gone',()=>{});s.wp.destroy();pending.get('gone')([{id:'3',name:'Gone'}]);await gone;
  assert.doesNotMatch(s.node('results').innerHTML,/Gone/);
});
test('a stopped worker scanner cannot select a late decoded item',()=>{
  const s=setup();let decoded;s.window.openInlineScanner=(_panel,callback)=>{decoded=callback;return{stop(){}};};
  let selected=0;s.wp.startScanner(()=>selected++);s.wp.stopScanner();decoded({id:'late'});assert.equal(selected,0);
});
test('remote scanner uses exact lookup and ignores a response received after Stop',async()=>{
  const s=setup();let decoded,resolve,options;s.window.openInlineScanner=(_panel,callback,opts)=>{decoded=callback;options=opts;return{stop(){}};};
  s.window.DB.lookupItems=(value,opts)=>{assert.equal(value,'code');assert.equal(opts.exact,true);return new Promise(r=>{resolve=r;});};
  let selected=0;s.wp.startScanner(()=>selected++);assert.equal(options.rawMode,true);
  const pending=decoded('code');s.wp.stopScanner();resolve([{id:'late'}]);await pending;assert.equal(selected,0);
});
