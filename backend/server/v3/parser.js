'use strict';

const assert = require('node:assert/strict');
const csv = require('../../../frontend/js/modules/invoice-parser');
const {createHash} = require('node:crypto');

function fixed(raw, scale = 0) {
  const source = raw.trim();
  if (!/^-?\$?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/.test(source)) throw new Error('Invalid numeric field');
  const value = source.replace(/[$,]/g,'');
  const [whole, fraction = ''] = value.replace(/^-/,'').split('.');
  if (/[1-9]/.test(fraction.slice(scale))) throw new Error('Unexpected precision');
  const result = Number(whole + fraction.padEnd(scale,'0').slice(0,scale));
  assert(Number.isSafeInteger(result));
  return value.startsWith('-') ? -result : result;
}

const invoiceLimit=10000, reportLimit=50000;

function readInvoice(text, supplier, cartons) {
  const rows = [];
  let number, date;
  for (const r of csv._importParseCSV(text)) {
    if (r.Category === '0') continue;
    number ??= r.Invoice_No;
    date ??= csv._importNormalizeCsvDate(r.Invoice_Delivery_Date);
    assert(number && r.Invoice_No === number && date && date === csv._importNormalizeCsvDate(r.Invoice_Delivery_Date));
    assert(r.Item_UPC && r.Description && r.Item_SKU);
    if(rows.length>=invoiceLimit) throw Error("Invoice row limit exceeded");
    rows.push({
      name:r.Description, barcode:r.Item_UPC, sku:r.Item_SKU, quantity:fixed(r.Qty_Shipped),
      pack:fixed(r.Pack), cost:fixed(r.Cust_Cost_Each,4), extended:fixed(r.Cust_Cost_Extended,2),
      review:cartons && r.Size === '10 PK' ? 'confirm carton conversion' : null
    });
  }
  return {kind:'invoice', supplier, number, date, rows};
}

function readReport(text) {
  const clean = text.replace(/\0/g,'');
  if (!clean.includes('"PLU Movement Report"') || !clean.includes('"Quantity"\t"Weight"\t"Revenue"')) {
    throw new Error('Unsupported PLU report');
  }
  const date = csv._importNormalizeCsvDate(clean.match(/"Printed On"\t([\d/]+)/)[1]);
  const rows = [];
  for (const [line] of clean.matchAll(/[^\r\n]+/g)) {
    const fields = line.split('\t').map(value => value.trim().replace(/^"|"$/g,''));
    const code = fields[1];
    if (!/^\d+$/.test(code) || /^0+$/.test(code)) continue;
    const type = fields[3];
    if (type === 'Str Cpn' || type === 'Mfg Cpn') {
      assert.equal(fixed(fields[9]),0);
      continue;
    }
    assert(['Unit','Scale'].includes(type));
    if(rows.length>=reportLimit) throw Error("Report row limit exceeded");
    rows.push({code, measure:type === 'Scale' ? 'lb' : 'each',
      quantity:fixed(fields[9]), weight:fixed(fields[10],3), revenue:fixed(fields[11],2)});
  }
  return {kind:'pos',date,rows};
}


function parseFile(bytes, name, supplier, cartons) {
  let text = bytes.toString('utf8');
  if (text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(bytes);
  const pos = /\.ttx$/i.test(name);
  if (!pos && (!supplier || !/\.csv$/i.test(name))) throw new Error('Select a supplier and a CSV or TTX file');
  const data = pos ? readReport(text) : readInvoice(text,supplier,cartons);
  if (!data.rows.length) throw new Error('Invalid report length');
  return {...data,name,hash:createHash('sha256').update(bytes).digest('hex')};
}

module.exports = {parseFile};
