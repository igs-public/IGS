"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../../../frontend/js/modules/pos-import.js"), "utf8");

function makeSandbox() {
  function variants(value) {
    const compact = String(value == null ? "" : value).trim().replace(/[\s-]+/g, "");
    if (!compact) return [];
    const out = new Set([compact.toLowerCase()]);
    const digits = compact.replace(/\D/g, "");
    if (digits) {
      const noLeadingZeros = digits.replace(/^0+/, "") || "0";
      out.add(digits);
      out.add(noLeadingZeros);
      if (digits.length > 8) out.add(digits.slice(0, -1));
      if (noLeadingZeros.length > 8) out.add(noLeadingZeros.slice(0, -1));
      if (digits.length === 12) out.add("0" + digits);
      if (digits.length === 13 && digits.startsWith("0")) out.add(digits.slice(1));
      if (digits.length > 12) out.add(digits.slice(-12));
      if (digits.length > 13) out.add(digits.slice(-13));
    }
    return Array.from(out).filter(Boolean);
  }
  const sandbox = {
    window: {
      IGS_PAGES: {},
      IGSBarcode: {
        canonical: (value) => variants(value).find(v => /^\d+$/.test(v) && v !== "0") || variants(value)[0] || "",
        variants,
      },
    },
    console,
    escHtml: (value) => String(value ?? ""),
    fmtDate: (value) => String(value ?? ""),
    confirmModalAsync: async () => true,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox);
  return sandbox.window.IGSPosImportInternals;
}

function pluLine({ upc = "00012345678905", desc = "Test Item", itype = "Bottle", qty = "5" } = {}) {
  return [
    "",
    upc,
    desc,
    itype,
    "01",
    "",
    "",
    "$2.99",
    "$2.50",
    qty,
    "0",
    "$14.95",
    "$6.00",
    "$8.95",
  ].join("\t");
}

test("PLU parser rejects empty or malformed movement files before preview", () => {
  const api = makeSandbox();

  assert.throws(
    () => api.requirePLURows(api.parsePLU("")),
    /No PLU movement rows found/
  );
  assert.throws(
    () => api.requirePLURows(api.parsePLU("not\ta\tplu")),
    /No PLU movement rows found/
  );
});

test("PLU barcode matching tolerates quoted padded UPCs and leading zeros", () => {
  const api = makeSandbox();
  const row = api.parsePLU(pluLine({ upc: "\"00000000004000042431\"", desc: "SNIKERS", qty: "7" }))[0];
  const item = { id: "item-snickers", name: "SNICKERS SINGLE BAR" };
  const barcodeMap = new Map(api.barcodeVariants("4000042431").map(value => [value, item]));

  assert.equal(row.upc, "00000000004000042431");
  assert.equal(api.findBarcodeMatch(barcodeMap, row), item);
});

test("PLU parser cleans NUL-framed POS exports before classifying rows", () => {
  const api = makeSandbox();
  const line = `\0"C"\t\0"00000000004000042431"\t\0"SNICKERS"\t\0"Scale"\t\0"01"\t\0\t\0\t\0"$2.99"\t\0"$2.50"\t\0"7"\t\0\t\0\t\0\t\0`;
  const row = api.parsePLU(line)[0];

  assert.equal(row.upcRaw, "00000000004000042431");
  assert.equal(row.description, "SNICKERS");
  assert.equal(row.itype, "scale");
  assert.equal(row.isScale, true);
  assert.equal(row.quantity, 7);
});

test("PLU parser accepts rows and detects snapshot reset diffs", () => {
  const api = makeSandbox();
  const rows = api.requirePLURows(api.parsePLU(pluLine({ qty: "4" })));
  const { diffed, resetWarning } = api.diffSnapshots(rows, [{ upc: rows[0].upc, quantity: 20 }]);

  assert.equal(rows.length, 1);
  assert.equal(rows[0].upc, "00012345678905");
  assert.equal(rows[0].quantity, 4);
  assert.equal(resetWarning, true);
  assert.equal(diffed[0].qtySold, 4);
  assert.equal(diffed[0].resetDetected, true);
});

test('PLU parser preserves fractional scale quantities and rejects malformed or fractional unit counters',()=>{
  const api=makeSandbox();
  assert.equal(api.parsePLU(pluLine({itype:'Scale',qty:'2.75'}))[0].quantity,2.75);
  assert.equal(api.parsePLU(pluLine({qty:'1,215'}))[0].quantity,1215);
  assert.throws(()=>api.parsePLU(pluLine({qty:'1,21'})),/Invalid PLU quantity/);
  assert.throws(()=>api.parsePLU(pluLine({qty:'2oops'})),/Invalid PLU quantity/);
  assert.throws(()=>api.parsePLU(pluLine({qty:'2.75'})),/nonnegative integer/);
  assert.throws(()=>api.parsePLU(pluLine({qty:''})),/Invalid PLU quantity/);
  assert.equal(api.parsePLU(pluLine({qty:'0'})+'\r'+pluLine({qty:'1'})).length,2);
  assert.throws(()=>api.parseDollar('$bad2'),/Invalid PLU amount/);
});
