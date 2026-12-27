"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const parser = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/invoice-parser.js"), "utf8");
const source = parser + '\n' + fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/import.js"), "utf8");

function makeSandbox() {
  const sandbox = {
    window: {
      IGS_PAGES: {},
      IGSBarcode: {
        canonical: (value) => String(value || "").trim().replace(/\D/g, ""),
        variants: (value) => [String(value || "").trim().replace(/\D/g, "")].filter(Boolean),
      },
    },
    document: {
      getElementById: () => null,
      createElement: () => ({ style: {}, addEventListener() {} }),
    },
    console,
    showToast() {},
    escHtml: (value) => String(value ?? ""),
    XLSX: undefined,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox);
  return sandbox.window.IGSImportInternals;
}

test("invoice CSV parser rejects empty or header-only files before import", () => {
  const api = makeSandbox();

  assert.throws(
    () => api.requireRows(api.parseCSV(""), "invoice"),
    /No invoice rows found/
  );
  assert.throws(
    () => api.requireRows(api.parseCSV("UPC,Description,Qty_Shipped\n"), "invoice"),
    /No invoice rows found/
  );
});

test("invoice CSV parser accepts parseable distributor rows", () => {
  const api = makeSandbox();
  const rows = api.requireRows(api.parseCSV([
    "UPC,Product_No,Description,Qty_Shipped,Unit_Cost,Case_Cost",
    "00012345678905,SKU-1,Test Item,3,1.25,15.00",
  ].join("\n")), "invoice");

  assert.equal(rows.length, 1);
  assert.equal(rows[0].UPC, "00012345678905");
  assert.equal(rows[0].Description, "Test Item");
  assert.equal(api.normalizeCsvDate("10/04/2026"), "2026-10-04");
  assert.equal(api.normalizeCsvDate('2/29/2024'), '2024-02-29');
  assert.throws(() => api.normalizeCsvDate('2/29/2025'), /Invalid invoice date/);
  assert.throws(() => api.normalizeCsvDate('2026-13-01'), /Invalid invoice date/);
});

test('invoice CSV preserves quoted headers, commas, escaped quotes and multiline descriptions', () => {
  const api = makeSandbox();
  const rows = api.parseCSV('\uFEFF"Item_UPC","Description",Invoice_No,Invoice_No\r\n001,"Soup, ""Large""\r\nCan",A,B\r\n');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].Item_UPC, '001');
  assert.equal(rows[0].Description, 'Soup, "Large"\r\nCan');
  assert.equal(rows[0].Invoice_No, 'A');
  assert.equal(rows[0].Invoice_No_1, 'B');
  assert.throws(() => api.parseCSV('Description,Qty\n"Unclosed,2'), /quoted/i);
  assert.throws(() => api.parseCSV('Description,Qty\nItem,2,extra'), /column/i);
});

test('invoice CSV accepts distributor inch marks inside unquoted descriptions', () => {
  const api = makeSandbox();
  const rows = api.parseCSV('Description,Qty\rTENDER TAPE 2",1\rPIZZA CRUST 10",2\r');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Description, 'TENDER TAPE 2"');
  assert.equal(rows[1].Description, 'PIZZA CRUST 10"');
});

test('invoice enrichment rejects malformed numbers rather than receiving zero or a numeric prefix', () => {
  const api = makeSandbox();
  const row = { Item_UPC: '001234567890', Item_SKU: 'A', Description: 'Item', Qty_Shipped: '2', Pack: '6', Cust_Cost_Each: '12' };
  for (const [key, value] of [['Qty_Shipped', '2oops'], ['Pack', '-1'], ['Cust_Cost_Each', 'NaN']]) {
    assert.throws(() => api.enrichRow({ ...row, [key]: value }, {}, {}), /Invalid/);
  }
  const credit = api.enrichRow({ ...row, Qty_Shipped: '-2', Cust_Cost_Each: '-12' }, {}, {});
  assert.equal(credit.qty, -2);
  assert.equal(credit.costPerCase, -12);
  assert.equal(api.enrichRow({ ...row, Pack: '0' }, {}, {}).pack, 1);
});

test("native invoice queue reports rejected files without false success or writes", async () => {
  const elements = new Map();
  const toasts = [];
  let writes = 0;
  let diagnostics = 0;
  const context = vm.createContext({
    window: {
      IGS_PAGES: {},
      IGSDiagnostics: { capture() { diagnostics++; } },
      DB: { importInvoice: async () => { writes++; } },
    },
    document: {
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, { style: {}, textContent: "", innerHTML: "", addEventListener() {} });
        return elements.get(id);
      },
    },
    console,
    showToast: (message, type) => toasts.push({ message, type }),
    escHtml: value => String(value ?? "").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    files: [
      { name: "empty.csv", size: 0, text: async () => "" },
      { name: "<header>.csv", size: 30, text: async () => "UPC,Description,Qty_Shipped\n" },
    ],
  });
  vm.runInContext(source, context);
  await vm.runInContext("_fileQueue = files.map(file => ({ file, status: 'pending' })); _importProcessQueue()", context);
  assert.equal(writes, 0);
  assert.equal(diagnostics, 2);
  assert.equal(elements.get("import-done-title").textContent, "Import Failed");
  assert.match(elements.get("import-done-errors").innerHTML, /No invoice rows found/);
  assert.match(elements.get("import-done-errors").innerHTML, /&lt;header&gt;/);
  assert.match(elements.get("import-done-stats").innerHTML, />2</);
  assert.equal(toasts.at(-1).type, "error");
  assert.match(toasts.at(-1).message, /No successful imports were confirmed/);
});

test("invoice queue imports selected files sequentially with the supplier snapshot", async () => {
  const elements = new Map();
  const imports = [];
  const progressAtWrite = [];
  const context = vm.createContext({
    window: {
      IGS_PAGES: {},
      IGSBarcode: {
        canonical: value => String(value || "").trim().replace(/\D/g, ""),
        variants: value => [String(value || "").trim().replace(/\D/g, "")].filter(Boolean),
      },
      IGSDiagnostics: { capture() {} },
      DB: {
        getAllItems: async () => [],
        getAllInvoices: async () => [],
        importInvoice: async (rows, details) => {
          progressAtWrite.push({
            label: elements.get("import-progress-label").textContent,
            width: elements.get("import-progress-bar").style.width,
            count: elements.get("import-progress-count").textContent,
          });
          imports.push({ invoiceNo: details.invoiceNo, supplierId: details.supplierId, supplierName: details.supplierName });
          return { created: rows.length, updated: 0, errors: 0, total: rows.length, priceChanges: 0, zeroQty: 0, labelQueueItems: [] };
        },
      },
    },
    document: {
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, { style: {}, textContent: "", innerHTML: "", addEventListener() {} });
        return elements.get(id);
      },
      createElement: () => ({ id: "", style: {}, addEventListener() {} }),
      head: { appendChild() {} },
    },
    console,
    showToast() {},
    escHtml: value => String(value ?? ""),
  });
  vm.runInContext(source, context);
  const csv = invoiceNo => [
    "Item_UPC,Item_SKU,Description,Qty_Shipped,Pack,Cust_Cost_Each,Invoice_No",
    `0001234567890${invoiceNo},SKU-${invoiceNo},Item ${invoiceNo},1,1,2.50,INV-${invoiceNo}`,
  ].join("\n");
  context.files = [
    { file: { name: "first.csv", size: 10, text: async () => csv(1) }, supplierId: 7, supplierName: "North Supplier", status: "pending" },
    { file: { name: "second.csv", size: 10, text: async () => csv(2) }, supplierId: 7, supplierName: "North Supplier", status: "pending" },
  ];
  await vm.runInContext("_fileQueue = files; _importProcessQueue()", context);

  assert.deepEqual(imports, [
    { invoiceNo: "INV-1", supplierId: 7, supplierName: "North Supplier" },
    { invoiceNo: "INV-2", supplierId: 7, supplierName: "North Supplier" },
  ]);
  assert.deepEqual(progressAtWrite, [
    { label: "Importing file 1 of 2: first.csv", width: "0%", count: "0 of 2 invoice files complete" },
    { label: "Importing file 2 of 2: second.csv", width: "50%", count: "1 of 2 invoice files complete" },
  ]);
  assert.equal(elements.get("import-progress-bar").style.width, "100%");
  assert.equal(elements.get("import-progress-count").textContent, "2 of 2 invoice files complete");
  assert.equal(elements.get("import-progress-label").textContent, "Importing file 2 of 2: second.csv");
  assert.equal(elements.get("import-done-title").textContent, "Import Complete");
});

test("invoice completion distinguishes partial failure and clears old errors", () => {
  const elements = new Map();
  const toasts = [];
  const context = vm.createContext({
    window: { IGS_PAGES: {} },
    document: { getElementById: id => {
      if (!elements.has(id)) elements.set(id, { style: {}, addEventListener() {} });
      return elements.get(id);
    } },
    console,
    showToast: (message, type) => toasts.push({ message, type }),
    escHtml: value => String(value ?? ""),
  });
  vm.runInContext(source, context);
  context._importShowDone({ created: 1, updated: 0, errors: 1, total: 1,
    failedFiles: [{ file: { name: "bad.csv" }, result: { error: "Invalid file" } }] });
  assert.equal(elements.get("import-done-title").textContent, "Import Partially Complete");
  assert.equal(toasts.at(-1).type, "warning");
  context._importShowDone({ created: 1, updated: 0, errors: 0, total: 1 });
  assert.equal(elements.get("import-done-title").textContent, "Import Complete");
  assert.equal(elements.get("import-done-errors").innerHTML, "");
  assert.equal(toasts.at(-1).type, "success");
});

test('inventory CSV keeps empty cells, leading zeros, explicit zero thresholds and quoted multiline notes', () => {
  const context = {};
  vm.runInNewContext(parser, context);
  const departments = [{ id: 'drinks', name: 'Drinks', code: '01' }, { id: 'cold', name: 'Cold', code: '02', parentId: 'drinks' }];
  const csv = 'Name,SKU,Barcode,Department Code,Subdepartment Code,Supplier,Qty,LowStockAt,RetailPrice,CostPrice,Notes\n' +
    '"Juice, apple",0001,,01,02,,12,0,2.50,1.50,"Sale ""A""\nShelf 2"';
  const [row] = context.parseInventoryCsv(csv, departments);
  assert.equal(row.sku, '0001');
  assert.equal(row.quantity, '12');
  assert.equal(row.lowStockThreshold, '0');
  assert.equal(row.notes, 'Sale "A"\nShelf 2');
  assert.equal(row.costPrice, '1.50');
  assert.equal(row.subdepartmentId, 'cold');
  assert.throws(() => context.parseInventoryCsv(csv.replace(',02,', ',03,'), departments), /subdepartment/);
});
