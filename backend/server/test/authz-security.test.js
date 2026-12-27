"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function clearServerModules() {
  for (const relative of [
    "../db/sqlite/pool",
    "../db/pool",
    "../db/initialize",
    "../auth/runtime",
    "../middleware/session",
    "../routes/auth",
    "../routes/settings",
    "../routes/items",
    "../routes/pos",
    "../routes/sync",
    "../routes/system",
    "../routes/users",
    "../index",
  ]) {
    try { delete require.cache[require.resolve(relative)]; } catch {}
  }
}

function closeSqlitePool() {
  try {
    const poolPath = require.resolve("../db/pool");
    const pool = require.cache[poolPath]?.exports;
    if (pool && typeof pool.close === "function") pool.close();
  } catch {}
}

function getCookie(setCookie) {
  return String(setCookie || "").split(";")[0];
}

async function request(base, requestPath, options = {}) {
  const res = await fetch(base + requestPath, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    redirect: options.redirect || "manual",
  });
  const text = await res.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch {}
  return { res, body };
}

async function login(base, username, password) {
  const { res, body } = await request(base, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, JSON.stringify(body));
  return getCookie(res.headers.get("set-cookie"));
}

async function setupAdmin(base, username = "admin", password = "admin-pass") {
  const { res, body } = await request(base, "/api/auth/setup", {
    method: "POST",
    body: JSON.stringify({ username, password, displayName: "Admin" }),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return getCookie(res.headers.get("set-cookie"));
}

async function createUser(base, adminCookie, user) {
  const { res, body } = await request(base, "/api/users", {
    method: "POST",
    headers: { cookie: adminCookie },
    body: JSON.stringify(user),
  });
  assert.equal(res.status, 201, JSON.stringify(body));
  return body.data;
}

async function expectStatus(base, requestPath, status, options = {}) {
  const { res, body } = await request(base, requestPath, options);
  assert.equal(res.status, status, `${options.method || "GET"} ${requestPath}: ${JSON.stringify(body)}`);
  return body;
}

test("API auth and role guards block unsigned and lower-permission users", async () => {
  const oldSqlitePath = process.env.SQLITE_DB_PATH;
  const oldSecret = process.env.SESSION_SECRET;
  const oldDisableAuth = process.env.DISABLE_AUTH;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-authz-"));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, "igs.sqlite");
    process.env.SESSION_SECRET = "test-secret";
    process.env.DISABLE_AUTH = "false";
    clearServerModules();

    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${server.address().port}`;

    await expectStatus(base, "/api/health", 200);
    await expectStatus(base, "/api/client-log", 401, {
      method: "POST",
      body: JSON.stringify({ scope: "security-test", level: "error", message: "unsigned" }),
    });
    await expectStatus(base, "/api/items", 401);
    await expectStatus(base, "/api/system/logs", 401);
    const appPage = await fetch(base + "/app.html", { redirect: "manual" });
    assert.equal(appPage.status, 404);

    const adminCookie = await setupAdmin(base);
    const status = await expectStatus(base, "/api/system/status", 200, { headers: { cookie: adminCookie } });
    assert.equal(status.data.database.ready, true);
    assert.equal(status.data.deployment.tenancy, "single-company");
    const traceLog = await expectStatus(base, "/api/client-log", 200, {
      method: "POST",
      headers: { cookie: adminCookie },
      body: JSON.stringify({
        scope: "error",
        level: "error",
        message: "Traceable UI failure",
        detail: {
          source: "inventory:save",
          extra: { page: "#inventory", action: "save-item", requestId: "client-trace-request" },
        },
      }),
    });
    assert.match(traceLog.data.errorCode, /^\d{6,}$/);
    const traceRows = await expectStatus(base, "/api/system/logs?level=error", 200, { headers: { cookie: adminCookie } });
    const traceRow = traceRows.data.find(row => row.message === "Traceable UI failure");
    assert.ok(traceRow);
    assert.equal(traceRow.errorCode, traceLog.data.errorCode);
    assert.equal(traceRow.user_username, "admin");
    assert.equal(traceRow.page, "#inventory");
    assert.equal(traceRow.action, "save-item");
    assert.equal(traceRow.request_id, "client-trace-request");
    await createUser(base, adminCookie, {
      username: "qa-worker",
      password: "worker-pass",
      displayName: "QA Worker",
      role: "worker",
      permissions: [],
    });
    const workerCookie = await login(base, "qa-worker", "worker-pass");

    const currentUsers = await expectStatus(base, "/api/users", 200, { headers: { cookie: adminCookie } });
    const adminUser = currentUsers.data.find(user => user.username === "admin");
    assert.ok(adminUser);
    await expectStatus(base, `/api/users/${adminUser.id}`, 400, {
      method: "PUT",
      headers: { cookie: adminCookie },
      body: JSON.stringify({ displayName: "Admin", role: "admin", permissions: ["users.manage"], active: true }),
    });
    const secondAdmin = await createUser(base, adminCookie, {
      username: "qa-second-admin",
      password: "admin-pass",
      displayName: "QA Second Admin",
      role: "admin",
      permissions: ["*"],
    });
    const secondAdminCookie = await login(base, "qa-second-admin", "admin-pass");
    await expectStatus(base, `/api/users/${adminUser.id}`, 200, {
      method: "PUT",
      headers: { cookie: adminCookie },
      body: JSON.stringify({ displayName: "Admin", role: "admin", permissions: ["users.manage"], active: true }),
    });
    await expectStatus(base, "/api/users", 401, { headers: { cookie: adminCookie } });
    await expectStatus(base, `/api/users/${adminUser.id}`, 200, {
      method: "PUT",
      headers: { cookie: secondAdminCookie },
      body: JSON.stringify({ displayName: "Admin", role: "admin", permissions: ["*"], active: true }),
    });
    const refreshedAdminCookie = await login(base, "admin", "admin-pass");
    await expectStatus(base, `/api/users/${secondAdmin.id}`, 200, {
      method: "DELETE",
      headers: { cookie: refreshedAdminCookie },
    });

    await expectStatus(base, "/api/items", 201, {
      method: "POST",
      headers: { cookie: refreshedAdminCookie },
      body: JSON.stringify({ id: "authz-stock-item", name: "Authz Stock Item", sku: "AUTHZ-STOCK" }),
    });

    await expectStatus(base, "/api/users", 403, { headers: { cookie: workerCookie } });
    await expectStatus(base, "/api/settings/uiTheme", 403, {
      method: "PUT",
      headers: { cookie: workerCookie },
      body: JSON.stringify({ value: { mode: "dark" } }),
    });
    await expectStatus(base, "/api/system/logs", 403, { headers: { cookie: workerCookie } });
    await expectStatus(base, "/api/items", 403, {
      method: "POST",
      headers: { cookie: workerCookie },
      body: JSON.stringify({ id: "worker-item", name: "Worker Item", sku: "WORKER-ITEM" }),
    });
    await expectStatus(base, "/api/pos/reconciliations", 403, {
      method: "POST",
      headers: { cookie: workerCookie },
      body: JSON.stringify({ id: "worker-rec", rows: [] }),
    });
    await expectStatus(base, "/api/stock", 403, {
      method: "POST",
      headers: { cookie: workerCookie },
      body: JSON.stringify({ id: "worker-stock-denied", item_id: "authz-stock-item", type: "count", quantity: 1 }),
    });

    const deniedReads = [
      "/api/settings",
      "/api/items",
      "/api/items/authz-stock-item",
      "/api/items/authz-stock-item/image",
      "/api/inventory-lots",
      "/api/suppliers",
      "/api/locations",
      "/api/item-locations",
      "/api/stock",
      "/api/consumption",
      "/api/discards",
      "/api/invoices",
      "/api/orders",
      "/api/print",
      "/api/print/pending",
      "/api/print/status/worker-print-denied",
      "/api/pos/snapshots",
      "/api/pos/sales",
      "/api/pos/reconciliation/report",
      "/api/pos/reconciliations",
    ];
    for (const requestPath of deniedReads) {
      await expectStatus(base, requestPath, 403, { headers: { cookie: workerCookie } });
    }

    const deniedWrites = [
      ["/api/items/authz-stock-item", "PUT", { name: "Denied Edit" }],
      ["/api/items/authz-stock-item", "DELETE"],
      ["/api/items/authz-stock-item/image", "POST", {}],
      ["/api/inventory-lots", "POST", { id: "worker-batch-denied", item_id: "authz-stock-item", quantity: 1 }],
      ["/api/inventory-lots/worker-batch-denied", "PUT", { quantity: 2 }],
      ["/api/inventory-lots/worker-batch-denied", "DELETE"],
      ["/api/suppliers", "POST", { id: "worker-supplier-denied", name: "Denied Supplier" }],
      ["/api/locations", "POST", { id: "worker-location-denied", name: "Denied Location" }],
      ["/api/item-locations", "POST", { id: "worker-link-denied", item_id: "authz-stock-item", location_id: "loc-denied" }],
      ["/api/consumption", "POST", { id: "worker-consumption-denied", item_id: "authz-stock-item", quantity: 1 }],
      ["/api/discards", "POST", { id: "worker-discard-denied", item_id: "authz-stock-item", quantity: 1 }],
      ["/api/invoices", "POST", { id: "worker-invoice-denied", invoice_no: "DENIED" }],
      ["/api/invoices/worker-invoice-denied/lines", "POST", { lines: [] }],
      ["/api/print", "POST", { id: "worker-print-denied", item_id: "authz-stock-item", label_data: {} }],
      ["/api/print/worker-print-denied", "PUT", { status: "printed" }],
      ["/api/print/worker-print-denied", "DELETE"],
      ["/api/pos/snapshots", "POST", { id: "worker-snapshot-denied", filename: "denied.txt", rows: [] }],
      ["/api/pos/sales/batch", "POST", { snapshotId: "worker-snapshot-denied", entries: [] }],
      ["/api/pos/sales/sale-denied", "PATCH", { needsReview: false }],
      ["/api/pos/sales/by-snapshot/worker-snapshot-denied", "DELETE"],
      ["/api/pos/reconciliations/worker-rec", "DELETE"],
      ["/api/inventory-operations", "POST", { operationId: "worker-operation-denied", action: "receive", batch: { itemId: "authz-stock-item", quantity: 1 } }],
    ];
    for (const [requestPath, method, payload] of deniedWrites) {
      await expectStatus(base, requestPath, 403, {
        method,
        headers: { cookie: workerCookie },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    }

    await createUser(base, refreshedAdminCookie, {
      username: "qa-default-worker",
      password: "worker-pass",
      displayName: "QA Default Worker",
      role: "worker",
    });
    const defaultWorkerCookie = await login(base, "qa-default-worker", "worker-pass");
    await expectStatus(base, "/api/settings", 200, { headers: { cookie: defaultWorkerCookie } });
    await expectStatus(base, "/api/items", 200, { headers: { cookie: defaultWorkerCookie } });
    await expectStatus(base, "/api/inventory-lots", 200, { headers: { cookie: defaultWorkerCookie } });
    await expectStatus(base, "/api/stock", 200, { headers: { cookie: defaultWorkerCookie } });
    await expectStatus(base, "/api/invoices", 403, { headers: { cookie: defaultWorkerCookie } });
    await expectStatus(base, "/api/stock", 201, {
      method: "POST",
      headers: { cookie: defaultWorkerCookie },
      body: JSON.stringify({ id: "default-worker-stock", item_id: "authz-stock-item", type: "count", quantity: 1 }),
    });

    await createUser(base, refreshedAdminCookie, {
      username: "qa-viewer",
      password: "viewer-pass",
      displayName: "QA Viewer",
      role: "viewer",
    });
    const viewerCookie = await login(base, "qa-viewer", "viewer-pass");
    await expectStatus(base, "/api/items", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/invoices", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/orders", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/pos/snapshots", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/pos/sales", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/pos/reconciliation/report", 200, { headers: { cookie: viewerCookie } });
    await expectStatus(base, "/api/settings/uiTheme", 403, {
      method: "PUT",
      headers: { cookie: viewerCookie },
      body: JSON.stringify({ value: { mode: "dark" } }),
    });

    await createUser(base, refreshedAdminCookie, {
      username: "qa-custom-worker",
      password: "worker-pass",
      displayName: "QA Custom Worker",
      role: "worker",
      permissions: ["items.create"],
    });
    const customWorkerCookie = await login(base, "qa-custom-worker", "worker-pass");
    await expectStatus(base, "/api/items", 201, {
      method: "POST",
      headers: { cookie: customWorkerCookie },
      body: JSON.stringify({ id: "custom-worker-item", name: "Custom Worker Item", sku: "CUSTOM-WORKER" }),
    });
    await expectStatus(base, "/api/stock", 403, {
      method: "POST",
      headers: { cookie: customWorkerCookie },
      body: JSON.stringify({ id: "custom-worker-stock-denied", item_id: "authz-stock-item", type: "count", quantity: 1 }),
    });

    const syncBody = await expectStatus(base, "/api/sync/push", 200, {
      method: "POST",
      headers: { cookie: workerCookie },
      body: JSON.stringify({
        clientId: "worker-sync",
        ops: [
          {
            operation: "upsert",
            table: "settings",
            recordId: "workerSyncSetting",
            updatedAt: "2026-10-04T12:00:00.000Z",
            payload: { key: "workerSyncSetting", value: { unsafe: true } },
          },
          {
            operation: "upsert",
            table: "items",
            recordId: "worker-sync-item",
            updatedAt: "2026-10-04T12:00:01.000Z",
            payload: { id: "worker-sync-item", name: "Worker Sync Item", sku: "W-SYNC" },
          },
          {
            operation: "upsert",
            table: "pos_imports",
            recordId: "worker-sync-pos",
            updatedAt: "2026-10-04T12:00:02.000Z",
            payload: { id: "worker-sync-pos", filename: "worker.csv", rows: [] },
          },
        ],
      }),
    });
    assert.equal(syncBody.applied, 0);
    assert.equal(syncBody.errors.length, 3);
    assert.match(syncBody.errors[0].reason, /Missing permission/);

    const restrictedPull = await expectStatus(base, "/api/sync/pull?since=1970-01-01T00:00:00.000Z", 200, {
      headers: { cookie: workerCookie },
    });
    assert.deepEqual(Object.keys(restrictedPull.data), []);

    const adminSettings = await expectStatus(base, "/api/settings", 200, { headers: { cookie: refreshedAdminCookie } });
    assert.equal(Object.prototype.hasOwnProperty.call(adminSettings.data, "workerSyncSetting"), false);

    const adminItems = await expectStatus(base, "/api/items", 200, { headers: { cookie: refreshedAdminCookie } });
    assert.equal(adminItems.data.some(item => item.id === "worker-sync-item" || item.id === "worker-item"), false);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    closeSqlitePool();
    if (oldSqlitePath == null) delete process.env.SQLITE_DB_PATH;
    else process.env.SQLITE_DB_PATH = oldSqlitePath;
    if (oldSecret == null) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = oldSecret;
    if (oldDisableAuth == null) delete process.env.DISABLE_AUTH;
    else process.env.DISABLE_AUTH = oldDisableAuth;
    clearServerModules();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("production mode ignores DISABLE_AUTH bypass", async () => {
  const oldSqlitePath = process.env.SQLITE_DB_PATH;
  const oldSecret = process.env.SESSION_SECRET;
  const oldDisableAuth = process.env.DISABLE_AUTH;
  const oldNodeEnv = process.env.NODE_ENV;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igs-auth-prod-"));
  let server;

  try {
    process.env.SQLITE_DB_PATH = path.join(dir, "igs.sqlite");
    process.env.SESSION_SECRET = "test-secret";
    process.env.DISABLE_AUTH = "true";
    process.env.NODE_ENV = "production";
    clearServerModules();

    const { startServer } = require("../index");
    server = await startServer({ port: 0, host: "127.0.0.1" });
    const base = `http://127.0.0.1:${server.address().port}`;

    await expectStatus(base, "/api/health", 200);
    await expectStatus(base, "/api/items", 401);
    const me = await expectStatus(base, "/api/auth/me", 200);
    assert.equal(me.authenticated, false);
    const appPage = await fetch(base + "/app.html", { redirect: "manual" });
    assert.equal(appPage.status, 404);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    closeSqlitePool();
    if (oldSqlitePath == null) delete process.env.SQLITE_DB_PATH;
    else process.env.SQLITE_DB_PATH = oldSqlitePath;
    if (oldSecret == null) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = oldSecret;
    if (oldDisableAuth == null) delete process.env.DISABLE_AUTH;
    else process.env.DISABLE_AUTH = oldDisableAuth;
    if (oldNodeEnv == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
    clearServerModules();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
