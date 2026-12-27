'use strict';
function choice(input){
  if(input?.mode==='local')return {mode:'local'};
  if(input?.mode!=='remote')throw Error('Select a mode.');
  let url;
  try{url=new URL(input.origin);}catch{throw Error('Enter the complete server URL.');}
  const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(url.username||url.password||url.href!==url.origin+'/'||
    !(url.protocol==='https:' || (loopback && url.protocol==='http:')))
    throw Error('Use an HTTPS server address without a path or credentials. HTTP is allowed on this computer only.');
  return {mode:'remote',origin:url.origin};
}
module.exports={choice};
