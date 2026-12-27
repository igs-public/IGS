'use strict';

const SYNCABLE_TABLES = new Set([
  'departments',
  'items',
  'inventory_lots',
  'inventory_events',
  'settings',
  'suppliers',
  'locations',
  'item_locations',
  'inventory_documents',
  'inventory_document_lines',
  'order_history',
  'print_queue',
  'pos_imports',
  'pos_sales',
  'reconciliations',
]);

const SOFT_DELETE_TABLES = new Set([
  'departments',
  'items',
  'inventory_lots',
  'inventory_events',
  'suppliers',
  'locations',
  'item_locations',
  'inventory_documents',
  'inventory_document_lines',
  'order_history',
  'print_queue',
  'pos_imports',
  'pos_sales',
  'reconciliations',
]);

const TABLE_ORDER = [
  'settings',
  'suppliers',
  'departments',
  'locations',
  'items',
  'inventory_lots',
  'item_locations',
  'inventory_documents',
  'inventory_document_lines',
  'order_history',
  'print_queue',
  'inventory_events',
  'pos_imports',
  'pos_sales',
  'reconciliations',
];

const TABLE_PK = {
  settings: 'key',
};

function getPK(table) {
  return TABLE_PK[table] || 'id';
}

const FK_DEPS = {
  inventory_lots:         { col: 'item_id',       parentTable: 'items',         parentCol: 'id' },
  inventory_events:       { col: 'item_id',       parentTable: 'items',         parentCol: 'id' },
  item_locations:  { col: 'item_id',       parentTable: 'items',         parentCol: 'id' },
  inventory_documents: { col: 'supplier_id',   parentTable: 'suppliers',     parentCol: 'id' },
  inventory_document_lines:   { col: 'invoice_id',    parentTable: 'inventory_documents', parentCol: 'id' },
  order_history:   { col: 'supplier_id',   parentTable: 'suppliers',     parentCol: 'id' },
  print_queue:     { col: 'item_id',       parentTable: 'items',         parentCol: 'id' },
  pos_sales:       { col: 'snapshot_id',   parentTable: 'pos_imports', parentCol: 'id' },
};

const FIELD_MAP = {
  items: {
    caseBarcode:           'case_barcode',
    caseQty:               'case_qty',
    caseSize:              'case_qty',
    retailPrice:           'retail_price',
    price:                 'retail_price',
    pricePerCase:          'price_per_case',
    costPrice:             'cost_price',
    costPerCase:           'cost_per_case',
    dcSuggestedRetail:     'dc_suggested_retail',
    grossMargin:           'gross_margin',
    calcSuggestedRetail:   'calc_suggested_retail',
    retailPriceOverride:   'retail_price_override',
    supplierId:            'supplier_id',
    departmentId:          'department_id',
    subdepartmentId:       'subdepartment_id',
    parLevel:              'par_level',
    reorderPoint:          'reorder_point',
    lowStockThreshold:     'low_stock_threshold',
    posStub:               'pos_stub',
    imagePath:             'image_path',
    imageMime:             'image_mime',
    imageWidth:            'image_width',
    imageHeight:           'image_height',
    imageSize:             'image_size',
    imageUpdatedAt:        'image_updated_at',
    updatedAt:             'updated_at',
    createdAt:             'created_at',
    deletedAt:             'deleted_at',
  },
  inventory_lots: {
    itemId:       'item_id',
    siteId:       'site_id',
    expiryDate:   'expiry_date',
    receivedDate: 'received_date',
    openQty:      'open_qty',
    remaining:    'remaining',
    unitCost:     'unit_cost',
    costPrice:    'cost_price',
    costPerCase:  'cost_per_case',
    supplierId:   'supplier_id',
    batchNote:    'notes',
    updatedAt:    'updated_at',
    createdAt:    'created_at',
    deletedAt:    'deleted_at',
  },
  settings: {
    updatedAt: 'updated_at',
  },
  inventory_events: {
    itemId:    'item_id',
    batchId:   'batch_id',
    siteId:    'site_id',
    qty:       'quantity',
    expiryDate: 'expiry_date',
    receivedDate: 'received_date',
    loggedAt:  'created_at',
    discardedAt: 'created_at',
    userId:    'user_id',
    updatedAt: 'updated_at',
    createdAt: 'created_at',
    deletedAt: 'deleted_at',
  },
  suppliers: {
    contactName: 'contact',
    updatedAt:  'updated_at',
    createdAt:  'created_at',
    deletedAt:  'deleted_at',
  },
  locations: {
    siteId:     'site_id',
    label:      'label',
    zone:       'zone',
    name:       'name',
    notes:      'notes',
    updatedAt:  'updated_at',
    createdAt:  'created_at',
    deletedAt:  'deleted_at',
  },
  item_locations: {
    itemId:      'item_id',
    locationId:  'location_id',
    batchId:     'batch_id',
    levelIndex:  'level_index',
    updatedAt:   'updated_at',
    deletedAt:   'deleted_at',
  },
  inventory_documents: {
    siteId:      'site_id',
    supplierId:  'supplier_id',
    supplierName:'supplier_name',
    invoiceNo:   'invoice_no',
    invoiceDate: 'invoice_date',
    deliveryDate:'delivery_date',
    importedAt:  'imported_at',
    totalLines:  'total_lines',
    rowCount:    'total_lines',
    totalValue:  'total_value',
    totalCost:   'total_value',
    zeroQtyCount:'zero_qty_count',
    updatedAt:   'updated_at',
    deletedAt:   'deleted_at',
  },
  inventory_document_lines: {
    invoiceId:   'invoice_id',
    itemId:      'item_id',
    qtyOrdered:  'qty_ordered',
    qtyReceived: 'qty_received',
    unitCost:    'unit_cost',
    updatedAt:   'updated_at',
    deletedAt:   'deleted_at',
  },
  order_history: {
    siteId:       'site_id',
    supplierId:   'supplier_id',
    supplierName: 'supplier_name',
    orderDate:    'order_date',
    itemId:       'item_id',
    orderedAt:    'ordered_at',
    unitCost:     'unit_cost',
    updatedAt:    'updated_at',
    createdAt:    'created_at',
    deletedAt:    'deleted_at',
  },
  print_queue: {
    siteId:      'site_id',
    itemId:      'item_id',
    labelData:   'label_data',
    requestedBy: 'requested_by',
    enqueuedAt:  'enqueued_at',
    claimedBy:   'claimed_by',
    claimedAt:   'claimed_at',
    printedAt:   'printed_at',
    failedAt:    'failed_at',
    errorMsg:    'error_msg',
    updatedAt:   'updated_at',
    deletedAt:   'deleted_at',
  },
  pos_imports: {
    importedAt:     'imported_at',
    reportDate:     'report_date',
    rowCount:       'row_count',
    prevSnapshotId: 'prev_snapshot_id',
    updatedAt:      'updated_at',
    deletedAt:      'deleted_at',
  },
  pos_sales: {
    snapshotId:    'snapshot_id',
    itemId:        'item_id',
    itemName:      'item_name',
    qtySold:       'qty_sold',
    cumulativeQty: 'cumulative_qty',
    isScale:       'is_scale',
    sellPrice:     'sell_price',
    needsReview:   'needs_review',
    loggedAt:      'logged_at',
    updatedAt:     'updated_at',
    deletedAt:     'deleted_at',
  },
  reconciliations: {
    generatedAt: 'generated_at',
    dateFrom:    'date_from',
    dateTo:      'date_to',
    periodDays:  'period_days',
    updatedAt:   'updated_at',
  },
};

const KNOWN_COLS = {
  departments: new Set([
    'id', 'code', 'name', 'parent_id', 'active',
    'created_at', 'updated_at', 'deleted_at',
  ]),
  items: new Set([
    'id', 'name', 'sku', 'barcode', 'case_barcode', 'case_qty',
    'category', 'department_id', 'subdepartment_id', 'unit', 'supplier', 'supplier_id',
    'retail_price', 'price_per_case', 'cost_price', 'cost_per_case',
    'dc_suggested_retail', 'gross_margin', 'calc_suggested_retail',
    'retail_price_override', 'par_level', 'reorder_point',
    'low_stock_threshold', 'notes', 'image_path', 'image_mime',
    'image_width', 'image_height', 'image_size', 'image_updated_at',
    'tags', 'meta', 'pos_stub',
    'created_at', 'updated_at', 'deleted_at',
  ]),
  inventory_lots: new Set([
    'id', 'item_id', 'site_id', 'quantity', 'open_qty', 'remaining', 'status',
    'unit_cost', 'cost_price', 'cost_per_case',
    'expiry_date', 'received_date', 'supplier', 'supplier_id',
    'location', 'notes', 'meta',
    'created_at', 'updated_at', 'deleted_at',
  ]),
  inventory_events: new Set([
    'id', 'item_id', 'batch_id', 'site_id', 'type', 'quantity', 'variance', 'reason', 'notes',
    'expiry_date', 'received_date', 'batch_note', 'user_id', 'meta', 'created_at', 'updated_at', 'deleted_at',
  ]),
  settings: new Set(['key', 'value', 'updated_at']),
  suppliers: new Set([
    'id', 'name', 'contact', 'email', 'phone', 'address',
    'notes', 'active', 'created_at', 'updated_at', 'deleted_at',
  ]),
  locations: new Set([
    'id', 'site_id', 'name', 'description', 'label', 'zone', 'x', 'y', 'w', 'h',
    'levels', 'barcode', 'color', 'notes', 'active',
    'created_at', 'updated_at', 'deleted_at',
  ]),
  item_locations: new Set([
    'id', 'item_id', 'location_id', 'batch_id', 'level_index', 'qty', 'updated_at', 'deleted_at',
  ]),
  inventory_documents: new Set([
    'id', 'site_id', 'supplier_id', 'supplier_name', 'invoice_no', 'invoice_date',
    'delivery_date', 'source', 'source_key', 'imported_at', 'total_lines', 'total_value',
    'zero_qty_count', 'status', 'updated_at', 'deleted_at',
  ]),
  inventory_document_lines: new Set([
    'id', 'invoice_id', 'item_id', 'sku', 'name',
    'qty_ordered', 'qty_received', 'unit_cost', 'meta', 'updated_at', 'deleted_at',
  ]),
  order_history: new Set([
    'id', 'site_id', 'supplier_id', 'supplier_name', 'order_date', 'item_id', 'ordered_at', 'qty',
    'unit_cost', 'lines', 'status', 'notes', 'updated_at', 'deleted_at',
  ]),
  print_queue: new Set([
    'id', 'site_id', 'item_id', 'label_data', 'status', 'copies', 'requested_by',
    'enqueued_at', 'claimed_by', 'claimed_at', 'printed_at',
    'failed_at', 'error_msg', 'updated_at', 'deleted_at',
  ]),
  pos_imports: new Set([
    'id', 'site_id', 'source_key', 'filename', 'imported_at', 'report_date', 'row_count', 'rows',
    'prev_snapshot_id', 'updated_at', 'deleted_at',
  ]),
  pos_sales: new Set([
    'id', 'snapshot_id', 'site_id', 'upc', 'description', 'item_id', 'item_name',
    'qty_sold', 'cumulative_qty', 'is_scale', 'sell_price', 'revenue',
    'cost', 'logged_at', 'needs_review', 'updated_at', 'deleted_at',
  ]),
  reconciliations: new Set([
    'id', 'site_id', 'generated_at', 'date_from', 'date_to', 'period_days',
    'rows', 'updated_at', 'deleted_at',
  ]),
};

const DATE_COLS = new Set([
  'expiry_date', 'received_date', 'invoice_date', 'ordered_at',
  'enqueued_at', 'claimed_at', 'printed_at', 'failed_at', 'imported_at',
  'created_at', 'updated_at', 'deleted_at',
  'report_date', 'logged_at', 'generated_at', 'date_from', 'date_to',
]);

const UPSERT_EXCLUDE = new Set(['id', 'updated_at']);

function invalidPayload(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function normaliseFiniteNumber(value, field) {
  if (value == null || value === '') return null;
  if (!['number', 'string'].includes(typeof value)
    || (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))
    || !Number.isFinite(Number(value))) {
    throw invalidPayload(field + ' must be a finite number');
  }
  return Number(value);
}

function normaliseDateOnly(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalidPayload(field + ' must be YYYY-MM-DD');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw invalidPayload(field + ' must be a valid date');
  }
  return value;
}

function normaliseInventoryEventMeta(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return value;
  const meta = { ...value };
  for (const field of ['qtyBefore', 'qtyAfter']) {
    if (Object.prototype.hasOwnProperty.call(meta, field)) meta[field] = normaliseFiniteNumber(meta[field], 'meta.' + field);
  }
  return meta;
}

function sortOps(ops) {
  const rank = (op) => {
    const idx  = TABLE_ORDER.indexOf(op.table);
    const base = idx === -1 ? TABLE_ORDER.length : idx;
    return op.operation === 'delete'
      ? TABLE_ORDER.length * 2 + (TABLE_ORDER.length - base)
      : base;
  };
  return [...ops].sort((a, b) => rank(a) - rank(b));
}

function normalisePayload(table, payload) {
  const fieldMap  = FIELD_MAP[table]  || {};
  const knownCols = KNOWN_COLS[table];
  const out = {};

  for (const [key, val] of Object.entries(payload)) {
    if (table === 'items' && key === 'location') continue;

    const mapped = Object.prototype.hasOwnProperty.call(fieldMap, key)
      ? fieldMap[key]
      : key;

    if (mapped === null) continue;
    if (knownCols && !knownCols.has(mapped)) continue;

    const coerced = (DATE_COLS.has(mapped) && val === '') ? null : val;
    out[mapped] = coerced;
  }

  if (table === 'locations' && !out.name && out.label) {
    out.name = out.label;
  }

  if (table === 'items') {
    for (const field of ['case_qty', 'low_stock_threshold']) {
      if (Object.prototype.hasOwnProperty.call(out, field)) out[field] = normaliseFiniteNumber(out[field], field);
    }
  }
  if (['inventory_lots', 'inventory_events'].includes(table)) {
    for (const field of ['expiry_date', 'received_date']) {
      if (Object.prototype.hasOwnProperty.call(out, field)) out[field] = normaliseDateOnly(out[field], field);
    }
  }
  if (table === 'inventory_events' && Object.prototype.hasOwnProperty.call(out, 'meta')) {
    out.meta = normaliseInventoryEventMeta(out.meta);
  }

  return out;
}

module.exports = {
  SYNCABLE_TABLES,
  SOFT_DELETE_TABLES,
  TABLE_ORDER,
  TABLE_PK,
  FK_DEPS,
  FIELD_MAP,
  KNOWN_COLS,
  DATE_COLS,
  UPSERT_EXCLUDE,
  getPK,
  sortOps,
  normalisePayload,
  normaliseInventoryEventMeta,
};
