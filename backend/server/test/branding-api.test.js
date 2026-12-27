'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { securityServer } = require('./helpers/security-server');

test('installation branding is public to render sign-in and protected for changes', async t => {
  const app = await securityServer(t);

  const initial = await app.request('/api/branding');
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body.data, { displayName: 'IGS Inventory', logoUrl: null, logoUpdatedAt: null });
  assert.equal((await app.request('/api/branding/logo')).status, 404);

  const anonymous = await app.anonymous();
  assert.equal((await app.request('/api/branding', {
    method: 'PUT', identity: anonymous, body: { displayName: 'Blocked Brand' },
  })).status, 401);

  const admin = await app.setup();
  const workerCreated = await app.request('/api/users', {
    method: 'POST', identity: admin,
    body: { username: 'brand-worker', password: 'security-worker-password', role: 'worker', permissions: ['inventory.read'] },
  });
  assert.equal(workerCreated.status, 201);
  const worker = await app.login('brand-worker', 'security-worker-password');
  assert.equal((await app.request('/api/branding', {
    method: 'PUT', identity: worker, body: { displayName: 'Blocked Brand' },
  })).status, 403);

  const saved = await app.request('/api/branding', {
    method: 'PUT', identity: admin, body: { displayName: ' Northside   Market ' },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.displayName, 'Northside Market');
  assert.equal((await app.request('/api/branding', {
    method: 'PUT', identity: admin, body: { displayName: 'Bad\nName' },
  })).status, 400);
  assert.equal((await app.request('/api/settings/branding', {
    method: 'PUT', identity: admin, body: { value: { displayName: 'Bypass' } },
  })).status, 400);

  const spoofedImage = new FormData();
  spoofedImage.append('logo', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'spoofed.png');
  const spoofedResponse = await fetch(app.base + '/api/branding/logo', {
    method: 'POST',
    headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    body: spoofedImage,
  });
  assert.equal(spoofedResponse.status, 400);

  const validLogo = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 28, g: 89, b: 180, alpha: 1 } },
  }).png().toBuffer();
  const form = new FormData();
  form.append('logo', new Blob([validLogo], { type: 'image/png' }), 'brand.png');
  const uploadedResponse = await fetch(app.base + '/api/branding/logo', {
    method: 'POST',
    headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf },
    body: form,
  });
  const uploaded = await uploadedResponse.json();
  assert.equal(uploadedResponse.status, 200, JSON.stringify(uploaded));
  assert.equal(uploaded.data.displayName, 'Northside Market');
  assert.match(uploaded.data.logoUrl, /^\/api\/branding\/logo\?v=/);

  const imageResponse = await fetch(app.base + uploaded.data.logoUrl);
  assert.equal(imageResponse.status, 200);
  assert.equal(imageResponse.headers.get('content-type'), 'image/png');
  assert.match(imageResponse.headers.get('cache-control') || '', /max-age=31536000/);
  assert.ok((await imageResponse.arrayBuffer()).byteLength > 20);

  const removed = await app.request('/api/branding/logo', { method: 'DELETE', identity: admin });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.logoUrl, null);
  assert.equal((await app.request('/api/branding/logo')).status, 404);
});
