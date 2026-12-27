'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {validateRef} = require('../../../tools/revision-pair');

test('only the server branch and exact unified release tag are accepted',()=>{
  const version='1.2.3';
  for(const ref of ['refs/heads/server','refs/tags/v1.2.3']) validateRef(ref,version);
  for(const ref of ['refs/heads/electron','refs/tags/v1.2.4','refs/tags/v1.2.3-beta',
    'refs/tags/server-v1.2.3','refs/tags/electron-v1.2.3','refs/tags/v1x2x3'])
    assert.throws(()=>validateRef(ref,version));
});

test('release requires both build matrices and validation, desktop checkout uses the pin',()=>{
  const workflow=fs.readFileSync(path.join(__dirname,'../../../.github/workflows/inventory.yml'),'utf8');
  const publish=workflow.slice(workflow.indexOf('\n  publish:'));
  assert.match(publish,/if: github.event_name == 'push' && startsWith\(github.ref, 'refs\/tags\/v'\)/);
  assert.match(publish,/needs: \[validate, sync, images, desktop\]/);
  assert.match(workflow,/ref: \$\{\{ needs.sync.outputs.electron \}\}/);
  assert.match(workflow,/arch: \[amd64, arm64\]/);
  assert.equal(workflow.match(/- runner:/g).length,2);
  for(const job of ['images','desktop','publish']) {
    const start=workflow.indexOf('\n  '+job+':');
    assert.ok(start>0);
    const gate=workflow.slice(start).split('\n').find(line=>line.startsWith('    if:'));
    assert.ok(gate.includes("vars.IGS_PACKAGE_RELEASES == 'true'"));
    assert.ok(gate.includes("startsWith(github.ref, 'refs/tags/v')"));
  }
  assert.doesNotMatch(workflow,/cpu: arm64|mac-arm64/);
  for(const name of ['release-files.sh','publish-release.sh']) {
    const body=fs.readFileSync(path.join(__dirname,'../../../tools',name),'utf8');
    assert.doesNotMatch(body,/mac-arm64/);
    assert.match(body,/mac-x64/);
    assert.match(body,/win-x64/);
  }
  assert.equal(workflow.match(/packages: write/g).length,1);
  assert(publish.includes('packages: write'));
});

test('release files guard explicitly stops on a branch even under older Bash',()=>{
  const result=require('node:child_process').spawnSync('bash',
    [path.join(__dirname,'../../../tools/release-files.sh')],
    {env:{...process.env,VERSION:'1.2.3',GITHUB_REF:'refs/heads/server'},encoding:'utf8'});
  assert.equal(result.status,1);
  assert.equal(result.stderr,'');
});
