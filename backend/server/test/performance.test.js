"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const perf = require("../performance");

function withEnv(values, fn) {
  const previous = {};
  for (const key of Object.keys(values)) {
    previous[key] = process.env[key];
    if (values[key] == null) delete process.env[key];
    else process.env[key] = values[key];
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function captureLogs(fn) {
  const original = console.log;
  const logs = [];
  console.log = line => logs.push(String(line));
  try {
    fn();
  } finally {
    console.log = original;
  }
  return logs;
}

test("performance logging is opt-in below the slow threshold", () => withEnv({
  IGS_PERF_LOG: null,
  IGS_PERF_SLOW_MS: "100",
}, () => {
  const logs = captureLogs(() => {
    perf.logRequest({ requestId: "r1", method: "GET", path: "/api/items", status: 200, durationMs: 12, bytes: 0 });
  });

  assert.deepEqual(logs, []);
}));

test("performance logging records slow requests and enabled sqlite events", () => withEnv({
  IGS_PERF_LOG: "1",
  IGS_PERF_SLOW_MS: "100",
}, () => {
  const logs = captureLogs(() => {
    perf.logRequest({ requestId: "r1", method: "GET", path: "/api/items", status: 200, durationMs: 12, bytes: 42 });
    perf.logQuery({ operation: "SELECT", sql: "SELECT * FROM items", params: 0, rows: 3, durationMs: 4 });
  });

  assert.equal(logs.length, 2);
  assert.match(logs[0], /^\[perf\] /);
  assert.deepEqual(JSON.parse(logs[0].replace("[perf] ", "")), {
    type: "http",
    requestId: "r1",
    method: "GET",
    path: "/api/items",
    status: 200,
    durationMs: 12,
    bytes: 42,
  });
  assert.equal(JSON.parse(logs[1].replace("[perf] ", "")).type, "sqlite");
}));

test("performance helpers normalize sql summaries", () => {
  assert.equal(perf.operationFromSql("  select * from items"), "SELECT");
  assert.equal(perf.compactSql("SELECT  *\nFROM   items WHERE id = $1"), "SELECT * FROM items WHERE id = $1");
});
