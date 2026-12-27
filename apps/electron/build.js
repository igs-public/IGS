'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const stage=path.join(__dirname,'runtime');
const dev=process.argv[2]==='dev';
const os=dev?process.platform:process.argv[2], cpu=dev?process.arch:process.argv[3];
const run=(cmd,args,cwd=__dirname)=>execFileSync(cmd,args,{cwd,stdio:'inherit'});
// Copy only tracked application sources. Install native dependencies for the target.
fs.rmSync(stage,{force:true,recursive:true});
const files=execFileSync('git',['ls-files','-z','frontend','backend/server'],{cwd:root,encoding:'utf8'});
for(const name of files.split('\0')){
  if(!name || /^backend\/server\/(test|scripts)\//.test(name))continue;
  if(!/\.(js|html|png|css|svg|json|webmanifest|woff2|ico|txt|wasm|sql|md)$/.test(name))throw Error('Review runtime file '+name);
  const target=path.join(stage,name);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(path.join(root,name),target);
}
run(process.execPath,[path.join(root,'deploy/docker/v3-pages.js')],path.join(stage,'frontend'));
const backend=path.join(stage,'backend/server');
fs.copyFileSync('local.js',path.join(backend,'local.js'));
run(process.execPath,[process.env.npm_execpath,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--os='+os,'--cpu='+cpu],backend);
require('../../tools/prune-runtime')(path.join(backend,'node_modules'));
if(!fs.existsSync(path.join(backend,'node_modules/@img/sharp-'+os+'-'+cpu)))throw Error('Missing photo library');
if(dev)run(require('electron'),['.']);
else {
  // Use makensis.exe directly on Windows. The 1.2.1 .cmd wrapper loses quoting.
  // Keep the unified toolset for cross-building on Apple Silicon.
  const nativeNsis=os==='win32' && process.platform==='win32'?['-c.toolsets.nsis=0.0.0']:[];
  run(process.execPath,[require.resolve('electron-builder/cli.js'),os==='darwin'?'--mac':'--win',
    os==='darwin'?'dmg':'nsis','--'+cpu,'--publish','never',...nativeNsis]);
}
