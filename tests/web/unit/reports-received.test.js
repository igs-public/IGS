'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/reports.js'), 'utf8');

function reportsContext() {
  const context = vm.createContext({ window: { IGS_PAGES: {}, LogsDB: {} } });
  vm.runInContext(source, context);
  return context;
}

test('received reports include invoice-import receipt entries and exclude returns', () => {
  const context = reportsContext();

  assert.equal(vm.runInContext("isReceivedStockLog({ type: 'batch_in' })", context), true);
  assert.equal(vm.runInContext("isReceivedStockLog({ type: 'invoice_in' })", context), true);
  assert.equal(vm.runInContext("isReceivedStockLog({ logType: 'invoice_in' })", context), true);
  assert.equal(vm.runInContext("isReceivedStockLog({ type: 'invoice_return' })", context), false);
  assert.equal(vm.runInContext("receivedSupplier({ supplier: 'North Supplier' })", context), 'North Supplier');
});
