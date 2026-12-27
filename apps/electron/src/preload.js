const {ipcRenderer}=require('electron');
const get=id=>document.getElementById(id);
ipcRenderer.on('initial',(_,data)=>{
  get('error').textContent=data.error;
  if(data.origin)get('url').value=data.origin;
});
window.addEventListener('DOMContentLoaded',()=>{
  get('modes').onsubmit=async e=>{
    e.preventDefault();
    const mode=e.submitter.value;
    get('buttons').disabled=true;
    get('error').textContent=mode==='local'?'Starting local inventory…':'Checking server…';
    get('error').textContent=await ipcRenderer.invoke('choose',{mode,origin:get('url').value.trim()})||'';
    get('buttons').disabled=false;
  };
});
