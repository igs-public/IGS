'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('shared item image URL preserves direct URLs and versioned image paths', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/core/utils-dom.js'), 'utf8');
  const context = vm.createContext({ window: {} });
  vm.runInContext(source, context);
  assert.equal(context.itemImageUrl({ image_url: '/direct', image_path: 'stored', id: 'x' }), '/direct');
  assert.equal(context.itemImageUrl({ imagePath: 'stored', id: 'a/b', imageUpdatedAt: 'a b' }), '/api/items/a%2Fb/image?v=a%20b');
  assert.equal(context.itemImageUrl({ image_path: 'stored', id: 'x', updated_at: 'v1' }), '/api/items/x/image?v=v1');
  assert.equal(context.itemImageUrl({}), '');
});
