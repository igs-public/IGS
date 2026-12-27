'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
test('Inventory adapter preserves page metadata, normalized placements, signal and opaque query values without legacy reads', async () => {
  const calls=[];
  const window={};
  const context=vm.createContext({window, URLSearchParams, FormData, fetch:async (url,opts)=>{
    calls.push({url,opts});
    return {ok:true,status:200,json:async()=>({ok:true,data:{items:[{id:'x"/#',department_id:'d',location_id:'s"/#',location_zone:'Cold',location_shelf:'Shelf',location_level_index:0,_totalQty:0}],total:20000,page:2,perPage:10,lowStockCount:19999,supplierNames:['Orphan']}})};
  }});
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/api-json.js'),'utf8') + '\n' + fs.readFileSync(path.resolve(__dirname,'../../../frontend/js/core/db.js'),'utf8'),context);
  const signal=new AbortController().signal;
  const p=await window.DB.getInventoryPage({page:2,q:'x"/# &',zone:'Cold'}, {signal});
  assert.equal(calls.length,1);
  assert.equal(new URL(calls[0].url,'http://local').searchParams.get('q'),'x"/# &');
  assert.equal(calls[0].opts.signal,signal);
  assert.equal(p.total,20000);
  assert.equal(p.items[0].departmentId,'d');
  assert.equal(p.items[0].location.shelfId,'s"/#');
  assert.equal(p.items[0].location.levelIndex,0);
  assert.equal(p.items[0]._totalQty,0);
});
