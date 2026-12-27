"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/invoices.js"), "utf8");

test("invoice detail loads saved lines and adapts durable line fields for the table", () => {
  assert.match(source, /await window\.DB\.getInvoiceLines\(inv\.id\)/);
  const context = vm.createContext({
    window: { IGS_PAGES: {} },
    escHtml: value => String(value ?? ""),
  });
  vm.runInContext(source, context);
  const rows = vm.runInContext(`_invoicesDetailRows([
    { sku: 'SKU-100', name: 'Received product', qtyReceived: 4, qtyOrdered: 5, unitCost: 2.75 },
    { upc: '012345678905', name: 'Original import row', qty: 0, costPerCase: 3.5, _department: 'Frozen' }
  ])`, context);

  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [
    { sku: 'SKU-100', name: 'Received product', qtyReceived: 4, qtyOrdered: 5, unitCost: 2.75, qty: 4, costPerCase: 2.75, productCode: 'SKU-100', _department: 'Invoice items' },
    { upc: '012345678905', name: 'Original import row', qty: 0, costPerCase: 3.5, _department: 'Frozen', productCode: '012345678905' },
  ]);
});
