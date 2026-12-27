-- Fresh single-store baseline. The API selects this schema only for a new v3 database.
PRAGMA application_id = 1229411123;
PRAGMA user_version = 3;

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

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  site_id TEXT REFERENCES sites(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT,
  label TEXT,
  zone TEXT,
  x REAL,
  y REAL,
  width REAL,
  height REAL,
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

CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  department_id TEXT REFERENCES departments,
  target_quantity INTEGER CHECK(target_quantity>=0),
  stock_unit TEXT NOT NULL CHECK (stock_unit IN ('each','pack','lb'))
) STRICT;

CREATE TABLE item_barcodes (
  barcode TEXT PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items
) STRICT;

CREATE TABLE import_batches (
  id INTEGER PRIMARY KEY,
  file_hash TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  business_date TEXT NOT NULL,
  actor_id INTEGER REFERENCES users,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source_rows INTEGER NOT NULL CHECK(source_rows > 0)
) STRICT;

CREATE TABLE supplier_invoices (
  id INTEGER PRIMARY KEY REFERENCES import_batches,
  supplier_id TEXT NOT NULL REFERENCES suppliers,
  invoice_number TEXT NOT NULL,
  delivery_date TEXT NOT NULL,
  UNIQUE(supplier_id,invoice_number,delivery_date)
) STRICT;

CREATE TABLE supplier_invoice_lines (
  id INTEGER PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES supplier_invoices,
  line_number INTEGER NOT NULL,
  item_id INTEGER NOT NULL REFERENCES items,
  supplier_sku TEXT NOT NULL,
  barcode TEXT NOT NULL,
  purchase_quantity INTEGER NOT NULL,
  units_per_case INTEGER NOT NULL CHECK(units_per_case > 0),
  cost_per_case_10000ths INTEGER NOT NULL,
  extended_cost_cents INTEGER NOT NULL,
  review_reason TEXT,
  UNIQUE(invoice_id,line_number)
) STRICT;

CREATE TABLE pos_reports (
  id INTEGER PRIMARY KEY REFERENCES import_batches,
  report_date TEXT NOT NULL UNIQUE
) STRICT;

CREATE INDEX invoice_review_by_item ON supplier_invoice_lines(item_id) WHERE review_reason IS NOT NULL;

-- One cumulative counter per register code and measurement type.
CREATE TABLE pos_counters (
  id INTEGER PRIMARY KEY,
  first_report_id INTEGER NOT NULL REFERENCES pos_reports,
  pos_code TEXT NOT NULL,
  measure TEXT NOT NULL CHECK(measure IN ('each','lb')),
  quantity INTEGER NOT NULL CHECK(quantity >= 0),
  weight_milli_lb INTEGER NOT NULL CHECK(weight_milli_lb >= 0),
  revenue_cents INTEGER NOT NULL,
  UNIQUE(pos_code,measure)
) STRICT;

-- Counter changes are source evidence. Only movements change inventory.
CREATE TABLE pos_changes (
  id INTEGER PRIMARY KEY,
  report_id INTEGER NOT NULL REFERENCES pos_reports,
  counter_id INTEGER NOT NULL REFERENCES pos_counters,
  quantity_change INTEGER NOT NULL,
  weight_change_milli_lb INTEGER NOT NULL,
  revenue_change_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('posted','unmatched','group','reset','new_code','review','allocated','acknowledged')),
  CHECK(quantity_change <> 0 OR weight_change_milli_lb <> 0 OR revenue_change_cents <> 0),
  UNIQUE(report_id,counter_id)
) STRICT;

-- Signed quantities use whole items or thousandths of a pound.
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items,
  quantity_change INTEGER NOT NULL CHECK(quantity_change <> 0),
  receipt_line_id INTEGER UNIQUE REFERENCES goods_receipt_lines,
  allocation_id INTEGER UNIQUE REFERENCES pos_sale_allocations,
  count_entry_id INTEGER UNIQUE REFERENCES count_entries,
  adjustment_id INTEGER UNIQUE REFERENCES stock_adjustments,
  posted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  pos_change_id INTEGER UNIQUE REFERENCES pos_changes,
  CHECK((receipt_line_id IS NOT NULL)+(allocation_id IS NOT NULL)+(count_entry_id IS NOT NULL)
        +(adjustment_id IS NOT NULL)+(pos_change_id IS NOT NULL)=1)
) STRICT;
CREATE INDEX stock_movements_by_item ON stock_movements(item_id);
CREATE VIEW stock_balances AS
  SELECT item_id, sum(quantity_change) AS on_hand_quantity, max(id) AS revision
  FROM stock_movements GROUP BY item_id;

-- Package conversions are copied to posted lines. A pound is 1,000 ledger units.
CREATE TABLE item_packages (
  id INTEGER PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES items,
  name TEXT NOT NULL,
  stock_units INTEGER NOT NULL CHECK(stock_units>0),
  UNIQUE(item_id,name)
) STRICT;
CREATE TABLE supplier_items (
  id INTEGER PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES suppliers,
  supplier_sku TEXT NOT NULL,
  item_id INTEGER NOT NULL REFERENCES items,
  units_per_case INTEGER NOT NULL CHECK(units_per_case>0),
  UNIQUE(supplier_id,supplier_sku,item_id)
) STRICT;
CREATE TABLE pos_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE pos_group_items (
  group_id INTEGER NOT NULL REFERENCES pos_groups,
  item_id INTEGER NOT NULL REFERENCES items,
  PRIMARY KEY(group_id,item_id)
) STRICT;
CREATE TABLE pos_codes (
  pos_code TEXT NOT NULL,
  measure TEXT NOT NULL CHECK(measure IN ('each','lb')),
  item_id INTEGER REFERENCES items,
  group_id INTEGER REFERENCES pos_groups,
  multiplier INTEGER NOT NULL DEFAULT 1 CHECK(multiplier>0),
  PRIMARY KEY(pos_code,measure),
  CHECK((item_id IS NULL) <> (group_id IS NULL)),
  CHECK(measure='each' OR (multiplier=1 AND group_id IS NULL))
) STRICT;
CREATE TABLE pos_sale_allocations (
  id INTEGER PRIMARY KEY,
  pos_change_id INTEGER NOT NULL REFERENCES pos_changes,
  item_id INTEGER NOT NULL REFERENCES items,
  quantity INTEGER NOT NULL CHECK(quantity>0),
  actor_id INTEGER NOT NULL REFERENCES users,
  count_session_id INTEGER REFERENCES count_sessions,
  UNIQUE(pos_change_id,item_id)
) STRICT;
CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES suppliers,
  status TEXT NOT NULL CHECK(status IN ('draft','placed','partial','received','cancelled')),
  due_date TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE purchase_order_lines (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES purchase_orders,
  item_id INTEGER NOT NULL REFERENCES items,
  item_name TEXT NOT NULL,
  supplier_sku TEXT NOT NULL,
  units_per_case INTEGER NOT NULL CHECK(units_per_case>0),
  cases_ordered INTEGER NOT NULL CHECK(cases_ordered>=0),
  loose_units INTEGER NOT NULL DEFAULT 0 CHECK(loose_units>=0),
  ordered_quantity INTEGER GENERATED ALWAYS AS (cases_ordered*units_per_case+loose_units) STORED,
  stock_revision INTEGER NOT NULL,
  pending_quantity INTEGER NOT NULL,
  CHECK(ordered_quantity>0),
  UNIQUE(order_id,item_id)
) STRICT;
CREATE TABLE goods_receipts (
  id INTEGER PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES suppliers,
  reference TEXT NOT NULL,
  received_date TEXT NOT NULL,
  actor_id INTEGER REFERENCES users,
  UNIQUE(supplier_id,reference)
) STRICT;
CREATE TABLE goods_receipt_lines (
  id INTEGER PRIMARY KEY,
  receipt_id INTEGER NOT NULL REFERENCES goods_receipts,
  item_id INTEGER NOT NULL REFERENCES items,
  order_line_id INTEGER REFERENCES purchase_order_lines,
  quantity INTEGER NOT NULL CHECK(quantity<>0)
) STRICT;
CREATE INDEX receipt_order_line ON goods_receipt_lines(order_line_id);
CREATE TABLE invoice_receipt_matches (
  invoice_line_id INTEGER NOT NULL REFERENCES supplier_invoice_lines,
  receipt_line_id INTEGER NOT NULL REFERENCES goods_receipt_lines,
  quantity INTEGER NOT NULL CHECK(quantity<>0),
  PRIMARY KEY(invoice_line_id,receipt_line_id)
) STRICT;
CREATE INDEX matched_receipt ON invoice_receipt_matches(receipt_line_id);
CREATE VIEW outstanding_orders AS
  SELECT l.*,o.supplier_id,o.due_date,l.ordered_quantity-coalesce((
    SELECT sum(quantity) FROM goods_receipt_lines r WHERE r.order_line_id=l.id
  ),0) AS outstanding_quantity
  FROM purchase_order_lines l JOIN purchase_orders o ON o.id=l.order_id
  WHERE o.status IN ('placed','partial');

CREATE TABLE count_templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;
CREATE TABLE count_template_items (
  template_id INTEGER NOT NULL REFERENCES count_templates,
  item_id INTEGER NOT NULL REFERENCES items,
  PRIMARY KEY(template_id,item_id)
) STRICT;
CREATE TABLE count_sessions (
  id INTEGER PRIMARY KEY,
  template_id INTEGER REFERENCES count_templates,
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finalized_at TEXT,
  actor_id INTEGER NOT NULL REFERENCES users
) STRICT;
CREATE TABLE count_entries (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES count_sessions,
  item_id INTEGER NOT NULL REFERENCES items,
  observed_quantity INTEGER CHECK(observed_quantity>=0),
  expected_quantity INTEGER NOT NULL,
  baseline_revision INTEGER NOT NULL,
  counted_at TEXT,
  UNIQUE(session_id,item_id)
) STRICT;
CREATE TABLE count_observations (
  entry_id INTEGER NOT NULL REFERENCES count_entries,
  location_name TEXT NOT NULL COLLATE NOCASE,
  quantity INTEGER NOT NULL CHECK(quantity>=0),
  PRIMARY KEY(entry_id,location_name)
) STRICT;
CREATE TABLE stock_adjustments (
  id INTEGER PRIMARY KEY,
  reason TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users
) STRICT;
CREATE TABLE operation_receipts (
  operation_id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES users,
  payload_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TRIGGER immutable_movement_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT,'Reverse the movement instead'); END;
CREATE TRIGGER immutable_movement_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT,'Reverse the movement instead'); END;
CREATE INDEX supplier_items_by_item ON supplier_items(item_id);
CREATE INDEX count_entries_by_item ON count_entries(item_id,session_id);
CREATE INDEX changes_by_status ON pos_changes(status,report_id);
CREATE INDEX movement_receipts ON goods_receipt_lines(item_id,receipt_id);
CREATE TABLE review_decisions (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES users,
  invoice_line_id INTEGER UNIQUE REFERENCES supplier_invoice_lines,
  pos_change_id INTEGER UNIQUE REFERENCES pos_changes,
  outcome TEXT NOT NULL,
  reason TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((invoice_line_id IS NULL) <> (pos_change_id IS NULL))
) STRICT;

CREATE TABLE stock_lots (
  id INTEGER PRIMARY KEY,
  receipt_line_id INTEGER NOT NULL UNIQUE REFERENCES goods_receipt_lines,
  item_id INTEGER NOT NULL REFERENCES items,
  received_quantity INTEGER NOT NULL CHECK(received_quantity>0),
  remaining_quantity INTEGER NOT NULL CHECK(remaining_quantity BETWEEN 0 AND received_quantity),
  expiry_date TEXT NOT NULL,
  received_date TEXT NOT NULL
) STRICT;
CREATE INDEX lots_by_expiry ON stock_lots(item_id,expiry_date,received_date,id) WHERE remaining_quantity>0;
CREATE TABLE lot_allocations (
  movement_id INTEGER NOT NULL REFERENCES stock_movements,
  lot_id INTEGER NOT NULL REFERENCES stock_lots,
  quantity INTEGER NOT NULL CHECK(quantity>0),
  PRIMARY KEY(movement_id,lot_id)
) STRICT;
CREATE INDEX changes_by_counter ON pos_changes(counter_id,report_id);
CREATE INDEX receipt_product ON goods_receipt_lines(item_id,order_line_id);
