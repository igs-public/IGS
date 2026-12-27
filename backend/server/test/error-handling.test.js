"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

test("unexpected API failure returns request id and writes one app log", async () => {
  const logs = [];
  const access = [];
  const db = {
    async query(sql, params = []) {
      if (/INSERT INTO app_logs/i.test(sql)) {
        logs.push({ sql, params });
        return { rows: [], rowCount: 1, lastID: 345 };
      }
      throw new Error("forced health failure");
    },
  };
  const { createApp } = require("../index");
  const app = createApp({
    db,
    accessLogStream: { write: line => access.push(line) },
    sessionMiddleware: (_req, _res, next) => next(),
    appVersion: "test",
  });
  const server = await listen(app);

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/health?token=do-not-log&other=hidden-query`, {
      headers: { referer: base + "/?q=hidden-referrer", "user-agent": "hidden-agent" },
    });
    const body = await res.json();
    const requestId = res.headers.get("x-request-id");

    assert.equal(res.status, 500);
    assert.equal(access.length, 1);
    assert.match(access[0], /^GET \/api\/health 500 /);
    assert.doesNotMatch(access[0], /\?|do-not-log|hidden-/);
    assert.equal(body.ok, false);
    assert.equal(body.error, "An unexpected server error occurred");
    assert.equal(body.requestId, requestId);
    assert.equal(body.errorCode, "000345");
    assert.match(requestId, /^[0-9a-f-]{36}$/i);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].params[0], "server");
    assert.equal(logs[0].params[1], "error");
    assert.equal(logs[0].params[2], "forced health failure");
    const detail = JSON.parse(logs[0].params[3]);
    assert.equal(detail.requestId, requestId);
    assert.equal(detail.method, "GET");
    assert.equal(detail.path, "/api/health");
    assert.equal(logs[0].params[6], null);
    assert.equal(logs[0].params[8], "GET /api/health");
    assert.equal(String(logs[0].params[3]).includes("do-not-log"), false);
  } finally {
    await close(server);
  }
});

test("validation errors keep their status and request id without app log", async () => {
  const logs = [];
  const db = {
    async query(sql, params = []) {
      if (/INSERT INTO app_logs/i.test(sql)) logs.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
  };
  const { createApp } = require("../index");
  const app = createApp({
    db,
    sessionMiddleware: (_req, _res, next) => next(),
    appVersion: "test",
  });
  const server = await listen(app);

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "" }),
    });
    const body = await res.json();
    const requestId = res.headers.get("x-request-id");

    assert.equal(res.status, 400);
    assert.equal(body.ok, false);
    assert.equal(body.error, "Username and password required");
    assert.equal(body.requestId, requestId);
    assert.match(requestId, /^[0-9a-f-]{36}$/i);
    assert.equal(logs.length, 0);
  } finally {
    await close(server);
  }
});

test("log database failure still yields original error response", async () => {
  const db = {
    async query() {
      throw new Error("db unavailable");
    },
  };
  const { createApp } = require("../index");
  const app = createApp({
    db,
    sessionMiddleware: (_req, _res, next) => next(),
    appVersion: "test",
  });
  const server = await listen(app);

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/health`);
    const body = await res.json();

    assert.equal(res.status, 500);
    assert.equal(body.ok, false);
    assert.equal(body.error, "An unexpected server error occurred");
    assert.match(body.requestId, /^[0-9a-f-]{36}$/i);
  } finally {
    await close(server);
  }
});

test("enabled performance logging records API request timing", async () => {
  const oldPerf = process.env.IGS_PERF_LOG;
  const logs = [];
  const originalLog = console.log;
  process.env.IGS_PERF_LOG = "1";
  console.log = line => logs.push(String(line));

  const db = {
    async query(sql) {
      if (/SELECT NOW\(\)/i.test(sql)) return { rows: [{ time: "2026-10-13T12:00:00.000Z" }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  };
  const { createApp } = require("../index");
  const app = createApp({
    db,
    sessionMiddleware: (_req, _res, next) => next(),
    appVersion: "test",
  });
  const server = await listen(app);

  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const perfLog = logs.find(line => line.startsWith("[perf] "));
    assert.ok(perfLog);
    const event = JSON.parse(perfLog.replace("[perf] ", ""));
    assert.equal(event.type, "http");
    assert.equal(event.method, "GET");
    assert.equal(event.path, "/api/health");
    assert.equal(event.status, 200);
    assert.equal(typeof event.durationMs, "number");
  } finally {
    await close(server);
    console.log = originalLog;
    if (oldPerf == null) delete process.env.IGS_PERF_LOG;
    else process.env.IGS_PERF_LOG = oldPerf;
  }
});
