-- Additive, repeatable definitions for fresh and existing v3 stores.
CREATE TABLE IF NOT EXISTS item_images (
  item_id INTEGER PRIMARY KEY REFERENCES items,
  revision TEXT NOT NULL,
  webp BLOB NOT NULL CHECK(length(webp)<=1500000)
) STRICT;
CREATE TABLE IF NOT EXISTS shelf_items (
  location_id TEXT REFERENCES locations,
  item_id INTEGER REFERENCES items,
  PRIMARY KEY(location_id,item_id)
) STRICT;
CREATE INDEX IF NOT EXISTS shelf_by_product ON shelf_items(item_id);
CREATE TABLE IF NOT EXISTS order_notes (
  order_id INTEGER PRIMARY KEY REFERENCES purchase_orders,
  reason TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS inventory_operations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE IF NOT EXISTS print_queue (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites,
  item_id INTEGER REFERENCES items,
  label_data TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',
  copies INTEGER NOT NULL DEFAULT 1 CHECK(copies BETWEEN 1 AND 100),
  requested_by TEXT,
  enqueued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  claimed_by TEXT, claimed_at TEXT, printed_at TEXT, failed_at TEXT, error_msg TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS print_queue_by_site ON print_queue(site_id,deleted_at,enqueued_at,id);
-- Already covered by supplier_items_by_item in schema.sql.
DROP INDEX IF EXISTS offers_by_item;
CREATE INDEX IF NOT EXISTS count_history_by_item ON count_entries(item_id,counted_at DESC);
CREATE INDEX IF NOT EXISTS movements_by_time ON stock_movements(posted_at);
-- UNIQUE(invoice_id,line_number) provides the ordered lookup.
DROP INDEX IF EXISTS invoice_history;
CREATE VIEW IF NOT EXISTS counted_stock AS
  SELECT e.*,row_number() OVER(PARTITION BY e.item_id ORDER BY e.counted_at DESC,e.id DESC) AS position
  FROM count_entries e JOIN count_sessions s ON s.id=e.session_id
  WHERE s.finalized_at IS NOT NULL AND e.counted_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS invoice_dates (
  invoice_id INTEGER PRIMARY KEY REFERENCES supplier_invoices,
  issued_on TEXT NOT NULL
) STRICT;
