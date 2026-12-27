# IGS database v3

Regenerate with `node backend/server/scripts/document-v3.js`. See [storage rules](V3-STORAGE.md) for units and source retention.

Arrows point from each referencing table to its parent. Tables without references appear in the dictionary below.

```mermaid
flowchart LR
  activity_log -->|user_id| users
  api_tokens -->|user_id| users
  api_tokens -->|site_id| sites
  app_logs -->|user_id| users
  count_entries -->|item_id| items
  count_entries -->|session_id| count_sessions
  count_observations -->|entry_id| count_entries
  count_sessions -->|actor_id| users
  count_sessions -->|template_id| count_templates
  count_template_items -->|item_id| items
  count_template_items -->|template_id| count_templates
  departments -->|parent_id| departments
  goods_receipt_lines -->|order_line_id| purchase_order_lines
  goods_receipt_lines -->|item_id| items
  goods_receipt_lines -->|receipt_id| goods_receipts
  goods_receipts -->|actor_id| users
  goods_receipts -->|supplier_id| suppliers
  import_batches -->|actor_id| users
  invoice_dates -->|invoice_id| supplier_invoices
  invoice_receipt_matches -->|receipt_line_id| goods_receipt_lines
  invoice_receipt_matches -->|invoice_line_id| supplier_invoice_lines
  item_barcodes -->|item_id| items
  item_images -->|item_id| items
  item_packages -->|item_id| items
  items -->|department_id| departments
  locations -->|site_id| sites
  lot_allocations -->|lot_id| stock_lots
  lot_allocations -->|movement_id| stock_movements
  operation_receipts -->|actor_id| users
  order_notes -->|order_id| purchase_orders
  pos_changes -->|counter_id| pos_counters
  pos_changes -->|report_id| pos_reports
  pos_codes -->|group_id| pos_groups
  pos_codes -->|item_id| items
  pos_counters -->|first_report_id| pos_reports
  pos_group_items -->|item_id| items
  pos_group_items -->|group_id| pos_groups
  pos_reports -->|id| import_batches
  pos_sale_allocations -->|count_session_id| count_sessions
  pos_sale_allocations -->|actor_id| users
  pos_sale_allocations -->|item_id| items
  pos_sale_allocations -->|pos_change_id| pos_changes
  print_queue -->|item_id| items
  print_queue -->|site_id| sites
  purchase_order_lines -->|item_id| items
  purchase_order_lines -->|order_id| purchase_orders
  purchase_orders -->|actor_id| users
  purchase_orders -->|supplier_id| suppliers
  review_decisions -->|pos_change_id| pos_changes
  review_decisions -->|invoice_line_id| supplier_invoice_lines
  review_decisions -->|actor_id| users
  shelf_items -->|item_id| items
  shelf_items -->|location_id| locations
  sites -->|company_id| companies
  stock_adjustments -->|actor_id| users
  stock_lots -->|item_id| items
  stock_lots -->|receipt_line_id| goods_receipt_lines
  stock_movements -->|pos_change_id| pos_changes
  stock_movements -->|adjustment_id| stock_adjustments
  stock_movements -->|count_entry_id| count_entries
  stock_movements -->|allocation_id| pos_sale_allocations
  stock_movements -->|receipt_line_id| goods_receipt_lines
  stock_movements -->|item_id| items
  supplier_invoice_lines -->|item_id| items
  supplier_invoice_lines -->|invoice_id| supplier_invoices
  supplier_invoices -->|supplier_id| suppliers
  supplier_invoices -->|id| import_batches
  supplier_items -->|item_id| items
  supplier_items -->|supplier_id| suppliers
```

### activity_log (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| action | TEXT |  |
| entity_type | TEXT |  |
| entity_id | TEXT |  |
| user_id | INTEGER | → users.id |
| detail | TEXT |  |
| created_at | TEXT |  |

### api_tokens (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| name | TEXT |  |
| token_hash | TEXT |  |
| permissions | TEXT |  |
| site_id | TEXT | → sites.id |
| user_id | INTEGER | → users.id |
| last_used_at | TEXT |  |
| expires_at | TEXT |  |
| created_at | TEXT |  |
| revoked_at | TEXT |  |

### app_logs (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| scope | TEXT |  |
| level | TEXT |  |
| message | TEXT |  |
| detail | TEXT |  |
| user_agent | TEXT |  |
| ip | TEXT |  |
| user_id | INTEGER | → users.id |
| page | TEXT |  |
| action | TEXT |  |
| request_id | TEXT |  |
| created_at | TEXT |  |

### branding_assets (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| mime_type | TEXT |  |
| data_base64 | TEXT |  |
| updated_at | TEXT |  |

### companies (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| name | TEXT |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### count_entries (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| session_id | INTEGER | → count_sessions |
| item_id | INTEGER | → items |
| observed_quantity | INTEGER |  |
| expected_quantity | INTEGER |  |
| baseline_revision | INTEGER |  |
| counted_at | TEXT |  |

### count_observations (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| entry_id | INTEGER | PK 1, → count_entries |
| location_name | TEXT | PK 2 |
| quantity | INTEGER |  |

### count_sessions (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| template_id | INTEGER | → count_templates |
| started_at | TEXT |  |
| finalized_at | TEXT |  |
| actor_id | INTEGER | → users |

### count_template_items (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| template_id | INTEGER | PK 1, → count_templates |
| item_id | INTEGER | PK 2, → items |

### count_templates (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| name | TEXT |  |

### departments (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| code | TEXT |  |
| name | TEXT |  |
| parent_id | TEXT | → departments.id |
| active | INTEGER |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### goods_receipt_lines (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| receipt_id | INTEGER | → goods_receipts |
| item_id | INTEGER | → items |
| order_line_id | INTEGER | → purchase_order_lines |
| quantity | INTEGER |  |

### goods_receipts (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| supplier_id | TEXT | → suppliers |
| reference | TEXT |  |
| received_date | TEXT |  |
| actor_id | INTEGER | → users |

### import_batches (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| file_hash | TEXT |  |
| filename | TEXT |  |
| business_date | TEXT |  |
| actor_id | INTEGER | → users |
| imported_at | TEXT |  |
| source_rows | INTEGER |  |

### inventory_operations (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| user_id | TEXT |  |
| payload_hash | TEXT |  |
| result | TEXT |  |
| created_at | TEXT |  |

### invoice_dates (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| invoice_id | INTEGER | PK 1, → supplier_invoices |
| issued_on | TEXT |  |

### invoice_receipt_matches (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| invoice_line_id | INTEGER | PK 1, → supplier_invoice_lines |
| receipt_line_id | INTEGER | PK 2, → goods_receipt_lines |
| quantity | INTEGER |  |

### item_barcodes (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| barcode | TEXT | PK 1 |
| item_id | INTEGER | → items |

### item_images (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| item_id | INTEGER | PK 1, → items |
| revision | TEXT |  |
| webp | BLOB |  |

### item_packages (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| item_id | INTEGER | → items |
| name | TEXT |  |
| stock_units | INTEGER |  |

### items (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| name | TEXT |  |
| department_id | TEXT | → departments |
| target_quantity | INTEGER |  |
| stock_unit | TEXT |  |

### locations (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| site_id | TEXT | → sites.id |
| name | TEXT |  |
| description | TEXT |  |
| label | TEXT |  |
| zone | TEXT |  |
| x | REAL |  |
| y | REAL |  |
| width | REAL |  |
| height | REAL |  |
| levels | INTEGER |  |
| barcode | TEXT |  |
| color | TEXT |  |
| notes | TEXT |  |
| active | INTEGER |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### lot_allocations (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| movement_id | INTEGER | PK 1, → stock_movements |
| lot_id | INTEGER | PK 2, → stock_lots |
| quantity | INTEGER |  |

### operation_receipts (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| operation_id | TEXT | PK 1 |
| actor_id | INTEGER | → users |
| payload_hash | TEXT |  |
| result | TEXT |  |
| created_at | TEXT |  |

### order_notes (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| order_id | INTEGER | PK 1, → purchase_orders |
| reason | TEXT |  |

### pos_changes (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| report_id | INTEGER | → pos_reports |
| counter_id | INTEGER | → pos_counters |
| quantity_change | INTEGER |  |
| weight_change_milli_lb | INTEGER |  |
| revenue_change_cents | INTEGER |  |
| status | TEXT |  |

### pos_codes (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| pos_code | TEXT | PK 1 |
| measure | TEXT | PK 2 |
| item_id | INTEGER | → items |
| group_id | INTEGER | → pos_groups |
| multiplier | INTEGER |  |

### pos_counters (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| first_report_id | INTEGER | → pos_reports |
| pos_code | TEXT |  |
| measure | TEXT |  |
| quantity | INTEGER |  |
| weight_milli_lb | INTEGER |  |
| revenue_cents | INTEGER |  |

### pos_group_items (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| group_id | INTEGER | PK 1, → pos_groups |
| item_id | INTEGER | PK 2, → items |

### pos_groups (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| name | TEXT |  |

### pos_reports (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1, → import_batches |
| report_date | TEXT |  |

### pos_sale_allocations (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| pos_change_id | INTEGER | → pos_changes |
| item_id | INTEGER | → items |
| quantity | INTEGER |  |
| actor_id | INTEGER | → users |
| count_session_id | INTEGER | → count_sessions |

### print_queue (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| site_id | TEXT | → sites |
| item_id | INTEGER | → items |
| label_data | TEXT |  |
| status | TEXT |  |
| copies | INTEGER |  |
| requested_by | TEXT |  |
| enqueued_at | TEXT |  |
| claimed_by | TEXT |  |
| claimed_at | TEXT |  |
| printed_at | TEXT |  |
| failed_at | TEXT |  |
| error_msg | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### purchase_order_lines (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| order_id | INTEGER | → purchase_orders |
| item_id | INTEGER | → items |
| item_name | TEXT |  |
| supplier_sku | TEXT |  |
| units_per_case | INTEGER |  |
| cases_ordered | INTEGER |  |
| loose_units | INTEGER |  |
| ordered_quantity | INTEGER | generated |
| stock_revision | INTEGER |  |
| pending_quantity | INTEGER |  |

### purchase_orders (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| supplier_id | TEXT | → suppliers |
| status | TEXT |  |
| due_date | TEXT |  |
| actor_id | INTEGER | → users |
| created_at | TEXT |  |

### review_decisions (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| actor_id | INTEGER | → users |
| invoice_line_id | INTEGER | → supplier_invoice_lines |
| pos_change_id | INTEGER | → pos_changes |
| outcome | TEXT |  |
| reason | TEXT |  |
| recorded_at | TEXT |  |

### session (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| sid | TEXT | PK 1 |
| sess | TEXT |  |
| expire | TEXT |  |

### settings (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| key | TEXT | PK 1 |
| value | TEXT |  |
| updated_at | TEXT |  |

### shelf_items (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| location_id | TEXT | PK 1, → locations |
| item_id | INTEGER | PK 2, → items |

### sites (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| company_id | TEXT | → companies.id |
| name | TEXT |  |
| code | TEXT |  |
| address | TEXT |  |
| active | INTEGER |  |
| is_default | INTEGER |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### stock_adjustments (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| reason | TEXT |  |
| actor_id | INTEGER | → users |

### stock_lots (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| receipt_line_id | INTEGER | → goods_receipt_lines |
| item_id | INTEGER | → items |
| received_quantity | INTEGER |  |
| remaining_quantity | INTEGER |  |
| expiry_date | TEXT |  |
| received_date | TEXT |  |

### stock_movements (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| item_id | INTEGER | → items |
| quantity_change | INTEGER |  |
| receipt_line_id | INTEGER | → goods_receipt_lines |
| allocation_id | INTEGER | → pos_sale_allocations |
| count_entry_id | INTEGER | → count_entries |
| adjustment_id | INTEGER | → stock_adjustments |
| posted_at | TEXT |  |
| pos_change_id | INTEGER | → pos_changes |

### supplier_invoice_lines (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| invoice_id | INTEGER | → supplier_invoices |
| line_number | INTEGER |  |
| item_id | INTEGER | → items |
| supplier_sku | TEXT |  |
| barcode | TEXT |  |
| purchase_quantity | INTEGER |  |
| units_per_case | INTEGER |  |
| cost_per_case_10000ths | INTEGER |  |
| extended_cost_cents | INTEGER |  |
| review_reason | TEXT |  |

### supplier_invoices (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1, → import_batches |
| supplier_id | TEXT | → suppliers |
| invoice_number | TEXT |  |
| delivery_date | TEXT |  |

### supplier_items (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| supplier_id | TEXT | → suppliers |
| supplier_sku | TEXT |  |
| item_id | INTEGER | → items |
| units_per_case | INTEGER |  |

### suppliers (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | TEXT | PK 1 |
| name | TEXT |  |
| contact | TEXT |  |
| email | TEXT |  |
| phone | TEXT |  |
| address | TEXT |  |
| notes | TEXT |  |
| active | INTEGER |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### users (table)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER | PK 1 |
| username | TEXT |  |
| password_hash | TEXT |  |
| display_name | TEXT |  |
| role | TEXT |  |
| permissions | TEXT |  |
| active | INTEGER |  |
| last_login_at | TEXT |  |
| created_at | TEXT |  |
| updated_at | TEXT |  |
| deleted_at | TEXT |  |

### counted_stock (view)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER |  |
| session_id | INTEGER |  |
| item_id | INTEGER |  |
| observed_quantity | INTEGER |  |
| expected_quantity | INTEGER |  |
| baseline_revision | INTEGER |  |
| counted_at | TEXT |  |
| position | expression |  |

### outstanding_orders (view)

| Column | Type | Key or reference |
| --- | --- | --- |
| id | INTEGER |  |
| order_id | INTEGER |  |
| item_id | INTEGER |  |
| item_name | TEXT |  |
| supplier_sku | TEXT |  |
| units_per_case | INTEGER |  |
| cases_ordered | INTEGER |  |
| loose_units | INTEGER |  |
| ordered_quantity | INTEGER |  |
| stock_revision | INTEGER |  |
| pending_quantity | INTEGER |  |
| supplier_id | TEXT |  |
| due_date | TEXT |  |
| outstanding_quantity | expression |  |

### stock_balances (view)

| Column | Type | Key or reference |
| --- | --- | --- |
| item_id | INTEGER |  |
| on_hand_quantity | expression |  |
| revision | expression |  |
