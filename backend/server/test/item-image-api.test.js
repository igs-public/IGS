'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { securityServer } = require('./helpers/security-server');

test('image uploads reject corrupt input and preserve the prior image when saving fails', async t => {
  const app = await securityServer(t);
  const admin = await app.setup();
  assert.equal((await app.request('/api/items', { method: 'POST', identity: admin,
    body: { id: 'image-qa', name: 'Image QA', sku: 'IMAGE-QA' } })).status, 201);
  const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#abcdef' } }).png().toBuffer();
  async function upload(buffer, type = 'image/png') {
    const body = new FormData();
    body.append('image', new Blob([buffer], { type }), 'fixture.png');
    return fetch(app.base + '/api/items/image-qa/image', { method: 'POST',
      headers: { cookie: admin.cookie, 'x-csrf-token': admin.csrf }, body });
  }
  const first = await upload(bytes);
  assert.equal(first.status, 200);
  const item = (await first.json()).data;
  const imageDir = path.join(app.dir, 'item-images');
  const saved = fs.readFileSync(path.join(imageDir, item.image_path));
  assert.equal(saved.length, item.image_size);
  const corruptPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lVQAAAAASUVORK5CYII=', 'base64');
  for (const bad of [Buffer.from('not-an-image'), corruptPng]) {
    assert.equal((await upload(bad)).status, 400);
  }
  assert.equal((await upload(bytes, 'text/plain')).status, 400);
  assert.deepEqual(fs.readdirSync(imageDir), [item.image_path]);
  assert.equal(app.db.query("SELECT COUNT(*) AS n FROM app_logs WHERE level='error'").rows[0].n, 0);
  app.db.exec("CREATE TRIGGER fail_image_update BEFORE UPDATE OF image_path ON items BEGIN SELECT RAISE(ABORT, 'injected image update failure'); END;");
  assert.equal((await upload(bytes)).status, 500);
  assert.equal(app.db.query("SELECT image_path FROM items WHERE id='image-qa'").rows[0].image_path, item.image_path);
  assert.deepEqual(fs.readFileSync(path.join(imageDir, item.image_path)), saved);
  assert.deepEqual(fs.readdirSync(imageDir), [item.image_path]);
});
