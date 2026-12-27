"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/settings-users.js"), "utf8");

function makeContainer() {
  function button() {
    return {
      listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; },
      click() { return this.listeners.click?.({ currentTarget: this, target: this }); },
      closest() { return this; },
    };
  }

  const state = {
    permissions: [],
    role: "worker",
    id: "",
    username: "qa-user",
    displayName: "QA User",
    active: true,
    password: "pass123",
  };
  const elements = {
    "#user-form-id": { get value() { return state.id; }, set value(value) { state.id = value; } },
    "#user-form-username": { get value() { return state.username; }, set value(value) { state.username = value; }, disabled: false },
    "#user-form-display": { get value() { return state.displayName; }, set value(value) { state.displayName = value; } },
    "#user-form-role": {
      get value() { return state.role; },
      set value(value) { state.role = value; },
      addEventListener() {},
    },
    "#user-form-active": { get checked() { return state.active; }, set checked(value) { state.active = value; } },
    "#user-form-password": { get value() { return state.password; }, set value(value) { state.password = value; } },
    "#user-form-password-wrap": { style: {} },
    "#user-form-panel": { style: {} },
    "#user-form-title": { textContent: "" },
    "#user-password-panel": { style: {} },
    "#btn-add-user": button(),
    "#user-form-save": button(),
    "#user-form-cancel": button(),
    "#user-password-save": button(),
    "#user-password-cancel": button(),
    "#users-table-wrap": button(),
    "#user-form-permissions": {
      set innerHTML(html) {
        state.permissions = [...html.matchAll(/value="([^"]+)" checked/g)].map(match => match[1]);
      },
      get innerHTML() { return ""; },
    },
  };

  return {
    state,
    querySelector(selector) {
      return elements[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === "#user-form-permissions input:checked") {
        return state.permissions.map(value => ({ value }));
      }
      return [];
    },
  };
}

test("settings user editor treats role as preset and saves exact permissions", async () => {
  const calls = [];
  const sandbox = {
    window: {
      IGSDiagnostics: {
        action: (_name, _target, fn) => fn(),
        capture: (_name, err) => { throw err; },
      },
    },
    FormData: class FormData {},
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url === "/api/users" && (!options.method || options.method === "GET")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "" },
          json: async () => ({
            ok: true,
            roles: {
              admin: ["*"],
              worker: ["page.inventory", "page.scan", "page.print", "inventory.read", "stock.receive", "stock.count", "print.manage", "phone.use"],
            },
            data: [],
          }),
        };
      }
      return {
        ok: true,
        status: 201,
        headers: { get: () => "" },
        json: async () => ({ ok: true, data: { id: 1 } }),
      };
    },
    console,
  };
  vm.runInNewContext(source, sandbox);

  const container = makeContainer();
  const api = sandbox.window.IGSSettingsUsers.createApi({
    container,
    showToast: () => {},
    esc: value => String(value),
  });

  await api.loadUsers();
  api.bindUsersCard();

  container.querySelector("#btn-add-user")?.click?.();
  assert.deepEqual(container.state.permissions, ["page.inventory", "page.scan", "page.print", "inventory.read", "stock.receive", "stock.count", "print.manage", "phone.use"]);

  container.state.permissions = ["inventory.read"];
  await container.querySelector("#user-form-save").click();

  const saveCall = calls.find(call => call.options.method === "POST");
  assert.ok(saveCall, "expected user save call");
  const body = JSON.parse(saveCall.options.body);
  assert.equal(body.role, "worker");
  assert.deepEqual(body.permissions, ["inventory.read"]);
});
