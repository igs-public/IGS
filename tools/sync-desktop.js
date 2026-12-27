'use strict';
// Build a candidate locally. Leave both branch tips intact on failure.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim();
if (git('branch','--show-current') !== 'server' || git('status','--porcelain'))
  throw Error('Run from a clean server checkout with shared changes committed');
if (git('worktree','list','--porcelain').includes('branch refs/heads/electron'))
  throw Error('Close the separate electron worktree before updating its branch');
const server = git('rev-parse','refs/heads/server');
const desktop = git('rev-parse','refs/heads/electron');
const folder = fs.mkdtempSync(path.join(os.tmpdir(),'igs-sync-'));
const candidate = (...args) => git('-C',folder,...args);
const run = (...args) => execFileSync(process.execPath,args,{cwd:folder,stdio:'inherit'});
const changed = git('merge-base',server,desktop) !== server;
let attached = false;
try {
  git('worktree','add','--detach',folder,desktop);
  attached = true;
  if (changed) candidate('merge','--no-ff','--no-commit',server);
  const drift = candidate('diff','--name-only',server,'--','.',':(exclude)apps/electron/**');
  if (drift) throw Error('Unexpected shared differences:\n'+drift);
  if (changed) run('tools/version.js','--align');
  run('tools/version.js');
  run('tools/check-licenses.js');
  run('--test',...fs.readdirSync(path.join(folder,'apps/electron/test'))
    .filter(f=>f.endsWith('.test.js')).map(f=>'apps/electron/test/'+f));
  if (changed) {
    candidate('add','apps/electron/package.json','apps/electron/package-lock.json','apps/electron/reviewed-lock.json');
    candidate('commit','-m','Sync shared inventory from server '+server.slice(0,10));
    if (git('rev-parse','refs/heads/server') !== server) throw Error('Server advanced during validation');
    git('update-ref','-m','Validated local server sync','refs/heads/electron',candidate('rev-parse','HEAD'),desktop);
  }
  console.log(changed?'Updated local electron branch':'Already synchronized');
} finally {
  if (attached) git('worktree','remove','--force',folder);
  else fs.rmdirSync(folder);
}
