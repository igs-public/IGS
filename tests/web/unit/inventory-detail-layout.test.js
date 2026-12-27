'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const inventorySource = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/inventory-view.js'), 'utf8') + '\n' +
  fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/modules/inventory.js'), 'utf8');
const styles = fs.readFileSync(path.resolve(__dirname, '../../../frontend/css/style.css'), 'utf8');

test('item detail quick actions stay above item fields and movement details', () => {
  const modal = inventorySource.slice(
    inventorySource.indexOf('<!-- Item detail modal -->'),
    inventorySource.indexOf('<!-- Confirm dialog -->')
  );

  const actions = modal.indexOf('class="item-detail-actions" id="detail-actions"');
  const fields = modal.indexOf('id="detail-body"');
  assert.ok(actions >= 0, 'quick action bar is rendered in the item detail modal');
  assert.ok(fields >= 0, 'item detail fields are rendered in the item detail modal');
  assert.ok(actions < fields, 'quick action bar appears before item detail fields');
  assert.match(inventorySource, /id="detail-btn-batches"/);
  assert.match(inventorySource, /id="detail-btn-label"/);
  assert.match(inventorySource, /id="detail-btn-edit"/);
  assert.match(styles, /\.item-detail-actions\s*\{[\s\S]*?flex-wrap:\s*wrap/);
});
