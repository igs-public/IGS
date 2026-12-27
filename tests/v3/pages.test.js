'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

test('V3 entry pages bypass old browser assets and refresh changed modules',t=>{
  const root=path.resolve(__dirname,'../..');
  const web=fs.mkdtempSync(path.join(os.tmpdir(),'igs-pages-'));
  t.after(()=>fs.rmSync(web,{recursive:true,force:true}));
  fs.cpSync(path.join(root,'frontend'),web,{recursive:true});
  const build=()=>{
    const result={};
    for(const page of ['app.html','login.html','phone.html','index.html']){
      fs.copyFileSync(path.join(root,'frontend',page),path.join(web,page));
      result[page]=new Map();
    }
    execFileSync(process.execPath,[path.join(root,'deploy/docker/v3-pages.js')],{cwd:web});
    for(const [page,assets] of Object.entries(result)){
      const html=fs.readFileSync(path.join(web,page),'utf8');
      for(const [,url] of html.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css)(?:\?[^"]*)?)"/g)){
        assert.match(url,/\?v=[a-f0-9]{16}$/);
        assets.set(url.split('?')[0],url);
      }
      assert.ok(assets.has('/css/style.css'));
    }
    return result;
  };
  const before=build();
  const modules=['orders','reconciliation','invoices'].map(name=>'/js/modules/'+name+'.js');
  for(const url of modules)fs.appendFileSync(path.join(web,url),'\n// Simulate an update');
  const after=build();
  for(const url of modules){
    assert.ok(before['app.html'].has(url));
    assert.notEqual(before['app.html'].get(url),after['app.html'].get(url));
  }
  assert.equal(before['app.html'].get('/v3/db.js'),after['phone.html'].get('/v3/db.js'));
});
