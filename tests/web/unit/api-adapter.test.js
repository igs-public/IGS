"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = file => fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/core/api-json.js"), "utf8") + "\n" + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js", file), "utf8");

test("batch notes survive read, edit, and clearing through the SQLite adapter", async () => {
  const writes = [];
  const sandbox = {
    window: { _syncBroadcast() {} }, FormData: class {}, console,
    fetch: async (url, options) => {
      const data = options.method === "PUT" ? JSON.parse(options.body) : [{ id: "batch-1", notes: "Stored note" }];
      if (options.method === "PUT") writes.push(data);
      return { ok: true, headers: { get: () => "" }, json: async () => ({ ok: true, data }) };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  const [batch] = await sandbox.window.DB.getAllBatches();
  assert.equal(batch.batchNote, "Stored note");
  const edited = await sandbox.window.DB.updateBatch({ ...batch, batchNote: "Edited note" });
  assert.equal(writes[0].notes, "Edited note");
  assert.equal(edited.batchNote, "Edited note");
  await sandbox.window.DB.updateBatch({ ...edited, batchNote: "" });
  assert.equal(writes[1].notes, "");
});

test("receiving retries preserve operation ID and counting includes original quantity and metadata", async () => {
  const requests = [];
  let loseResponse = true;
  let ids = 0;
  const sandbox = {
    window: { crypto: { randomUUID: () => `operation-${++ids}` }, _syncBroadcast() {} },
    FormData: class {}, console,
    fetch: async (url, options) => {
      assert.equal(url, "/api/inventory-operations");
      const request = JSON.parse(options.body);
      requests.push(request);
      if (loseResponse) { loseResponse = false; throw Error("Response lost"); }
      return { ok: true, headers: { get: () => "" }, json: async () => ({ ok: true, data: { batch: { id: "batch-1", notes: request.batch?.notes } } }) };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  const batch = { itemId: "item-1", quantity: 2, batchNote: "Receiving note", expiryDate: "2026-12-01" };
  await assert.rejects(sandbox.window.DB.receiveStock(batch), /Response lost/);
  await sandbox.window.DB.receiveStock(batch);
  assert.equal(requests[0].operationId, requests[1].operationId);
  assert.equal(requests[1].batch.notes, "Receiving note");
  assert.equal(requests[1].notes, "Receiving note");
  assert.equal(requests[1].batch.expiry_date, "2026-12-01");
  await sandbox.window.DB.countStock("batch-1", 3, 2, { notes: "Count note", expiry_date: null });
  assert.equal(requests[2].expectedQuantity, 2);
  assert.equal(requests[2].batchPatch.notes, "Count note");
});

test("stock transport retry reuses the exact committed request and applies it once", async () => {
  const requests = [], committed = new Map(), waits = [];
  const sandbox = {
    window: { crypto: { randomUUID: () => "receive-1" }, _syncBroadcast() {} },
    FormData: class {}, console,
    setTimeout: (fn, ms) => { waits.push(ms); fn(); },
    fetch: async (_url, options) => {
      requests.push(options.body);
      const body = JSON.parse(options.body);
      if (!committed.has(body.operationId)) {
        committed.set(body.operationId, body);
        throw new TypeError("network response lost after commit");
      }
      return { ok: true, headers: { get: () => "" }, json: async () => ({ ok: true, data: { batch: { id: "batch-1" } } }) };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  const saved = await sandbox.window.DB.receiveStock({ itemId: "item-1", quantity: 2 });
  assert.equal(saved.batch.id, "batch-1");
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(committed.size, 1);
  assert.deepEqual(waits, [150]);
});

test("stock write retries a broken response body but not malformed JSON", async () => {
  const requests = [];
  let malformed = false;
  const sandbox = {
    window: { crypto: { randomUUID: () => "body-1" }, _syncBroadcast() {} },
    FormData: class {}, console, setTimeout: fn => fn(),
    fetch: async (_url, options) => {
      requests.push(options.body);
      return { ok: true, status: 200, json: async () => {
        if (malformed) throw new SyntaxError("invalid json");
        if (requests.length === 1) throw new TypeError("response stream lost");
        return { data: { batch: { id: "batch-1" } } };
      } };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  await sandbox.window.DB.receiveStock({ itemId: "one", quantity: 1 });
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  malformed = true;
  await assert.rejects(sandbox.window.DB.receiveStock({ itemId: "two", quantity: 1 }), /Invalid server response/);
  assert.equal(requests.length, 3);
});

test("stock retry is bounded and leaves the operation ID available for manual recovery", async () => {
  const requests = [];
  let available = false;
  const sandbox = {
    window: { crypto: { randomUUID: () => "receive-2" }, _syncBroadcast() {} },
    FormData: class {}, console, setTimeout: fn => fn(),
    fetch: async (_url, options) => {
      requests.push(options.body);
      if (!available) throw new TypeError("network unavailable");
      return { ok: true, json: async () => ({ data: { batch: { id: "batch-1" } } }) };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  const batch = { itemId: "item-1", quantity: 2 };
  await assert.rejects(sandbox.window.DB.receiveStock(batch), /network unavailable/);
  assert.equal(requests.length, 2);
  available = true;
  await sandbox.window.DB.receiveStock(batch);
  assert.equal(requests.length, 3);
  assert.equal(requests[0], requests[1]);
  assert.equal(requests[0], requests[2]);
});

test("an overlapping identical stock call cannot change the retry operation identity", async () => {
  const requests = [];
  let loseFirst;
  const pending = new Promise((_resolve, reject) => { loseFirst = reject; });
  const sandbox = {
    window: { crypto: { randomUUID: () => "shared-1" }, _syncBroadcast() {} },
    FormData: class {}, console, setTimeout: fn => fn(),
    fetch: async (_url, options) => {
      requests.push(options.body);
      if (requests.length === 1) return pending;
      return { ok: true, json: async () => ({ data: { batch: { id: "batch-1" } } }) };
    },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  const first = sandbox.window.DB.receiveStock({ itemId: "item-1", quantity: 2 });
  await sandbox.window.DB.receiveStock({ itemId: "item-1", quantity: 2 });
  loseFirst(new TypeError("response lost"));
  await first;
  assert.equal(requests.length, 3);
  assert.ok(requests.every(body => body === requests[0]));
});

test("stock retry does not repeat HTTP failures or explicit cancellation", async () => {
  let calls = 0;
  const sandbox = {
    window: { crypto: { randomUUID: () => "receive-3" } }, FormData: class {}, console,
    setTimeout: () => { throw new Error("unexpected retry"); },
    fetch: async () => { calls++; return { ok: false, status: 403, json: async () => ({ error: "Denied" }) }; },
  };
  vm.runInNewContext(source("core/db.js"), sandbox);
  await assert.rejects(sandbox.window.DB.receiveStock({ itemId: "one", quantity: 1 }), /Denied/);
  assert.equal(calls, 1);
  sandbox.fetch = async () => { calls++; const error = new Error("cancelled"); error.name = "AbortError"; throw error; };
  await assert.rejects(sandbox.window.DB.receiveStock({ itemId: "two", quantity: 1 }), /cancelled/);
  assert.equal(calls, 2);
  sandbox.fetch = async () => { calls++; return { ok: true, status: 200, json: async () => { const error = new Error("cancelled during body read"); error.name = "AbortError"; throw error; } }; };
  await assert.rejects(sandbox.window.DB.receiveStock({ itemId: "three", quantity: 1 }), /cancelled during body read/);
  assert.equal(calls, 3);
  sandbox.fetch = async () => { calls++; return { ok: false, status: 403, json: async () => { throw new TypeError("body lost"); } }; };
  await assert.rejects(sandbox.window.DB.receiveStock({ itemId: "four", quantity: 1 }), /Invalid server response/);
  assert.equal(calls, 4);
});

test("db adapter preserves request metadata for malformed server responses", async () => {
  const sandbox = {
    window: { crypto: { randomUUID: () => "id-1" } },
    FormData: class FormData {},
    fetch: async () => ({
      ok: true,
      status: 502,
      headers: { get: name => (name.toLowerCase() === "x-request-id" ? "req-bad-json" : "") },
      json: async () => { throw new Error("not json"); },
    }),
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  await assert.rejects(
    () => sandbox.window.DB.getAllItems(),
    err => {
      assert.equal(err.message, "Invalid server response (502)");
      assert.equal(err.status, 502);
      assert.equal(err.method, "GET");
      assert.equal(err.path, "/api/items?view=list");
      assert.equal(err.requestId, "req-bad-json");
      return true;
    }
  );
});

test("db adapter uses item list payload by default and full payload on request", async () => {
  const urls = [];
  const sandbox = {
    window: { crypto: { randomUUID: () => "id-1" } },
    FormData: class FormData {},
    fetch: async (url) => {
      urls.push(url);
      return {
        ok: true,
        headers: { get: () => "" },
        json: async () => ({ ok: true, data: [{ id: "item-1", name: "Item", low_stock_threshold: 4 }] }),
      };
    },
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  const listItems = await sandbox.window.DB.getAllItems();
  const fullItems = await sandbox.window.DB.getAllItems({ full: true });

  assert.deepEqual(urls, ["/api/items?view=list", "/api/items"]);
  assert.equal(listItems[0].lowStockThreshold, 4);
  assert.equal(fullItems[0].name, "Item");
});

test("db adapter uses the narrow item lookup endpoint and maps its location", async () => {
  const urls = [];
  const sandbox = {
    window: { crypto: { randomUUID: () => "id-1" } },
    FormData: class FormData {},
    URLSearchParams,
    fetch: async (url) => {
      urls.push(url);
      return {
        ok: true,
        headers: { get: () => "" },
        json: async () => ({ ok: true, data: [{
          id: "item-1", name: "Item", location_id: "shelf-1",
          location_zone: "Dry", location_shelf: "Shelf A", location_level_index: 2,
        }] }),
      };
    },
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  const [item] = await sandbox.window.DB.lookupItems("001234", { exact: true });

  assert.equal(urls[0], "/api/items/lookup?q=001234&exact=1");
  assert.deepEqual(JSON.parse(JSON.stringify(item.location)), {
    zone: "Dry", shelf: "Shelf A", shelfId: "shelf-1", levelIndex: 2,
  });
  await sandbox.window.DB.lookupItems('IGS:ITEM-item-1');
  await sandbox.window.DB.lookupItems('IGS:ITEM-001');
  assert.equal(urls[1],'/api/items/lookup?q=item-1&exact=1');
  assert.equal(urls[2],'/api/items/lookup?q=1&exact=1');
});

test("db adapter creates bulk items with one request", async () => {
  const calls = [];
  const sandbox = {
    window: { crypto: { randomUUID: () => "generated-id" } },
    FormData: class FormData {},
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      return {
        ok: true,
        headers: { get: () => "" },
        json: async () => ({ ok: true, data: JSON.parse(options.body).items.map(item => item.id) }),
      };
    },
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  const ids = await sandbox.window.DB.addItemBulk([{ name: "Bulk Item", lowStockThreshold: 5 }]);

  assert.deepEqual(ids, ["generated-id"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/items/bulk?return=ids");
  assert.equal(JSON.parse(calls[0].options.body).items[0].low_stock_threshold, 5);
});

test("db adapter preserves request metadata for malformed settings responses", async () => {
  const sandbox = {
    window: { crypto: { randomUUID: () => "id-1" } },
    FormData: class FormData {},
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: name => (name.toLowerCase() === "x-request-id" ? "req-settings-json" : "") },
      json: async () => { throw new Error("bad settings json"); },
    }),
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  await assert.rejects(
    () => sandbox.window.DB.getSetting("uiTheme"),
    err => {
      assert.equal(err.message, "Invalid server response (200)");
      assert.equal(err.status, 200);
      assert.equal(err.method, "GET");
      assert.equal(err.path, "/api/settings");
      assert.equal(err.requestId, "req-settings-json");
      return true;
    }
  );
});

test("db adapter preserves request metadata and record errors for failed json responses", async () => {
  const sandbox = {
    window: { crypto: { randomUUID: () => "id-1" }, _syncBroadcast: () => {} },
    FormData: class FormData {},
    fetch: async () => ({
      ok: false,
      status: 403,
      headers: { get: name => (name.toLowerCase() === "x-request-id" ? "req-header" : "") },
      json: async () => ({
        ok: false,
        error: "Missing permission: items.create",
        requestId: "req-body",
        errors: [{ recordId: "item-1", reason: "denied" }],
      }),
    }),
    console,
  };

  vm.runInNewContext(source("core/db.js"), sandbox);
  await assert.rejects(
    () => sandbox.window.DB.addItem({ id: "item-1", name: "Denied", sku: "DENIED" }),
    err => {
      assert.equal(err.message, "Missing permission: items.create");
      assert.equal(err.status, 403);
      assert.equal(err.method, "POST");
      assert.equal(err.path, "/api/items");
      assert.equal(err.requestId, "req-body");
      assert.deepEqual(err.errors, [{ recordId: "item-1", reason: "denied" }]);
      return true;
    }
  );
});

test('Print enqueue/action response loss keeps the original ID and maps phone names/dates',async()=>{
 let lose=true,id=0;const writes=[];
 const sandbox={window:{crypto:{randomUUID:()=>`print-${++id}`},_syncBroadcast(){}},FormData:class{},console,URLSearchParams,
 fetch:async(url,options)=>{const payload=JSON.parse(options.body);writes.push({url,payload});if(lose){lose=false;throw new Error('Lost response');}return{ok:true,json:async()=>({ok:true,data:url.endsWith('/actions')?{count:1}:{id:payload.id,label_data:{name:'Phone milk'},enqueued_at:'2026-10-25T12:00:00Z'}})};}};
 vm.runInNewContext(source('core/db.js'),sandbox);
 const job={itemId:'milk',labelData:{name:'Phone milk'},copies:2};await assert.rejects(sandbox.window.DB.addPrintQueueItem({...job,queuedAt:'before'}),/Lost response/);await sandbox.window.DB.addPrintQueueItem({...job,queuedAt:'after'});assert.equal(writes[0].payload.id,writes[1].payload.id);
 const action={action:'clearPrinted',asOf:'2026-10-25T12:00:00Z'};lose=true;await assert.rejects(sandbox.window.DB.printQueueAction(action),/Lost response/);await sandbox.window.DB.printQueueAction(action);assert.equal(writes[2].payload.operationId,writes[3].payload.operationId);
 sandbox.fetch=async()=>({ok:true,json:async()=>({data:[{id:'one',label_data:{name:'Phone milk',barcode:'00123'},enqueued_at:'date'}]})});const [row]=await sandbox.window.DB.getPrintQueue();assert.equal(row.itemName,'Phone milk');assert.equal(row.queuedAt,'date');assert.equal(row.barcode,'00123');
});

test('Settings group retries keep original changes, expected revisions and operation identity',async()=>{
 const writes=[];let lose=true;const sandbox={window:{crypto:{randomUUID:()=>`settings-${writes.length}`},_syncBroadcast(){}},FormData:class{},console,
 fetch:async(url,options={})=>{const body=options.body&&JSON.parse(options.body);if(body){writes.push(body);if(lose){lose=false;throw Error('Response lost');}}return{ok:true,json:async()=>({data:body?{values:body.changes,versions:{idleTimeoutMinutes:'saved'}}:{values:{idleTimeoutMinutes:5},versions:{idleTimeoutMinutes:'old'}}})};}};
 vm.runInNewContext(source('core/db.js'),sandbox);const page=await sandbox.window.DB.getSettingsPage(),changes={idleTimeoutMinutes:8,expiryWarningDays:14},versions={idleTimeoutMinutes:page.versions.idleTimeoutMinutes,expiryWarningDays:null};await assert.rejects(sandbox.window.DB.saveSettingsBatch(changes,versions),/Response lost/);await sandbox.window.DB.saveSettingsBatch(changes,versions);assert.deepEqual(writes[0],writes[1]);
});

test('Settings diagnostics use aggregate counts and expose stored sync/performance detail',async()=>{
 const urls=[];const sandbox={window:{},URLSearchParams,console,fetch:async url=>{urls.push(url);return{ok:true,text:async()=>JSON.stringify({ok:true,data:url==='/api/system/summary'?{errorLog:900,records:{items:20000}}:[{id:1,scope:'client:sync',level:'info',message:'push',detail:{direction:'push',recordCount:12,status:'sent'},created_at:'2026-10-25T00:00:00Z'}]})};}};
 vm.runInNewContext(source('core/system-db.js'),sandbox);assert.equal((await sandbox.window.SystemDB.getSystemSummary()).errorLog,900);assert.deepEqual(urls,['/api/system/summary']);const [row]=await sandbox.window.SystemDB.getSystemLogEntries('syncEventLog',75);assert.equal(row.recordCount,12);assert.equal(row.status,'sent');assert.equal(row.direction,'push');
});
