'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../../frontend/js/core/branding.js'), 'utf8');

function image(initial) {
  return {
    dataset: {},
    src: initial,
    alt: '',
    getAttribute(name) { return name === 'src' ? initial : null; },
  };
}

test('runtime branding updates names, browser icons, and an external API logo safely', async () => {
  const names = [{ textContent: '' }];
  const logo = image('/icons/icon-192.png');
  const favicon = {
    dataset: {},
    href: '/favicon.ico',
    getAttribute(name) { return name === 'href' ? '/favicon.ico' : null; },
  };
  const storage = new Map();
  const events = [];
  const document = {
    title: 'IGS Inventory — Login',
    readyState: 'complete',
    documentElement: { dataset: {} },
    querySelectorAll(selector) {
      if (selector === '[data-brand-name]') return names;
      if (selector === '[data-brand-logo]') return [logo];
      return [];
    },
    querySelector(selector) {
      return selector.includes('icon') ? favicon : null;
    },
  };
  const window = {
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    IGSApi: { apiUrl: resource => `https://inventory.example.test${resource}` },
    fetch: async resource => {
      assert.equal(resource, '/api/branding');
      return {
        ok: true,
        json: async () => ({ ok: true, data: {
          displayName: 'Northside Market',
          logoUrl: '/api/branding/logo?v=logo-version',
          logoUpdatedAt: 'logo-version',
        } }),
      };
    },
    dispatchEvent: event => events.push(event),
  };
  class CustomEvent {
    constructor(type, options) { this.type = type; this.detail = options.detail; }
  }

  vm.runInNewContext(source, { window, document, CustomEvent });
  await window.IGSBranding.ready;

  assert.equal(document.title, 'Northside Market — Login');
  assert.equal(names[0].textContent, 'Northside Market');
  assert.equal(logo.src, 'https://inventory.example.test/api/branding/logo?v=logo-version');
  assert.equal(logo.alt, 'Northside Market');
  assert.equal(favicon.href, 'https://inventory.example.test/api/branding/logo?v=logo-version');
  assert.equal(JSON.parse(storage.get('igs.branding')).displayName, 'Northside Market');
  assert.equal(events.at(-1).type, 'igs-branding-change');

  window.IGSBranding.set({ displayName: 'Fresh Market', logoUrl: null });
  assert.equal(document.title, 'Fresh Market — Login');
  assert.equal(logo.src, '/icons/icon-192.png');
  assert.equal(favicon.href, '/favicon.ico');
});
