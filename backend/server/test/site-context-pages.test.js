'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { securityServer } = require('./helpers/security-server');

test('site-aware restricted pages can select context without gaining inventory or site management', async t => {
  const f = await securityServer(t), admin = await f.setup();
  f.db.query("INSERT INTO sites(id,company_id,name) VALUES('other','local-company','Other')");
  for (const [permission, username] of [
    ['print.manage','printer'], ['settings.manage','settings'], ['reports.view','reporter'],
    ['invoices.import','importer'], ['orders.manage','orders'], ['pos.manage','pos'],
    ['stock.receive','receiver'], ['stock.count','counter'], ['items.create','creator'],
  ]) {
    assert.equal((await f.request('/api/users', {method:'POST',identity:admin,body:{username,password:'restricted-password',permissions:[permission]}})).status,201);
    const identity = await f.login(username, 'restricted-password');
    assert.equal((await f.request('/api/sites',{identity})).body.data.length,2);
    assert.equal((await f.request('/api/site-context',{identity})).body.data.id,'local-main-site');
    assert.equal((await f.request('/api/site-context',{method:'PUT',identity,body:{siteId:'other'}})).body.data.id,'other');
    assert.equal((await f.request('/api/site-context',{identity})).body.data.id,'other');
    assert.equal((await f.request('/api/items',{identity})).status,403);
    if (permission !== 'settings.manage') assert.equal((await f.request('/api/sites',{method:'POST',identity,body:{name:'Forbidden'}})).status,403);
    if (permission === 'print.manage') {
      assert.equal((await f.request('/api/print',{method:'POST',identity,body:{id:'restricted-job',siteId:'other',labelData:{name:'Label'},copies:1}})).status,201);
      assert.equal((await f.request('/api/print/page',{identity})).body.data.total,1);
    }
  }
  await f.request('/api/users',{method:'POST',identity:admin,body:{username:'none',password:'restricted-password',permissions:[]}});
  const identity = await f.login('none','restricted-password');
  for (const route of ['/api/sites','/api/site-context']) assert.equal((await f.request(route,{identity})).status,403);
  assert.equal((await f.request('/api/site-context')).status,401);
});
