'use strict';
// The server manifest owns the release number. Never change dependencies here.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2)+'\n');
const desktop = fs.existsSync('apps/electron/package.json');
const current = read('backend/server/package.json').version;
const requested = process.argv[2];
const version = requested && requested !== '--align' ? requested : current;
assert(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version), 'Expected X.Y.Z');
if (requested) {
  if (requested === '--align') assert(desktop, 'Desktop checkout required');
  else {
    assert.equal(execFileSync('git',['branch','--show-current'],{encoding:'utf8'}).trim(),'server');
    assert(!desktop, 'Set the release version on server');
  }
  execFileSync(process.execPath,['tools/check-licenses.js']);
}
for (const dir of ['backend/server', ...(desktop ? ['apps/electron'] : [])]) {
  const manifest = dir+'/package.json', lockfile = dir+'/package-lock.json';
  const pkg = read(manifest), lock = read(lockfile);
  assert.equal(pkg.version,lock.version,lockfile);
  assert.equal(pkg.version,lock.packages[''].version,lockfile);
  if (!requested) assert.equal(pkg.version,version,'Run npm run sync:desktop on server');
  if (pkg.version === version) continue;
  pkg.version = lock.version = lock.packages[''].version = version;
  write(manifest,pkg);
  write(lockfile,lock);
}
if (requested) execFileSync(process.execPath,['tools/check-licenses.js','--record-review']);
console.log('IGS '+version+(desktop?' (server and desktop)':' (server)'));
