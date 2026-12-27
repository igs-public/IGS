'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const web = path.resolve(__dirname, '../../../frontend');
const read = name => fs.readFileSync(path.join(web, name), 'utf8');

test('license links are local and all notice files are present', () => {
  for (const file of ['app.html', 'login.html', 'phone.html'])
    assert.match(read(file), /href="\/licenses.html"/);
  const links = [...read('licenses.html').matchAll(/href="([^"]+)"/g)];
  assert(links.length >= 8);
  for (const [, url] of links) {
    assert(url.startsWith('/') && !url.startsWith('//'));
    assert(read(url).length > 100);
  }
});

test('SheetJS CE preserves barcode zeros, pounds and Unicode on XLSX round trip', () => {
  const xlsx = require(path.join(web, 'vendor/sheetjs/xlsx.full.min.js'));
  assert.equal(xlsx.version, '0.20.3');
  const book = xlsx.utils.book_new();
  const rows = [['Barcode', 'Item', 'lb'], ['001234567890', 'Café', 1.375]];
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), 'Test');
  const bytes = xlsx.write(book, {type:'buffer', bookType:'xlsx'});
  const sheet = xlsx.read(bytes, {type:'buffer'}).Sheets.Test;
  assert.deepEqual(xlsx.utils.sheet_to_json(sheet, {header:1}), rows);
});

test('classic QR worker decodes a locally generated label', () => {
  const ctx = {};
  vm.runInNewContext(read('vendor/qrcode/qrcode.min.js'), ctx);
  const label = 'IGS-000458';
  const matrix = ctx.QRCode.create(label).modules;
  const width = (matrix.size + 8) * 5;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 20; y < width - 20; y++) {
    for (let x = 20; x < width - 20; x++) {
      const i = (y * width + x) * 4;
      if (matrix.get(Math.floor(y/5)-4, Math.floor(x/5)-4)) pixels.fill(0, i, i+3);
    }
  }
  let result;
  const self = {postMessage: message => { result = message; }};
  vm.runInNewContext(read('vendor/qr-scanner/qr-scanner-worker.min.worker.js'), {self});
  self.onmessage({data:{id:1,type:'decode',data:{width,height:width,data:pixels}}});
  assert.equal(result.data, label);
});
