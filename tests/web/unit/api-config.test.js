"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/core/api-config.js"), "utf8");

function loadApiConfig(apiOrigin = "") {
  const calls = [];
  const sessionStorage = new Map();
  const window = {
    location: { search: "" },
    fetch: (resource, options) => { calls.push({ resource, options }); return Promise.resolve(); },
    sessionStorage: { getItem: key => sessionStorage.get(key) || null, setItem: (key, value) => sessionStorage.set(key, value), removeItem: key => sessionStorage.delete(key) },
  };
  vm.runInNewContext(source, {
    window,
    URLSearchParams,
    document: { querySelector: () => apiOrigin ? { content: apiOrigin } : null },
  });
  return { window, calls, sessionStorage };
}

test("API configuration keeps same-origin API paths by default", async () => {
  const { window, calls } = loadApiConfig();
  assert.equal(window.IGSApi.apiOrigin, "");
  await window.fetch("/api/health", { cache: "no-store" });
  assert.equal(calls[0].resource, "/api/health");
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(calls[0].options.credentials, "include");
});

test("API configuration routes API paths to an explicit server origin", async () => {
  const { window, calls } = loadApiConfig("https://api.example.test/");
  assert.equal(window.IGSApi.apiOrigin, "https://api.example.test");
  await window.fetch("/api/items", { credentials: "same-origin" });
  assert.equal(calls[0].resource, "https://api.example.test/api/items");
  assert.equal(calls[0].options.credentials, "include");
});

test("API configuration removes a prior session CSRF token on logout", () => {
  const { window, sessionStorage } = loadApiConfig();
  sessionStorage.set('igs.csrf-token', 'old-session-token');
  window.IGSApi.clearCsrfToken();
  assert.equal(sessionStorage.get('igs.csrf-token'), undefined);
});
