'use strict';
// Resolve Git objects, never a moving branch, after the run has been pinned.
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim();
const versionAt = (commit,dir) => JSON.parse(git('show',commit+':'+dir+'/package.json')).version;

function validateRef(ref, version) {
  assert.match(version,/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert(ref === 'refs/heads/server' || ref === 'refs/tags/v'+version, 'Expected server or its exact vX.Y.Z tag');
}

function verify(pair, ref, sha) {
  for (const id of [pair.server,pair.electron]) assert.match(id,/^[a-f0-9]{40}$/);
  assert.equal(pair.server,sha,'Wrong server revision');
  validateRef(ref,pair.version);
  assert.equal(versionAt(pair.server,'backend/server'),pair.version);
  assert.equal(versionAt(pair.electron,'apps/electron'),pair.version);
  git('merge-base','--is-ancestor',pair.server,pair.electron);
  assert.equal(git('diff','--name-only',pair.server,pair.electron,'--','.',':(exclude)apps/electron/**'),'',
    'Desktop revision contains unexpected shared files');
}

if (require.main === module) {
  const {GITHUB_REF:ref,GITHUB_SHA:sha,GITHUB_OUTPUT:output,RUNNER_TEMP:tmp}=process.env;
  const file=tmp+'/revisions.json';
  const version=versionAt(sha,'backend/server');
  validateRef(ref,version);
  if (!fs.existsSync(file)) {
    assert.equal(git('rev-parse','refs/remotes/origin/server'),sha,'Superseded server commit');
    git('switch','-C','server',sha);
    git('branch','electron','refs/remotes/origin/electron');
    execFileSync(process.execPath,['tools/sync-desktop.js'],{stdio:'inherit'});
    const pair={server:sha,electron:git('rev-parse','refs/heads/electron'),version};
    verify(pair,ref,sha);
    fs.writeFileSync(file,JSON.stringify(pair,null,2)+'\n',{flag:'wx'});
  }
  const pair=JSON.parse(fs.readFileSync(file,'utf8'));
  verify(pair,ref,sha);
  fs.appendFileSync(output,'electron='+pair.electron+'\nversion='+pair.version+'\n');
}
module.exports={validateRef,verify};
