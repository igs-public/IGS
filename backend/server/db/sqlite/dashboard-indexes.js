'use strict';

// Additive, idempotent indexes for Dashboard aggregate queries.
const DASHBOARD_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_dashboard_lots_expiry
    ON inventory_lots(site_id, expiry_date)
    WHERE deleted_at IS NULL AND COALESCE(remaining,quantity,0)>0
      AND expiry_date IS NOT NULL AND expiry_date<>''`,
  `CREATE INDEX IF NOT EXISTS idx_dashboard_usage
    ON inventory_events(site_id, datetime(created_at))
    WHERE deleted_at IS NULL AND type='consumption'`,
  `CREATE INDEX IF NOT EXISTS idx_dashboard_pos_usage
    ON inventory_events(site_id, datetime(created_at))
    WHERE deleted_at IS NULL AND type='plu_out'`,
  `CREATE INDEX IF NOT EXISTS idx_dashboard_receipts
    ON inventory_events(site_id, datetime(created_at))
    WHERE deleted_at IS NULL AND type IN ('batch_in','stock_in','invoice_in','receive','transfer_in')`,
  `CREATE INDEX IF NOT EXISTS idx_dashboard_discards
    ON inventory_events(site_id, datetime(created_at))
    WHERE deleted_at IS NULL AND type='discard'`,
  `CREATE INDEX IF NOT EXISTS idx_dashboard_pos_imports
    ON pos_imports(site_id, imported_at DESC)
    WHERE deleted_at IS NULL`,
];

function ensureDashboardIndexes(pool) {
  pool.transaction(() => {
    // This supported the removed batch-details list and costs writes on every lot.
    pool.exec('DROP INDEX IF EXISTS idx_dashboard_lots_fefo');
    for (const sql of DASHBOARD_INDEXES) pool.exec(sql);
  });
}

module.exports = { ensureDashboardIndexes };
