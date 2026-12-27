"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const uiSource = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/ui.js"), "utf8");
const quotedEscape = uiSource.slice(uiSource.indexOf('function escapeHtmlQuoted('), uiSource.indexOf('/** Shorthand alias'));
const source = quotedEscape + "\n" + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/core/api-json.js"), "utf8") + "\n" + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/settings-data.js"), "utf8");

function makeElement() {
  return {
    style: {},
    textContent: "",
    innerHTML: "",
    value: "",
    files: [],
    listeners: {},
    attributes: {},
    addEventListener(name, fn) { this.listeners[name] = fn; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    click() { return this.listeners.click?.({ currentTarget: this, target: this }); },
  };
}

function makeContainer() {
  const elements = {
    "#import-status": makeElement(),
    "#btn-export-data": makeElement(),
    "#btn-import-data": makeElement(),
    "#import-file-input": makeElement(),
    "#btn-export-system-logs": makeElement(),
    "#btn-refresh-system-logs": makeElement(),
    "#system-log-store": makeElement(),
    "#system-log-summary": makeElement(),
    "#system-log-list": makeElement(),
    "#system-logs-status": makeElement(),
    "#import-progress-wrap": makeElement(),
    "#import-progress-label": makeElement(),
    "#import-progress-pct": makeElement(),
    "#import-progress-bar": makeElement(),
    "#import-busy-overlay": makeElement(),
    "#import-busy-message": makeElement(),
  };
  return {
    elements,
    querySelector(selector) {
      return elements[selector] || null;
    },
  };
}

function makeSandbox(overrides = {}) {
  const diagnostics = [];
  const toasts = [];
  const sandbox = {
    window: {
      IGSDiagnostics: {
        capture: (name, err, detail) => diagnostics.push({ name, message: err?.message || String(err), detail }),
      },
      DB: overrides.DB || {},
      LogsDB: overrides.LogsDB || {},
      PosDB: overrides.PosDB || {},
      SETTING_KEYS: ["categories"],
      getSetting: overrides.getSetting || (async () => null),
      getSystemSummary: async () => ({}),
      getSystemLogEntries: async () => [],
    },
    document: {
      createElement: () => makeElement(),
      body: { appendChild() {}, removeChild() {} },
    },
    URL: {
      createObjectURL: () => "blob:test",
      revokeObjectURL: () => {},
    },
    Blob: class Blob {
      constructor(parts, options) {
        this.parts = parts;
        this.options = options;
      }
    },
    FormData: class FormData {},
    fetch: overrides.fetch || (async () => ({ ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ ok: true, data: {} }) })),
    setTimeout: (fn) => { fn(); return 1; },
    console,
  };
  vm.runInNewContext(source, sandbox);
  return { sandbox, diagnostics, toasts };
}

test("settings data import rejects malformed backup without server writes", async () => {
  let pushed = 0;
  const { sandbox, diagnostics, toasts } = makeSandbox({
    fetch: async () => { pushed++; throw new Error("should not push malformed backup"); },
  });
  const container = makeContainer();
  const api = sandbox.window.IGSSettingsData.createApi({
    container,
    showToast: (message, type) => toasts.push({ message, type }),
    confirmDialog: async () => true,
  });

  await api.handleImportFile({
    files: [{ text: async () => "not-json" }],
    value: "selected",
  });

  assert.equal(pushed, 0);
  assert.equal(container.elements["#import-status"].textContent, "Import failed.");
  assert.deepEqual(toasts.at(-1), { message: "Import failed.", type: "error" });
  assert.equal(diagnostics.at(-1).name, "settings-data:action");
});

test("settings data export fails closed when required stores are unavailable", async () => {
  const { sandbox, diagnostics, toasts } = makeSandbox({
    DB: {
      getAllItems: async () => [],
      getAllBatches: async () => [],
      getAllSuppliers: async () => [],
      getAllLocations: async () => [],
      getAllItemLocations: async () => [],
    },
  });
  const container = makeContainer();
  const api = sandbox.window.IGSSettingsData.createApi({
    container,
    showToast: (message, type) => toasts.push({ message, type }),
    confirmDialog: async () => true,
  });

  await api.exportData();

  assert.equal(container.elements["#import-status"].textContent, "Export failed. Backup was not created.");
  assert.deepEqual(toasts.at(-1), { message: "Export failed.", type: "error" });
  assert.equal(diagnostics.at(-1).name, "settings-data:export");
  assert.match(diagnostics.at(-1).message, /print queue is not available/);
});

test("settings data rejects invalid backup shapes before any writes", async () => {
  for (const data of [{}, [], { version: 99, inventory: [] }, { inventory: {} },
    { inventory: [{ name: 'Missing ID' }] }, { inventory: [], settings: [] }]) {
    let writes = 0;
    const { sandbox, toasts } = makeSandbox({
      fetch: async () => { writes++; throw new Error('Unexpected write'); },
      DB: { saveSetting: async () => { writes++; } },
    });
    const api = sandbox.window.IGSSettingsData.createApi({
      container: makeContainer(), showToast: (message, type) => toasts.push({ message, type }),
      confirmDialog: async () => true,
    });
    await api.handleImportFile({ files: [{ text: async () => JSON.stringify(data) }] });
    assert.equal(writes, 0);
    assert.equal(toasts.at(-1).type, 'error');
  }
});

test("settings data rejects broken backup parent links before any writes", async () => {
  let writes = 0;
  const { sandbox, toasts } = makeSandbox({
    fetch: async () => { writes++; throw new Error("should not push broken backup"); },
    DB: { saveSetting: async () => { writes++; } },
  });
  const api = sandbox.window.IGSSettingsData.createApi({
    container: makeContainer(),
    showToast: (message, type) => toasts.push({ message, type }),
    confirmDialog: async () => true,
  });

  await api.handleImportFile({ files: [{ text: async () => JSON.stringify({
    version: 3,
    inventory: [{ id: "existing-item", name: "Good item" }],
    batches: [{ id: "bad-batch", item_id: "missing-item", quantity: 1 }],
    stockLog: [{ id: "bad-stock", item_id: "missing-item", quantity: 1 }],
  }) }] });

  assert.equal(writes, 0);
  assert.equal(toasts.at(-1).type, "error");
  assert.match(toasts.at(-1).message, /missing items missing-item/);
  assert.match(toasts.at(-1).message, /No records were imported/);
});

test("settings data import keeps blocking overlay hidden while waiting for confirmation", async () => {
  const { sandbox } = makeSandbox();
  const container = makeContainer();
  let answerConfirm;
  const api = sandbox.window.IGSSettingsData.createApi({
    container,
    showToast: () => {},
    confirmDialog: async () => new Promise(resolve => { answerConfirm = resolve; }),
  });

  const pending = api.handleImportFile({ files: [{ text: async () => JSON.stringify({ version: 3, inventory: [] }) }] });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(typeof answerConfirm, "function");
  assert.equal(container.elements["#import-busy-overlay"].hidden, undefined);
  assert.notEqual(container.elements["#import-busy-overlay"].style.display, "flex");
  assert.equal(container.elements["#btn-import-data"].disabled, true);
  assert.equal(container.elements["#btn-export-data"].disabled, true);
  assert.equal(container.elements["#import-busy-message"].textContent, "Waiting for confirmation...");

  answerConfirm(false);
  await pending;

  assert.equal(container.elements["#import-busy-overlay"].hidden, true);
  assert.equal(container.elements["#btn-import-data"].disabled, false);
  assert.equal(container.elements["#btn-export-data"].disabled, false);
});

test("settings data import shows busy overlay while processing after confirmation", async () => {
  let releasePush;
  const { sandbox } = makeSandbox({
    fetch: async () => {
      await new Promise(resolve => { releasePush = resolve; });
      return { ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ ok: true, data: { applied: 1, skipped: 0, deferred: 0, errors: [] } }) };
    },
  });
  const container = makeContainer();
  const api = sandbox.window.IGSSettingsData.createApi({
    container,
    showToast: () => {},
    confirmDialog: async () => true,
  });

  const pending = api.handleImportFile({ files: [{ text: async () => JSON.stringify({ version: 3, inventory: [{ id: "qa-item" }] }) }] });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(typeof releasePush, "function");
  assert.equal(container.elements["#import-busy-overlay"].hidden, false);
  assert.equal(container.elements["#import-busy-overlay"].style.display, "flex");
  assert.equal(container.elements["#btn-import-data"].disabled, true);
  assert.equal(container.elements["#btn-export-data"].disabled, true);
  assert.equal(container.elements["#import-busy-message"].textContent, "Importing records into SQLite...");

  releasePush();
  await pending;

  assert.equal(container.elements["#import-busy-overlay"].hidden, true);
  assert.equal(container.elements["#btn-import-data"].disabled, false);
  assert.equal(container.elements["#btn-export-data"].disabled, false);
});

test("settings data restore reports partial server failure without success toast", async () => {
  const { sandbox, toasts } = makeSandbox({
    fetch: async () => ({ ok: true, status: 200, json: async () => ({
      ok: true, applied: 1, skipped: 0, deferred: 1, errors: [{ reason: 'missing parent' }],
    }) }),
  });
  const api = sandbox.window.IGSSettingsData.createApi({
    container: makeContainer(), showToast: (message, type) => toasts.push({ message, type }),
    confirmDialog: async () => true,
  });
  await api.handleImportFile({ files: [{ text: async () => JSON.stringify({ version: 3, inventory: [{ id: 'qa-item' }] }) }] });
  assert.equal(toasts.at(-1).type, 'error');
  assert.equal(toasts.some(toast => toast.type === 'success'), false);
  assert.match(toasts.at(-1).message, /1 applied, 1 failed, 1 deferred/);
});

test('recovery import confirms replacement, uses recovery endpoint, and signs out on success', async () => {
  const calls = [];
  const warnings = [];
  const redirects = [];
  const { sandbox, toasts } = makeSandbox({
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { records: 4, images: 1 } }) };
    },
  });
  sandbox.window.location = { assign: url => redirects.push(url) };
  const api = sandbox.window.IGSSettingsData.createApi({
    container: makeContainer(), confirmDialog: async warning => { warnings.push(warning); return true; },
    showToast: (message, type) => toasts.push({ message, type }),
  });
  await api.handleImportFile({ files: [{ text: async () => JSON.stringify({ format: 'igs-recovery', version: 1 }) }] });
  assert.match(warnings[0], /replaces inventory/);
  assert.match(warnings[0], /signed out/);
  assert.equal(calls[0].url, '/api/backup/restore');
  assert.deepEqual(redirects, ['/login.html']);
  assert.equal(toasts.at(-1).type, 'success');
});

test('cancelled or failed recovery import never signs out or reports success', async () => {
  for (const cancel of [true, false]) {
    let writes = 0;
    const redirects = [];
    const { sandbox, toasts } = makeSandbox({ fetch: async () => {
      writes++;
      return { ok: false, status: 400, json: async () => ({ ok: false, error: 'Checksum mismatch' }) };
    } });
    sandbox.window.location = { assign: url => redirects.push(url) };
    const api = sandbox.window.IGSSettingsData.createApi({ container: makeContainer(),
      confirmDialog: async () => !cancel, showToast: (message, type) => toasts.push({ message, type }) });
    await api.handleImportFile({ files: [{ text: async () => JSON.stringify({ format: 'igs-recovery', version: 1 }) }] });
    assert.equal(writes, cancel ? 0 : 1);
    assert.equal(redirects.length, 0);
    assert.equal(toasts.some(toast => toast.type === 'success'), false);
  }
});

test('recovery checksum failure explains that the database was left unchanged', async () => {
  const { sandbox, toasts } = makeSandbox({ fetch: async () => ({
    ok: false,
    status: 400,
    headers: { get: () => '' },
    json: async () => ({ ok: false, error: 'Recovery backup checksum mismatch' }),
  }) });
  const container = makeContainer();
  const api = sandbox.window.IGSSettingsData.createApi({
    container,
    confirmDialog: async () => true,
    showToast: (message, type) => toasts.push({ message, type }),
  });

  await api.handleImportFile({ files: [{ text: async () => JSON.stringify({ format: 'igs-recovery', version: 1 }) }] });

  const message = 'Recovery backup is invalid or corrupted. No data was changed.';
  assert.equal(container.elements['#import-status'].textContent, message);
  assert.deepEqual(toasts.at(-1), { message, type: 'error' });
});

test('Settings log selection ignores an older response after the selected type changes',async()=>{
 const {sandbox}=makeSandbox(),container=makeContainer();let release;
 sandbox.window.getSystemSummary=async()=>({errorLog:800,serverLogs:900});sandbox.window.getSystemLogEntries=async store=>store==='errorLog'?new Promise(r=>{release=()=>r([{msg:'Old error'}]);}):[{message:'Current server event'}];
 container.elements['#system-log-store'].value='errorLog';const api=sandbox.window.IGSSettingsData.createApi({container,showToast(){}}),old=api.renderSystemLogs();await new Promise(r=>setImmediate(r));container.elements['#system-log-store'].value='serverLogs';await api.renderSystemLogs();release();await old;assert.match(container.elements['#system-log-list'].innerHTML,/Current server event/);assert.ok(!container.elements['#system-log-list'].innerHTML.includes('Old error'));
});
test('Leaving Settings before a backup file finishes reading cannot open a confirmation or import data',async()=>{
 let writes=0,asks=0,active=true,release;const {sandbox}=makeSandbox({fetch:async()=>{writes++;throw Error('Unexpected write');}});const api=sandbox.window.IGSSettingsData.createApi({container:makeContainer(),showToast(){},isActive:()=>active,confirmDialog:async()=>{asks++;return true;}});const work=api.handleImportFile({files:[{text:()=>new Promise(r=>{release=r;})}]});await new Promise(r=>setImmediate(r));active=false;release(JSON.stringify({version:3,inventory:[{id:'item'}]}));await work;assert.equal(writes,0);assert.equal(asks,0);
});
