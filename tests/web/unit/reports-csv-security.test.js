'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/reports.js'), 'utf8');
const start = source.indexOf('function exportCSV(');
const end = source.indexOf('\n\n// ── Confirm Modal', start);

test('reports CSV treats formula-like text as text while preserving numeric values', () => {
  let downloaded;
  const context = {
    downloadCSV: (_name, csv) => { downloaded = csv; },
    showToast() {},
    Date: class extends Date { toISOString() { return '2026-11-05T00:00:00.000Z'; } },
  };
  vm.runInNewContext(source.slice(start, end) + '\nglobalThis.exportCSV = exportCSV;', context);
  context.exportCSV([
    { note: '=HYPERLINK("https://example.test","open")', delta: '-3' },
    { note: ' \t@SUM(1,1)', delta: 2 },
  ], ['note', 'delta'], 'received');

  assert.match(downloaded, /"'=HYPERLINK\(""https:\/\/example\.test"",""open""\)"/);
  assert.match(downloaded, /"' \t@SUM\(1,1\)"/);
  assert.match(downloaded, /,"-3"/);
  assert.match(downloaded, /,"2"/);
});
