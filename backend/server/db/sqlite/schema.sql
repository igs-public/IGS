PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  role TEXT NOT NULL DEFAULT 'worker',
  permissions TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS session (
  sid TEXT NOT NULL PRIMARY KEY,
  sess TEXT NOT NULL,
  expire TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_expire ON session (expire);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  permissions TEXT NOT NULL DEFAULT '[]',
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  last_used_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_active ON api_tokens (revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS inventory_operations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_suppliers_updated ON suppliers (updated_at);

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  address TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  UNIQUE (company_id, name)
);
CREATE INDEX IF NOT EXISTS idx_sites_company_active ON sites (company_id, active);

INSERT OR IGNORE INTO companies (id, name) VALUES ('local-company', 'Local Inventory');
INSERT OR IGNORE INTO sites (id, company_id, name, code, is_default)
VALUES ('local-main-site', 'local-company', 'Main Site', 'MAIN', 1);

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL COLLATE NOCASE,
  parent_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  UNIQUE (parent_id, name),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX IF NOT EXISTS idx_departments_parent_active ON departments (parent_id, active);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT UNIQUE,
  barcode TEXT,
  case_barcode TEXT,
  case_qty REAL,
  category TEXT NOT NULL DEFAULT 'Uncategorized',
  department_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
  subdepartment_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
  unit TEXT,
  supplier TEXT,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  retail_price REAL,
  price_per_case REAL,
  cost_price REAL,
  cost_per_case REAL,
  dc_suggested_retail REAL,
  gross_margin REAL,
  calc_suggested_retail REAL,
  retail_price_override INTEGER NOT NULL DEFAULT 0,
  par_level REAL,
  reorder_point REAL,
  low_stock_threshold INTEGER NOT NULL DEFAULT 10,
  notes TEXT,
  image_path TEXT,
  image_mime TEXT,
  image_width INTEGER,
  image_height INTEGER,
  image_size INTEGER,
  image_updated_at TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}',
  pos_stub INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_sku ON items (sku);
CREATE INDEX IF NOT EXISTS idx_items_sku_compact ON items (LOWER(REPLACE(REPLACE(sku, '-', ''), ' ', '')));
CREATE INDEX IF NOT EXISTS idx_items_barcode ON items (barcode);
CREATE INDEX IF NOT EXISTS idx_items_case_barcode ON items (case_barcode);
CREATE INDEX IF NOT EXISTS idx_items_category ON items (category);
CREATE INDEX IF NOT EXISTS idx_items_supplier ON items (supplier_id);
CREATE INDEX IF NOT EXISTS idx_items_department ON items (department_id);
CREATE INDEX IF NOT EXISTS idx_items_subdepartment ON items (subdepartment_id);
CREATE INDEX IF NOT EXISTS idx_items_updated_at ON items (updated_at);

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  label TEXT,
  zone TEXT,
  x REAL,
  y REAL,
  w REAL,
  h REAL,
  levels INTEGER,
  barcode TEXT,
  color TEXT,
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_locations_updated ON locations (updated_at);
CREATE INDEX IF NOT EXISTS idx_locations_site ON locations (site_id);

CREATE TABLE IF NOT EXISTS item_locations (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  level_index INTEGER,
  qty REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT,
  UNIQUE (item_id, location_id)
);
CREATE INDEX IF NOT EXISTS idx_item_locations_item ON item_locations (item_id);
CREATE INDEX IF NOT EXISTS idx_item_locations_location ON item_locations (location_id);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  quantity REAL NOT NULL DEFAULT 0,
  open_qty INTEGER,
  remaining INTEGER,
  status TEXT NOT NULL DEFAULT 'open',
  unit_cost REAL,
  cost_price REAL,
  cost_per_case REAL,
  expiry_date TEXT,
  received_date TEXT,
  supplier TEXT,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  location TEXT,
  notes TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_batches_item_id ON batches (item_id);
CREATE INDEX IF NOT EXISTS idx_batches_expiry ON batches (expiry_date);
CREATE INDEX IF NOT EXISTS idx_batches_status ON batches (status);
CREATE INDEX IF NOT EXISTS idx_batches_updated_at ON batches (updated_at);
CREATE INDEX IF NOT EXISTS idx_batches_site_id ON batches (site_id);

CREATE TABLE IF NOT EXISTS stock_balances (
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE RESTRICT,
  quantity REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (item_id, site_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_balances_site ON stock_balances (site_id);

CREATE TABLE IF NOT EXISTS stock_log (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  type TEXT NOT NULL,
  quantity REAL NOT NULL,
  variance REAL,
  reason TEXT,
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_stock_log_item_id ON stock_log (item_id);
CREATE INDEX IF NOT EXISTS idx_stock_log_created_at ON stock_log (created_at);
CREATE INDEX IF NOT EXISTS idx_stock_log_item_created ON stock_log (item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_stock_log_site_id ON stock_log (site_id);

CREATE TABLE IF NOT EXISTS consumption_log (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  quantity REAL NOT NULL,
  reason TEXT,
  notes TEXT,
  user_id INTEGER REFERENCES users(id),
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_consumption_item_id ON consumption_log (item_id);
CREATE INDEX IF NOT EXISTS idx_consumption_created_at ON consumption_log (created_at);
CREATE INDEX IF NOT EXISTS idx_consumption_log_site_id ON consumption_log (site_id);

CREATE TABLE IF NOT EXISTS discard_log (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  quantity REAL NOT NULL,
  reason TEXT,
  notes TEXT,
  expiry_date TEXT,
  received_date TEXT,
  batch_note TEXT,
  user_id INTEGER REFERENCES users(id),
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_discard_item_id ON discard_log (item_id);
CREATE INDEX IF NOT EXISTS idx_discard_created_at ON discard_log (created_at);
CREATE INDEX IF NOT EXISTS idx_discard_item_created ON discard_log (item_id, created_at);
CREATE INDEX IF NOT EXISTS idx_discard_log_site_id ON discard_log (site_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS branding_assets (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (id = 'logo')
);

INSERT OR IGNORE INTO settings (key, value)
VALUES ('discardReasons', '["Expired","Damaged","Recalled","Spoiled","In-house consumption","Other"]');

CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  user_id INTEGER REFERENCES users(id),
  detail TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_created_at ON activity_log (created_at);
CREATE INDEX IF NOT EXISTS idx_activity_entity ON activity_log (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS app_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL DEFAULT 'server',
  level TEXT NOT NULL DEFAULT 'info',
  message TEXT NOT NULL,
  detail TEXT DEFAULT '{}',
  user_agent TEXT,
  ip TEXT,
  user_id INTEGER REFERENCES users(id),
  page TEXT,
  action TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_app_logs_created_at ON app_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_app_logs_scope ON app_logs (scope);
CREATE INDEX IF NOT EXISTS idx_app_logs_user_id ON app_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_app_logs_request_id ON app_logs (request_id);

CREATE TABLE IF NOT EXISTS sync_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sync_queue_unsynced ON sync_queue (synced_at) WHERE synced_at IS NULL;

CREATE TABLE IF NOT EXISTS invoice_headers (
  id TEXT PRIMARY KEY,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  invoice_no TEXT,
  invoice_date TEXT,
  delivery_date TEXT,
  source TEXT,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  total_lines INTEGER NOT NULL DEFAULT 0,
  total_value REAL NOT NULL DEFAULT 0,
  zero_qty_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoice_headers_updated ON invoice_headers (updated_at);
CREATE INDEX IF NOT EXISTS idx_invoice_headers_site_id ON invoice_headers (site_id);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoice_headers(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  sku TEXT,
  name TEXT,
  qty_ordered REAL NOT NULL DEFAULT 0,
  qty_received REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_item ON invoice_lines (item_id);

CREATE TABLE IF NOT EXISTS order_history (
  id TEXT PRIMARY KEY,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  order_date TEXT,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  ordered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0,
  lines TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_order_history_supplier ON order_history (supplier_id);
CREATE INDEX IF NOT EXISTS idx_order_history_item ON order_history (item_id);
CREATE INDEX IF NOT EXISTS idx_order_history_updated ON order_history (updated_at);

CREATE TABLE IF NOT EXISTS print_queue (
  id TEXT PRIMARY KEY,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  label_data TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  copies INTEGER NOT NULL DEFAULT 1,
  requested_by TEXT,
  enqueued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  claimed_by TEXT,
  claimed_at TEXT,
  printed_at TEXT,
  failed_at TEXT,
  error_msg TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_print_queue_pending ON print_queue (enqueued_at) WHERE printed_at IS NULL AND failed_at IS NULL;

CREATE TABLE IF NOT EXISTS pos_snapshots (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  report_date TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  rows TEXT NOT NULL DEFAULT '[]',
  prev_snapshot_id TEXT REFERENCES pos_snapshots(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pos_snapshots_imported ON pos_snapshots (imported_at);
CREATE INDEX IF NOT EXISTS idx_pos_snapshots_updated ON pos_snapshots (updated_at);
CREATE INDEX IF NOT EXISTS idx_pos_snapshots_report_date ON pos_snapshots (report_date);

CREATE TABLE IF NOT EXISTS sales_log (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT REFERENCES pos_snapshots(id) ON DELETE CASCADE,
  upc TEXT,
  description TEXT,
  item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
  item_name TEXT,
  qty_sold REAL NOT NULL DEFAULT 0,
  cumulative_qty REAL NOT NULL DEFAULT 0,
  is_scale INTEGER NOT NULL DEFAULT 0,
  sell_price REAL,
  revenue REAL,
  cost REAL,
  logged_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  needs_review INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sales_log_snapshot ON sales_log (snapshot_id);
CREATE INDEX IF NOT EXISTS idx_sales_log_item_id ON sales_log (item_id);
CREATE INDEX IF NOT EXISTS idx_sales_log_upc ON sales_log (upc);
CREATE INDEX IF NOT EXISTS idx_sales_log_logged_at ON sales_log (logged_at);
CREATE INDEX IF NOT EXISTS idx_sales_log_updated_at ON sales_log (updated_at);
CREATE INDEX IF NOT EXISTS idx_sales_log_item_logged ON sales_log (item_id, logged_at);
CREATE INDEX IF NOT EXISTS idx_sales_log_upc_snapshot ON sales_log (upc, snapshot_id);

CREATE TABLE IF NOT EXISTS reconciliations (
  id TEXT PRIMARY KEY,
  generated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  date_from TEXT,
  date_to TEXT,
  period_days REAL,
  rows TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_reconciliations_generated ON reconciliations (generated_at);
CREATE INDEX IF NOT EXISTS idx_reconciliations_updated ON reconciliations (updated_at);
