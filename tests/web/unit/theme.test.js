const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/core/theme.js'), 'utf8');
function boot(saved, dark = false) {
  const listeners = {};
  const root = { style: {}, setAttribute(key, value) { this[key] = value; } };
  const storage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const media = { matches: dark, addEventListener: (_, fn) => { listeners.system = fn; } };
  const window = { matchMedia: () => media, dispatchEvent() {}, addEventListener: (name, fn) => { listeners[name] = fn; } };
  vm.runInNewContext(source, { window, document: { documentElement: root }, localStorage: storage, CustomEvent: class {} });
  return { window, root, media, listeners, saved: () => saved };
}
test('appearance persists explicit choices and follows OS only in system mode', () => {
  const s = boot(null);
  assert.equal(s.root['data-theme'], 'light');
  s.media.matches = true;
  s.listeners.system();
  assert.equal(s.root['data-theme'], 'dark');
  s.window.IGSTheme.setMode('light');
  s.listeners.system();
  assert.equal(s.root['data-theme'], 'light');
  assert.equal(s.saved(), 'light');
  assert.equal(boot(s.saved(), true).root['data-theme'], 'light');
  s.window.IGSTheme.setMode('system');
  assert.equal(s.root['data-theme'], 'dark');
});
test('appearance applies saved dark before authentication and handles storage changes', () => {
  const s = boot('dark');
  assert.equal(s.root.style.colorScheme, 'dark');
  s.listeners.storage({ key: 'igs.appearance', newValue: 'light' });
  assert.equal(s.root['data-theme'], 'light');
});
