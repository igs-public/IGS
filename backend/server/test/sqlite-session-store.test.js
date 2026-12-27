'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSqlitePool } = require('../db/sqlite/pool');
const Store = require('../middleware/sqlite-session-store');
const call = (store, method, ...args) => new Promise((resolve, reject) => store[method](...args, (err, value) => err ? reject(err) : resolve(value)));

test('SQLite sessions survive reopening, expire, and are destroyed on logout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igs-session-'));
  let pool = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
  try {
    let store = new Store(pool);
    await call(store, 'set', 'valid', { userId: 'admin', cookie: { expires: new Date(Date.now() + 60000) } });
    pool.close();
    pool = createSqlitePool({ filename: path.join(dir, 'test.sqlite') });
    store = new Store(pool);
    assert.equal((await call(store, 'get', 'valid')).userId, 'admin');
    await call(store, 'touch', 'valid', { cookie: { expires: new Date(Date.now() - 1000) } });
    assert.equal(await call(store, 'get', 'valid'), null);
    await call(store, 'set', 'logout', { userId: 'admin' });
    await call(store, 'destroy', 'logout');
    assert.equal(await call(store, 'get', 'logout'), null);
  } finally { pool.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
