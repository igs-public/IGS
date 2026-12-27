'use strict';

/** Normalize barcode for display/storage-independent matching */
function _importNormBarcode(b) {
  return window.IGSBarcode?.canonical?.(b) || String(b || '').trim().replace(/\s+/g, '');
}

// ---------------------------------------------------------------------------
// CSV parser
// ---------------------------------------------------------------------------
function _importParseCSV(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const records = [];
  let record = [], field = '', quoted = false, closed = false;
  const endField = () => { record.push(field.trim()); field = ''; closed = false; };
  const endRecord = () => {
    endField();
    if (record.some(value => value !== '')) records.push(record);
    record = [];
  };
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (quoted) {
      if (c === '"' && clean[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === ',') endField();
    else if (c === '\r' || c === '\n') {
      endRecord(); if (c === '\r' && clean[i + 1] === '\n') i++;
    } else if (c === '"') {
      if (closed) throw new Error('Invalid quoted CSV field.');
      // Some distributor exports use an inch mark inside otherwise-unquoted
      // descriptions (for example: TENDER TAPE 2"). Treat that as data while
      // retaining strict handling for fields that actually start with a quote.
      if (field.trim()) field += c;
      else { field = ''; quoted = true; }
    } else {
      if (closed && c.trim()) throw new Error('Invalid text after quoted CSV field.');
      field += c;
    }
  }
  if (quoted) throw new Error('Unclosed quoted CSV field.');
  endRecord();
  if (records.length < 2) return [];
  const used = new Set();
  const headers = records.shift().map((value, index) => {
    const base = value || `_col${index}`;
    let header = base, suffix = 0;
    while (used.has(header)) header = `${base}_${++suffix}`;
    used.add(header); return header;
  });
  return records.map((values, index) => {
    if (values.length > headers.length) throw new Error(`Too many CSV columns in row ${index + 2}.`);
    const row = Object.create(null);
    headers.forEach((header, n) => { row[header] = values[n] || ''; });
    return row;
  });
}

function _importNumber(value, field) {
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw))) {
    throw new Error(`Invalid ${field}: ${raw}`);
  }
  return Number(raw);
}

function _importRequireRows(rows, kind = 'file') {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`No ${kind} rows found. Check that the file is not empty and uses the expected export format.`);
  }
  return rows;
}

function _importNormalizeCsvDate(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const dateParts = (year, month, day) => {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) {
      throw new Error(`Invalid invoice date: ${raw}`);
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };

  const mdY = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (mdY) {
    const mm = mdY[1].padStart(2, '0');
    const dd = mdY[2].padStart(2, '0');
    const yyyy = mdY[3].length === 2 ? `20${mdY[3]}` : mdY[3];
    return dateParts(yyyy, mm, dd);
  }

  const yMd = raw.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (yMd) {
    return dateParts(yMd[1], yMd[2], yMd[3]);
  }

  const parsed = new Date(raw);
  if (isNaN(parsed)) throw new Error(`Invalid invoice date: ${raw}`);
  return parsed.toISOString().slice(0, 10);
}

function _importFirstField(row, names) {
  for (const name of names) {
    if (row[name] != null && String(row[name]).trim()) return row[name];
  }
  return '';
}

function _importPickDates(row) {
  const invoiceDate = _importNormalizeCsvDate(_importFirstField(row, [
    'Invoice_Date',
    'Invoice Date',
    'InvoiceDate',
    'Invoice_Date_1',
    'Invoice Date_1',
    'Document_Date',
    'Document Date',
  ]));
  const deliveryDate = _importNormalizeCsvDate(_importFirstField(row, [
    'Invoice_Delivery_Date',
    'Invoice Delivery Date',
    'Delivery_Date',
    'Delivery Date',
    'Invoice_Delivery_Date_1',
    'Delivery_Date_1',
  ]));
  return {
    invoiceDate: invoiceDate || deliveryDate,
    deliveryDate: deliveryDate || invoiceDate,
  };
}

// ---------------------------------------------------------------------------
// Row enrichment — classify each row
// ---------------------------------------------------------------------------
function _importEnrichRow(r, byBarcode, bySku) {
  const upc      = _importNormBarcode(r['Item_UPC'] || '');
  const sku      = (r['Item_SKU'] || '').trim();
  const name     = (r['Description'] || '').trim();
  const pack     = _importNumber(r['Pack'], 'Pack') || 1;
  if (pack < 0) throw new Error('Invalid Pack: must be positive.');
  const size     = (r['Size'] || '').trim();
  const qty      = _importNumber(r['Qty_Shipped'], 'Qty_Shipped');
  if (upc && name && !String(r['Qty_Shipped'] ?? '').trim()) throw new Error('Invalid Qty_Shipped: a shipped quantity is required.');
  // Cust_Cost_Each = cost per CASE (what you pay DC per case)
  // Unit_Cost      = cost per UNIT  (Cust_Cost_Each ÷ Pack)
  // Unit_Retail    = DC suggested retail per unit (derived from Unit_Cost + Gross_Margin)
  const costPerCase      = _importNumber(r['Cust_Cost_Each'], 'Cust_Cost_Each');
  const costPrice        = parseFloat((Math.abs(costPerCase) / pack).toFixed(4));
  const dcSuggestedRetail = _importNumber(r['Unit_Retail'], 'Unit_Retail');
  const grossMargin       = _importNumber(r['Gross_Margin'], 'Gross_Margin');
  // calcSuggestedRetail = costPrice ÷ (1 - margin%) — should match dcSuggestedRetail
  const calcSuggestedRetail = grossMargin > 0 && grossMargin < 100
    ? parseFloat((costPrice / (1 - grossMargin / 100)).toFixed(4))
    : dcSuggestedRetail;
  const retailPerCase     = parseFloat((dcSuggestedRetail * (pack || 1)).toFixed(4));
  // Invoice_No appears twice in this format; first occurrence wins (col index 1)
  const invoiceNo = (r['Invoice_No'] || '').trim();
  const dates = _importPickDates(r);
  const invoiceDate = dates.invoiceDate;
  const deliveryDate = dates.deliveryDate;

  // Hard skip: no UPC or no description — nothing we can do with this row
  if (!upc || !name) {
    return {
      _status: 'skip',
      _reason: !upc ? 'No UPC' : 'No description',
      upc, sku, name, pack, size, qty,
      costPrice, costPerCase, dcSuggestedRetail, calcSuggestedRetail, grossMargin, retailPerCase,
      invoiceNo, invoiceDate, deliveryDate,
      _department: r._department || ''
    };
  }

  // Look up existing item
  const existing = byBarcode[upc] || bySku[sku.toLowerCase()] || null;

  // Detect price change on existing items
  const prevDcRetail = existing?.dcSuggestedRetail ?? existing?.retailPrice ?? null;
  const priceChanged = existing && prevDcRetail !== null &&
    Math.abs(prevDcRetail - dcSuggestedRetail) > 0.001;

  const baseStatus = existing ? 'update' : 'new';

  return {
    _status:       qty === 0 ? 'zero_qty' : baseStatus,
    _baseStatus:   baseStatus, // new/update regardless of qty — used during execute
    _existing:     existing || null,
    _priceChanged: priceChanged,
    _prevDcRetail: prevDcRetail,
    _department:   r._department || '',
    upc, sku, name, pack, size, qty,
    costPrice, costPerCase, dcSuggestedRetail, calcSuggestedRetail, grossMargin, retailPerCase,
    invoiceNo, invoiceDate, deliveryDate
  };
}

// The inventory template and supplier invoices share CSV quoting rules, but
// only the inventory template resolves departments before submitting stock.
function parseInventoryCsv(text, departments) {
  const key = value => String(value ?? '').trim().toLowerCase();
  const parent = row => row.parentId ?? row.parent_id ?? '';
  const lookup = new Map();
  for (const department of departments) {
    const group = parent(department);
    if (!lookup.has(group)) lookup.set(group, new Map());
    const index = lookup.get(group);
    for (const alias of [department.id, department.code, department.name]) {
      const k = key(alias);
      if (k) index.set(k, index.has(k) && index.get(k) !== department.id ? null : department.id);
    }
  }
  const records = _importParseCSV(text);
  if (!records.length) throw new Error('The CSV contains no inventory rows.');
  return records.map((record, index) => {
    const row = Object.fromEntries(Object.entries(record).map(([header, value]) => [key(header).replace(/\s/g, ''), value]));
    const label = 'CSV row ' + (index + 2);
    if (!row.name || !row.sku) throw new Error(label + ' requires a name and SKU.');
    const departmentId = lookup.get('')?.get(key(row.departmentcode || row.department || row.category));
    if (!departmentId) throw new Error(label + ' needs a matching department. Check Settings → Departments.');
    const child = key(row.subdepartmentcode || row.subdepartment);
    const subdepartmentId = child ? lookup.get(departmentId)?.get(child) : null;
    if (child && !subdepartmentId) throw new Error(label + ' has an unknown subdepartment.');
    return {
      name: row.name, sku: row.sku, barcode: row.barcode || '', supplier: row.supplier || '',
      departmentId, subdepartmentId, quantity: row.qty || row.quantity || '0',
      retailPrice: row.retailprice || row.price || '', costPrice: row.costprice || '',
      lowStockThreshold: row.lowstockat || '10', notes: row.notes || '',
    };
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { _importParseCSV, _importNormalizeCsvDate };
}
