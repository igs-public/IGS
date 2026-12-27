'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),bcrypt=require('bcryptjs');
const {securityServer}=require('./helpers/security-server');
test('First setup validates credential types, lengths and bcrypt input without creating an account',async t=>{
 const f=await securityServer(t),identity=await f.anonymous(),valid={username:'admin',password:'admin-password'};
 for(const patch of [{username:{}},{username:['admin']},{username:'a'.repeat(81)},{username:'bad\nname'},{password:{}},{password:['password']},{password:'short'},{password:'x'.repeat(73)},{password:'😀'.repeat(19)},{displayName:'x'.repeat(121)}]){
  const r=await f.request('/api/auth/setup',{identity,method:'POST',body:{...valid,...patch}});assert.equal(r.status,400,JSON.stringify(patch));assert.equal(f.db.query('SELECT COUNT(*) n FROM users').rows[0].n,0);
 }
 assert.equal((await f.request('/api/auth/setup',{identity,method:'POST',body:valid})).status,201);
});
test('Existing tombstoned accounts never reopen first-run setup',async t=>{
 const f=await securityServer(t),identity=await f.setup();f.db.query('UPDATE users SET deleted_at=NOW()');const status=await f.request('/api/auth/setup-status');assert.equal(status.body.setupRequired,false);
 assert.equal((await f.request('/api/auth/setup',{method:'POST',identity,body:{username:'other',password:'other-password'}})).status,409);assert.equal(f.db.query('SELECT COUNT(*) n FROM users').rows[0].n,1);
});
for(const change of ['inactive','deleted','password','permissions'])test('Sign-in rechecks '+change+' after password comparison yields',async t=>{
 const f=await securityServer(t);await f.setup();const identity=await f.anonymous(),original=bcrypt.compare;let release,entered;const gate=new Promise(r=>{release=r;}),ready=new Promise(r=>{entered=r;});
 bcrypt.compare=async(...args)=>{const result=await original(...args);entered();await gate;return result;};t.after(()=>{release();bcrypt.compare=original;});
 const pending=f.request('/api/auth/login',{method:'POST',identity,body:{username:'admin',password:'security-admin-password'}});await ready;
 if(change==='inactive')f.db.query('UPDATE users SET active=0');if(change==='deleted')f.db.query('UPDATE users SET deleted_at=NOW()');if(change==='password')f.db.query('UPDATE users SET password_hash=$1',[bcrypt.hashSync('replacement-password',4)]);if(change==='permissions')f.db.query("UPDATE users SET role='viewer',permissions='[]'");release();const response=await pending;
 if(change==='permissions'){assert.equal(response.status,200);assert.deepEqual(response.body.user.permissions,[]);assert.equal(response.body.user.role,'viewer');}else{assert.equal(response.status,change==='inactive'?403:401);const me=await f.request('/api/auth/me',{identity:{...identity,cookie:response.cookie||identity.cookie}});assert.equal(me.body.authenticated,false);}
});
test('Sign-in rechecks account state after session regeneration and rejects corrupt session fingerprints',async t=>{
 const f=await securityServer(t);const admin=await f.setup(),identity=await f.anonymous(),Session=require('express-session').Session,original=Session.prototype.regenerate;
 Session.prototype.regenerate=function(callback){return original.call(this,err=>{f.db.query('UPDATE users SET active=0');callback(err);});};t.after(()=>{Session.prototype.regenerate=original;});
 const r=await f.request('/api/auth/login',{method:'POST',identity,body:{username:'admin',password:'security-admin-password'}});Session.prototype.regenerate=original;assert.equal(r.status,403);f.db.query('UPDATE users SET active=1');
 const row=f.db.query('SELECT sid,sess FROM session').rows.find(r=>r.sess.userId===admin.userId);assert.ok(row);f.db.query('UPDATE session SET sess=$1 WHERE sid=$2',[JSON.stringify({...row.sess,passwordFingerprint:'broken'}),row.sid]);const me=await f.request('/api/auth/me',{identity:admin});assert.equal(me.status,200);assert.equal(me.body.authenticated,false);
});

test('Existing passwords longer than bcrypt input remain usable through sign-in',async t=>{
 const f=await securityServer(t);await f.setup();const password='legacy-'.repeat(15);f.db.query('UPDATE users SET password_hash=$1',[bcrypt.hashSync(password,4)]);const identity=await f.anonymous();const r=await f.request('/api/auth/login',{method:'POST',identity,body:{username:'admin',password}});assert.equal(r.status,200);assert.equal(r.body.user.username,'admin');
});
