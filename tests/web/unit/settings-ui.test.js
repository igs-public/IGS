'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/modules/settings-ui.js'),'utf8');
const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
test('Settings tags escape saved text and preserve confirmed cache when a save fails',async()=>{
 const tags={innerHTML:'',querySelectorAll:()=>[]},count={},input={value:'New'},button={};const nodes={'#tags-discardReasons':tags,'#count-discardReasons':count,'#input-discardReasons':input};const listeners={};const container={querySelector:s=>nodes[s],addEventListener:(name,fn)=>listeners[name]=fn};const cache={discardReasons:['<img src=x onerror=bad()>']},toasts=[];
 const sandbox={window:{IGSDiagnostics:{capture(){}}},escHtml:escape};vm.runInNewContext(source,sandbox);const api=sandbox.window.IGSSettingsUI.createApi({container,settingsCache:cache,showToast:m=>toasts.push(m),saveSetting:async()=>{throw Error('Offline');}});api.renderTags('discardReasons');assert.match(tags.innerHTML,/&lt;img/);assert.ok(!tags.innerHTML.includes('<img'));api.bindEnterKeys();listeners.click({target:{closest:()=>({...button,dataset:{add:'discardReasons'}})}});await new Promise(r=>setImmediate(r));assert.equal(cache.discardReasons.length,1);assert.equal(input.value,'New');assert.equal(toasts.at(-1),'Offline');
});
test('Stored barcode formats never become CSS selectors',async()=>{
 const calls=[];const sandbox={window:{}};vm.runInNewContext(source,sandbox);const api=sandbox.window.IGSSettingsUI.createApi({container:{querySelector:s=>{calls.push(s);return{};},querySelectorAll:s=>{calls.push(s);return[{value:'CODE128'}];}},getSetting:async()=>'"][onclick="bad',settingsCache:{}});await api.loadBarcodeFormatSetting();assert.deepEqual(calls,['input[name="barcodeFormat"]','#barcode-format-status']);
});
