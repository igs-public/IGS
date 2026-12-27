'use strict';
// No install required. Run before npm ci to check the committed supply chain.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
process.chdir(path.join(__dirname, '..'));
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const policy = new Set([
  'MIT', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'Python-2.0',
  'BlueOak-1.0.0', 'WTFPL', 'WTFPL OR ISC', '(WTFPL OR MIT)', '(MIT OR CC0-1.0)',
  'LGPL-3.0-or-later', 'Apache-2.0 AND LGPL-3.0-or-later',
  'Apache-2.0 AND LGPL-3.0-or-later AND MIT'
]);
const manual = new Map([['busboy@1.6.0','MIT'], ['streamsearch@1.1.0','MIT']]);
const server = read('frontend/licenses/server.txt');
assert.equal(read('LICENSE'), read('frontend/licenses/AGPL-3.0.txt'));
assert.equal(read('THIRD_PARTY_NOTICES.md'), read('frontend/licenses/notices.txt'));
const files = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];
let count = 0;
const projects = ['.', 'backend/server'];
const desktop = 'apps/electron';
if (['package.json','package-lock.json','reviewed-lock.json'].some(file => fs.existsSync(path.join(desktop,file))))
  projects.push(desktop);
for (const dir of projects) {
  const file = path.join(dir, 'package-lock.json');
  files.push(file);
  const pkgs = JSON.parse(read(file)).packages;
  const pkg = JSON.parse(read(path.join(dir, 'package.json')));
  assert.equal(pkg.license, 'AGPL-3.0-only');
  assert.equal(pkgs[''].license, pkg.license);
  for (const field of ['dependencies','optionalDependencies','devDependencies','peerDependencies'])
    assert.deepEqual(pkg[field], pkgs[''][field], dir + ' stale lockfile ' + field);
  for (const [key, dep] of Object.entries(pkgs)) {
    if (!key) continue;
    const id = key.split('node_modules/').pop() + '@' + dep.version;
    assert(policy.has(dep.license ?? manual.get(id)), 'Unreviewed license ' + id);
    assert(dep.resolved?.startsWith('https://registry.npmjs.org/') && dep.integrity, 'Unpinned ' + id);
    if (dir === 'backend/server') assert(server.includes('=== ' + id + ' ==='), 'Missing notice ' + id);
    count++;
  }
}
for (const dir of ['frontend/vendor', 'frontend/licenses']) {
  for (const name of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, name);
    if (fs.lstatSync(file).isDirectory()) continue;
    assert(fs.lstatSync(file).isFile(), file);
    files.push(file);
  }
}
const digests = {};
for (const file of files.sort()) {
  const key = file.split(path.sep).join('/');
  const data = key.startsWith('frontend/vendor/') ? fs.readFileSync(file) : read(file);
  digests[key] = crypto.createHash('sha256').update(data).digest('hex');
}
function verify(manifest, digests) {
  if (process.argv[2] === '--record-review') {
    fs.writeFileSync(manifest, JSON.stringify(digests, null, 2) + '\n');
  } else {
    assert.deepEqual(digests, JSON.parse(read(manifest)), 'Dependency files changed. Review sources and licenses.');
  }
}
const lock = 'apps/electron/package-lock.json';
if (projects.includes(desktop)) {
  verify('apps/electron/reviewed-lock.json', {[lock]: digests[lock]});
  delete digests[lock];
}
verify('tools/reviewed-files.json', digests);
assert(!/https?:\/\//.test(read('frontend/js/scanner/scanner-loaders.js')), 'External scanner loader');
console.log('Verified ' + count + ' lock entries and ' + files.length + ' reviewed files.');
