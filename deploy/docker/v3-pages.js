'use strict';

// Use the regular entry pages and load only controllers backed by the v3 ledger.
const fs=require('node:fs');
const {createHash}=require('node:crypto');

// A previous deployment can still be in the browser's HTTP cache, even after
// the service worker fetches fresh HTML. Change URLs whenever the bytes change.
function versionAssets(html) {
  return html.replace(/(src|href)="(\/[^"?]+\.(?:js|css))(?:\?[^"]*)?"/g,(_,attr,url)=>{
    const revision=createHash('sha256').update(fs.readFileSync('.'+url)).digest('hex').slice(0,16);
    return `${attr}="${url}?v=${revision}"`;
  });
}

const shared=new Set(['api-config','branding','theme','pwa','auth-check','session-activity',
  'api-json','diagnostics','ui','utils-dom','site-context','footer','dashboard','inventory-view',
  'scanner-loaders','scanner-runtime','scanner','print-queue','label-print','excel-loader','settings-view','settings-suppliers','settings-ui','settings-users','settings','manual-invoice','invoices','reconciliation','orders','bottom-nav','router','phone-app']);
for(const file of ['app.html','phone.html']) {
  const html=fs.readFileSync(file,'utf8')
    .replace('</head>','<link rel="stylesheet" href="/v3/style.css" />\n</head>')
    .replace(/<script src="\/js\/(?:[\w-]+\/)?([\w-]+)\.js[^"]*"[^>]*><\/script>/g,(tag,name)=>{
      if(name==='db') return tag+'<script src="/v3/db.js"></script>';
      if(name==='bottom-nav'||name==='phone-app') return '<script src="/v3/app.js"></script>\n  '+tag;
      return shared.has(name)?tag:'';
    });
  for(const script of ['/v3/app.js','/v3/db.js',file==='app.html'?'router.js':'phone-app.js']) {
    if(!html.includes(script)) throw Error('Missing '+script+' in '+file);
  }
  fs.writeFileSync(file,versionAssets(html));
}
if(fs.existsSync('igs-source.zip')) throw Error('Source archive must remain outside the web build');
const login=fs.readFileSync('login.html','utf8').replaceAll('.igs-deploy/setup/token.txt','.igs-deploy/v3-setup/token.txt');
fs.writeFileSync('login.html',versionAssets(login));
fs.writeFileSync('index.html',versionAssets(fs.readFileSync('index.html','utf8')));
