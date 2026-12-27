'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const cwd = path.resolve(__dirname, '../../..');

test('tracked sources exclude local account paths, raw imports and credentials', () => {
  const files = execFileSync('git',['ls-files','-z'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean);
  const privateFile = /(?:^|\/)(?:\.igs-deploy|backups|\.ssh|\.aws|node_modules)(?:\/|$)|(?:^|\/)(?:\.env(?:\..*)?|backup-password\.txt|\.npmrc)$|\.(?:env|ttx|pem|key|p12|pfx|igsbackup|sqlite3?|db3?)(?:$|[-.])/i;
  const personalPath = /(?:\/(?:Users|home)\/[^\/\s]+\/|[a-zA-Z]:\\+Users\\+[^\\\s]+\\+|\/var\/folders\/\w+\/\w{12,}\/)/;
  const problems = [];
  for (const file of files) {
    if (path.basename(file) === '.env.example') {
      const template=fs.readFileSync(path.join(cwd,file),'utf8');
      if (template.split(/\r?\n/).some(line =>
        /^\s*\w*(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY)\s*=\s*\S+/.test(line))) problems.push(file);
      continue;
    }
    if (privateFile.test(file) || (/\.csv$/i.test(file))) problems.push(file);
    if (!/\.(?:md|json|js|html|sh|py|yml|yaml|sql|txt)$/.test(file)) continue;
    if (personalPath.test(fs.readFileSync(path.join(cwd,file),'utf8'))) problems.push(file);
  }
  assert.deepEqual(problems, [], 'Check these tracked files for private data');
});
