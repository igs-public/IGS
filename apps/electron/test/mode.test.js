'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {choice}=require('../src/mode');
test('local mode discards server details',()=>{
  assert.deepEqual(choice({mode:'local',origin:'https://old.example'}),{mode:'local'});
});
test('only a normalized origin is remembered',()=>{
  for(const origin of ['https://inventory.example','http://localhost:8080','http://127.0.0.1:8080','http://[::1]:8080'])
    assert.deepEqual(choice({mode:'remote',origin:origin+'/',password:'test'}),{mode:'remote',origin});
});
test('reject invalid destinations and ambiguous mode',()=>{
  for(const origin of ['file:///tmp','https://user:pass@inventory.example','http://inventory.example',
    'https://inventory.example/app.html','https://example.org/?token=example','javascript:void(0)',''])
    assert.throws(()=>choice({mode:'remote',origin}));
  assert.throws(()=>choice({mode:'both'}));
});
