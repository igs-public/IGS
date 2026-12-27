'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const read = p => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));

test('root verification visibly runs backend, browser and v3 gates without workspaces', () => {
  const manifest = read('package.json');
  assert.equal(manifest.private, true);
  assert.equal(manifest.workspaces, undefined);
  assert.equal(manifest.scripts.test, 'npm run test:web && npm run test:v3');
  assert.equal(manifest.scripts['check:release'], 'npm run test:full');
  assert.equal(manifest.scripts['test:full'], 'node tests/v3/run.js full');
  assert.equal(manifest.scripts['test:compat'], 'npm --prefix backend/server test');
  assert.equal(manifest.scripts['test:v3'], 'node --test tests/v3/*.test.js');
  assert.equal(manifest.scripts['test:web'], 'node --test tests/web/unit/*.test.js');
  assert.deepEqual(manifest.engines, { node: '>=22.23.4' });
  const lock = read('package-lock.json');
  assert.deepEqual(lock.packages[''].engines, manifest.engines);
  assert.equal(lock.packages[''].name, manifest.name);
});

test('both application manifests and lock roots declare the verified Node baseline', () => {
  for (const dir of ['backend/server', '.']) {
    const manifest = read(`${dir}/package.json`);
    const lock = read(`${dir}/package-lock.json`);
    assert.deepEqual(manifest.engines, { node: '>=22.23.4' }, dir);
    assert.deepEqual(lock.packages[''].engines, manifest.engines, dir);
    assert.equal(lock.packages[''].version, manifest.version, dir);
  }
});
