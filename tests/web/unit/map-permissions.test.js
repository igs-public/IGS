"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/map-view.js"), "utf8") + '\n' + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/map.js"), "utf8");

test("map editing and sample controls require settings.manage", () => {
  for (const allowed of [false, true]) {
    const context = vm.createContext({ escHtml: value => value, window: { IGSAuth: { hasPermission: permission => allowed && permission === "settings.manage" } } });
    vm.runInContext(source, context);
    vm.runInContext("_mapBindShellEvents = () => {}", context);
    const container = {};
    context._mapRenderShell(container);
    for (const id of ["map-edit-toggle", "map-add-btn", "map-seed-btn"]) {
      assert.equal(container.innerHTML.includes(`id="${id}"`), allowed);
    }
  }
});

test("map mutation entry points fail closed without permission or auth state", async () => {
  const context = vm.createContext({ escHtml: value => value, window: {}, document: { getElementById() { throw Error("Should not touch editing UI"); } } });
  vm.runInContext(source, context);
  assert.equal(context._mapCanManage(), false);
  context._mapOpenAddModal();
  context._mapOpenEditModal({});
  context._mapStartDrag("move", {}, {});
  await context._mapConfirmDelete({});
  await context._mapEndDrag();
});
