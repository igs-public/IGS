'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const loader = path.resolve(__dirname, '../../../frontend/js/excel-loader.js');
function harness(initial) {
  const scripts = [];
  const window = { XLSX: initial };
  const document = {
    createElement: () => ({ remove() { scripts.splice(scripts.indexOf(this), 1); } }),
    head: { appendChild(script) { scripts.push(script); } },
  };
  if (fs.existsSync(loader)) vm.runInNewContext(fs.readFileSync(loader, 'utf8'), { window, document });
  return { window, scripts };
}
test('concurrent callers share one pending local load', async () => {
  const { window, scripts } = harness();
  const first = window.IGSExcel.load();
  const second = window.IGSExcel.load();
  assert.equal(first, second);
  assert.equal(scripts.length, 1);
  window.XLSX = { read() {} };
  scripts[0].onload();
  assert.equal(await second, await first);
});
test('failed transport rejects callers, removes script, and permits retry', async () => {
  const { window, scripts } = harness();
  const failed = window.IGSExcel.load();
  const rejection = assert.rejects(failed, /Excel parser.*retry/i);
  assert.equal(typeof scripts[0].onerror, 'function', 'transport failure must reject');
  scripts[0].onerror();
  await rejection;
  assert.equal(scripts.length, 0);
  const retry = window.IGSExcel.load();
  assert.notEqual(retry, failed);
  assert.equal(scripts.length, 1);
  window.XLSX = { read() {} };
  scripts[0].onload();
  assert.equal(await retry, window.XLSX);
});
test('already-loaded parser needs no script', async () => {
  const parser = { read() {} };
  const { window, scripts } = harness(parser);
  const result = window.IGSExcel.load();
  assert.equal(scripts.length, 0);
  assert.equal(await result, parser);
});
test('load without parser rejects and permits retry', async () => {
  const { window, scripts } = harness();
  const failed = window.IGSExcel.load();
  scripts[0].onload();
  await assert.rejects(failed, /Excel parser.*retry/i);
  assert.equal(scripts.length, 0);
  const retry = window.IGSExcel.load();
  window.XLSX = { read() {} };
  scripts[0].onload();
  assert.equal(await retry, window.XLSX);
});
test('Print Queue export awaits shared loader without a CDN transport', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/print-queue.js'), 'utf8');
  const body = source.slice(source.indexOf('  async function exportQueueXLSX('), source.indexOf('  function exportQueueCSV('));
  let loads = 0;
  let exported;
  const XLSX = require('../../../frontend/vendor/sheetjs/xlsx.full.min.js');
  const parser = { ...XLSX, writeFile(book) { exported = book; } };
  const window = { IGSExcel: { async load() { loads++; return parser; } } };
  vm.runInNewContext(`(function () { ${body}; window.exportQueue = exportQueueXLSX; })()`, {
    window, document: { createElement() { throw new Error('Export bypassed shared loader'); } }, showToast() {},
  });
  await window.exportQueue([{ id: 'one', itemName: 'Offline Café', sku: 'SKU-1', price: 3.99 }]);
  assert.equal(loads, 1);
  assert.equal(exported.Sheets['Print Queue'].B2.v, 'Offline Café');
});
test('first Excel request loads bundled parser and caches the result', async () => {
  const { window, scripts } = harness();
  assert.equal(typeof window.IGSExcel?.load, 'function', 'shared Excel loader must be registered');
  const first = window.IGSExcel.load();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, '/vendor/sheetjs/xlsx.full.min.js');
  window.XLSX = { read() {} };
  scripts[0].onload();
  assert.equal(await first, window.XLSX);
  assert.equal(window.IGSExcel.load(), first);
  assert.equal(scripts.length, 1);
});
