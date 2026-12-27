'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const rules = fs.readFileSync(path.join(root, '.dockerignore'), 'utf8')
  .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));

// Static policy guards, not an emulation of Docker's pattern matcher.
// A real Docker build remains the integration gate for COPY/context behavior.
test('Docker context policy excludes private data, secrets and QA output', () => {
  for (const rule of [
    '**/node_modules', '.git', '.worktrees', 'release', 'Data*', '**/Data*',
    '**/*.csv', '**/*.ttx', '**/*.bak', '**/*.sqlite3', '**/*.sqlite3-*', '**/*.db3',
    '**/backup-password.txt', '**/fixtures.local.json', '**/.igs-deploy',
    '**/.env', '**/.env.*', '**/*.env',
    '**/*.sqlite', '**/*.sqlite-*', '**/*.sqlite.*', '**/*.db', '**/*.db-*', '**/*.db.*',
    '**/backups', '**/*.igsbackup', '**/*.igsbackup.partial', '.igs-deploy',
    'test-results', 'playwright-report', 'qa-artifacts', 'coverage',
    '**/*.log', '**/.DS_Store', 'sqdiagram.png',
  ]) assert.ok(rules.includes(rule), `Missing Docker context exclusion: ${rule}`);
  assert.deepEqual(rules.filter(rule => rule.startsWith('!')), ['!**/.env.example'],
    'Only the non-secret example environment file may override exclusions');
  assert.ok(rules.indexOf('!**/.env.example') > rules.indexOf('**/.env.*'));
});

test('Docker context policy keeps source, lockfiles and bundled assets available', () => {
  for (const rule of ['*', '**', 'frontend', 'frontend/**', 'backend', 'backend/**',
    '**/*.json', '**/*.png', '**/*.ico', '**/*.wasm']) {
    assert.ok(!rules.includes(rule), `Blanket exclusion could break Docker COPY: ${rule}`);
  }
  for (const file of [
    'backend/server/package.json', 'backend/server/package-lock.json',
    'backend/server/index.js', 'backend/server/db/sqlite/schema.sql',
    'backend/server/db/sqlite/unify-inventory.js',
    'deploy/docker/Dockerfile.api', 'deploy/docker/Dockerfile.web',
    'deploy/docker/nginx.conf', 'frontend/phone.html',
    'frontend/vendor/barcode-detector-polyfill/zbar.wasm',
  ]) assert.ok(fs.existsSync(path.join(root, file)), `Missing build input: ${file}`);
});

test('runtime pruning drops CI credentials and example keys but preserves notices', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'igs-prune-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const dep = path.join(dir, 'debug', 'node_modules', 'dotenv');
  fs.mkdirSync(dep, {recursive:true});
  for (const name of ['.coveralls.yml','.npmrc','README.md','README-es.md','LICENSE','index.js'])
    fs.writeFileSync(path.join(dep,name),'fixture');
  require('../../../tools/prune-runtime')(dir);
  assert.deepEqual(fs.readdirSync(dep).sort(), ['LICENSE','index.js']);
});
