'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');

// --no-index tests policy even if a representative path is already tracked.
// Inputs are synthetic path strings only: no secrets or files are created.
function ignoredPaths(paths) {
  const result = spawnSync('git', ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '-z', '--stdin'], {
    cwd: root, encoding: 'utf8', input: paths.join('\0') + '\0'
  });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  return new Set(result.stdout.split('\0').filter(Boolean));
}

test('Git ignores private and generated artifacts at root and nested source locations', () => {
  const names = [
    '.env', '.env.local', '.env.production', 'private.env',
    'store.sqlite', 'store.sqlite-wal', 'store.sqlite-shm', 'store.sqlite-journal',
    'store.sqlite.rollback', 'store.db', 'store.db-wal', 'store.db-shm',
    'store.db-journal', 'store.db.rollback', 'backups/store.json', 'store.igsbackup', 'store.igsbackup.partial',
    'DataPrivate/store.json', 'sample.csv', 'sale.ttx', 'store.sqlite3', 'store.sqlite3-wal',
    'store.db3', 'store.bak', 'backup-password.txt', 'fixtures.local.json', '.igs-deploy/config.json', 'private.key', 'private.pem',
    'private.p12', 'private.pfx', 'test-results/run.json',
    'playwright-report/index.html', 'qa-artifacts/screen.png', 'coverage/result.json', 'debug.log'
  ];
  const paths = ['', 'frontend/synthetic-policy/', 'backend/server/synthetic-policy/']
    .flatMap(prefix => names.map(name => prefix + name));
  const ignored = ignoredPaths(paths);
  assert.deepEqual(paths.filter(p => !ignored.has(p)), [], 'private/generated paths escaped Git policy');
});

test('Git preserves example templates, source, documented QA, scanner and native assets', () => {
  const paths = [
    '.env.example', 'backend/server/.env.example', 'frontend/synthetic-policy/.env.example',
    'frontend/index.html', 'frontend/js/modules/reports.js', 'frontend/js/modules/test-utils.js',
    'frontend/vendor/qr-scanner/qr-scanner-worker.min.js', 'frontend/vendor/zxing/reader.wasm',
    'frontend/icons/icon-192.png', 'frontend/phone.webmanifest',
    'docs/qa/synthetic-report.md', 'docs/sqlite-database-diagram.png',
    'backend/server/test/fixtures/synthetic-public.json', 'frontend/native/reader.node',
    'frontend/native/reader.dll'
  ];
  assert.deepEqual([...ignoredPaths(paths)], [], 'legitimate source/example assets must not be ignored');
});
