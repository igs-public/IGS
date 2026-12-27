"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function closeSqlitePool() {
  try {
    const poolPath = require.resolve("../db/pool");
    const pool = require.cache[poolPath]?.exports;
    if (pool && typeof pool.close === "function") pool.close();
  } catch {}
}

test("server starts in sqlite mode and responds to /api/health", async () => {
  const oldSqlitePath = process.env.SQLITE_DB_PATH;
  const oldSecret = process.env.SESSION_SECRET;
  const oldDisableAuth = process.env.DISABLE_AUTH;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-server-smoke-"));
  const dbPath = path.join(dir, "igs.sqlite");
  let server;

  try {
    process.env.SQLITE_DB_PATH = dbPath;
    process.env.SESSION_SECRET = "test-secret";
    process.env.DISABLE_AUTH = "true";

    const sqlitePoolPath = require.resolve("../db/sqlite/pool");
    const poolPath = require.resolve("../db/pool");
    const migratePath = require.resolve("../db/initialize");
    const indexPath = require.resolve("../index");
    delete require.cache[sqlitePoolPath];
    delete require.cache[poolPath];
    delete require.cache[migratePath];
    delete require.cache[indexPath];

    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });

    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.match(body.db_time, /^\d{4}-\d{2}-\d{2}T/);

    const meta = await fetch(`http://127.0.0.1:${port}/api/meta`);
    assert.equal(meta.status, 200);
    assert.deepEqual((await meta.json()).data.capabilities.siteContext, true);

    const ready = await fetch(`http://127.0.0.1:${port}/api/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).ready, true);

    const page = await fetch(`http://127.0.0.1:${port}/app.html`);
    assert.equal(page.status, 404);
    assert.deepEqual(await page.json(), { ok: false, error: "Not found" });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    closeSqlitePool();
    process.env.SQLITE_DB_PATH = oldSqlitePath;
    process.env.SESSION_SECRET = oldSecret;
    process.env.DISABLE_AUTH = oldDisableAuth;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
