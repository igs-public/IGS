'use strict';
const {hasPermission}=require('../auth/permissions');

const reads={
  context:[],offers:['inventory.read','invoices.import'],inventory:['inventory.read'],count:['inventory.read','stock.count'],
  dashboard:['page.dashboard','inventory.read'],orders:['page.orders','inventory.read'],
  invoices:['page.invoices','inventory.read'],activity:['page.activity','inventory.read'],
  reports:['reports.view'],analysis:['reports.view'],counters:['pos.manage'],
  history:['inventory.read'],map:['page.map','inventory.read'],image:['inventory.read'],
  maintenance:['settings.manage']
};
const writes={
  item:'items.create',details:'items.edit',barcode:'items.edit',offer:'items.edit',map:'pos.manage',
  target:'orders.manage',supplier:'settings.manage',department:'settings.manage',adjust:'inventory.write',
  countItem:'stock.count',count:'stock.count',template:'stock.count',observe:'stock.count',finalize:'stock.count',
  discard:'stock.count',order:'orders.manage',place:'orders.manage',cancel:'orders.manage',receive:'stock.receive',
  shelf:'settings.manage',placement:'settings.manage',removeShelf:'settings.manage'
};
function permitted(user,method,path,body={}){
  const key=path.split('/')[1];
  const can=p=>hasPermission(user,p);
  if(method==='GET'||method==='HEAD')return Object.hasOwn(reads,key)&&reads[key].every(can);
  if(method!=='POST')return false;
  if(key==='image')return can('items.edit');
  if(key==='backup')return can('settings.manage');
  if(key==='imports')return can(/\.ttx$/i.test(body.name)?'pos.manage':'invoices.import')&&(!body.receive||can('stock.receive'));
  if(key!=='actions')return false;
  if(body.action==='resolve'||body.action==='bulkReview'){
    return body.kind==='invoice'?can('invoices.import')&&can('stock.receive'):can('pos.manage');
  }
  if(body.action==='item'&&body.code&&!can('pos.manage'))return false;
  if(body.action==='finalize'&&body.allocations?.length&&!can('pos.manage'))return false;
  return Object.hasOwn(writes,body.action)&&can(writes[body.action]);
}
module.exports={permitted};
