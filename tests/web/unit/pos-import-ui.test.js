"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/pos-import.js"), "utf8");

test("PLU snapshot read failures do not silently become a new baseline", async () => {
  let rendered = false;
  const context = vm.createContext({
    window: { IGS_PAGES: {}, PosDB: { getPosImportContext: async () => { throw Error("Snapshot unavailable"); } } },
    escHtml: value => value,
    container: { set innerHTML(value) { rendered = true; } },
  });
  vm.runInContext(source, context);
  await assert.rejects(vm.runInContext("_posImportRender(container)", context), /Snapshot unavailable/);
  assert.equal(rendered, false);
});

test("PLU Import Another reloads the form after both baseline and period saves", async () => {
  for (const baseline of [true, false]) {
    let click;
    let reloads = 0;
    const elements = new Map();
    const container = { querySelector(id) {
      if (!elements.has(id)) elements.set(id, { style: {}, addEventListener(event, handler) {
        if (id === "#pos-import-another" && event === "click") click = handler;
      } });
      return elements.get(id);
    } };
    const context = vm.createContext({
      window: { IGS_PAGES: {}, PosDB: {
        importPosMovement: async () => ({snapshotId:'snapshot',isBaseline:baseline,rowCount:0,matched:0,totalSold:0,stubsCreated:0,scale:0}),
      } },
      escHtml: value => String(value ?? ""),
      container,
      baseline,
      reload: () => { reloads++; },
    });
    vm.runInContext(source, context);
    await vm.runInContext("_confirmPosImport([], 'report.txt', [], null, baseline, container, container, '2026-10-05')", context);
    assert.equal(typeof click, "function");
    vm.runInContext("_posImportRender = async () => reload()", context);
    await click();
    assert.equal(reloads, 1);
    assert.doesNotMatch(elements.get("#pos-preview-area").innerHTML, /click\(\)\s*&&/);
  }
});
