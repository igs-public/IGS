'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../frontend');

for (const file of ['index.html', 'login.html', 'app.html', 'phone.html']) {
  test(file + ' loads shipped browser scripts in dependency order', () => {
    const html = fs.readFileSync(path.join(root, file), 'utf8');
    const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)]
      .map(match => new URL(match[1], 'https://localhost/').pathname);
    for (const src of scripts) assert.ok(fs.existsSync(path.join(root, src)), src);
    assert.equal(new Set(scripts).size, scripts.length);
    if (file === 'app.html') {
      for (const [dependency, consumer] of [
        ['inventory-view', 'inventory'], ['settings-view', 'settings'],
        ['map-view', 'map'], ['invoice-parser', 'import'],
      ]) {
        const index = name => scripts.indexOf('/js/modules/' + name + '.js');
        assert.ok(index(dependency) >= 0 && index(dependency) < index(consumer), dependency);
      }
    }
  });
}
