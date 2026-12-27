'use strict';

function createLedger(db) {
  const statements = new Map();
  function sql(text) {
    if (!statements.has(text)) statements.set(text, db.prepare(text));
    return statements.get(text);
  }

  function addItem(name, unit, barcode) {
    const id = sql('INSERT INTO items(name,stock_unit) VALUES (?,?)').run(name, unit).lastInsertRowid;
    sql('INSERT INTO item_barcodes VALUES (?,?)').run(barcode, id);
    return id;
  }

  function lookup(barcode) {
    return sql('SELECT item_id FROM item_barcodes WHERE barcode=?').get(barcode)?.item_id;
  }

  function invoice(file, id, actor) {
    const supplier = file.supplier;
    sql('INSERT INTO supplier_invoices VALUES (?,?,?,?)').run(id, supplier, file.number, file.date);
    if(file.invoiceDate)sql('INSERT INTO invoice_dates VALUES (?,?)').run(id,file.invoiceDate);
    let receipt;
    if(Object.keys(file.matches??{}).some(key=>!/^([1-9]\d*)$/.test(key)||Number(key)>file.rows.length)) {
      throw new Error('Unknown invoice line');
    }
    for (const [index, r] of file.rows.entries()) {
      const item = r.itemId ?? lookup(r.barcode) ?? addItem(r.name, 'each', r.barcode);
      const offer = sql(`SELECT * FROM supplier_items WHERE supplier_id=? AND supplier_sku=? AND item_id=?`)
        .get(supplier,r.sku,item);
      const conflict = sql('SELECT 1 FROM supplier_items WHERE supplier_id=? AND supplier_sku=? AND item_id<>?')
        .get(supplier,r.sku,item);
      const pack = offer?.units_per_case ?? r.pack;
      let review = r.review ?? null;
      if (conflict && !offer) review = [review,'supplier SKU conflict'].filter(Boolean).join(', ');
      if (offer && pack !== r.pack) review = [review,'case size changed'].filter(Boolean).join(', ');
      if (!review && !offer) {
        sql('INSERT INTO supplier_items(supplier_id,supplier_sku,item_id,units_per_case) VALUES (?,?,?,?)')
          .run(supplier,r.sku,item,pack);
      }
      const unit = sql('SELECT stock_unit FROM items WHERE id=?').get(item).stock_unit;
      if (unit==='lb') review='confirm measured weight';
      if (r.quantity<0) review='confirm physical return';
      if (sql('SELECT 1 FROM count_entries WHERE item_id=? AND counted_at IS NOT NULL AND date(counted_at)>=?').get(item,file.date)) {
        review='count overlaps delivery date';
      }
      if (sql('SELECT 1 FROM outstanding_orders WHERE supplier_id=? AND item_id=? AND outstanding_quantity>0').get(supplier,item)
          && !file.matches?.[index+1]) review='receive against open purchase order';
      const units = r.quantity * pack;
      if (!Number.isSafeInteger(units)) throw new Error('Quantity overflow');
      const match = file.matches?.[index + 1];
      if (match && (!Number.isSafeInteger(match)||match<1)) throw new Error('Invalid receipt reference');
      if (units && !review && !match && !file.receive) review = 'awaiting receipt';
      if (units && !review && !match && sql(`SELECT 1 FROM goods_receipt_lines l
          JOIN goods_receipts g ON g.id=l.receipt_id WHERE g.supplier_id=? AND l.item_id=?
          AND l.quantity>coalesce((SELECT sum(quantity) FROM invoice_receipt_matches WHERE receipt_line_id=l.id),0)`)
        .get(supplier,item)) review = 'match existing delivery';
      const line = sql(`INSERT INTO supplier_invoice_lines
        (invoice_id,line_number,item_id,supplier_sku,barcode,purchase_quantity,units_per_case,
          cost_per_case_10000ths,extended_cost_cents,review_reason)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id,index+1,item,r.sku,r.barcode,r.quantity,r.pack,r.cost,r.extended,review).lastInsertRowid;
      if (!units || review) continue;
      let receiptLine;
      if (match) {
        const available = sql(`SELECT l.quantity-coalesce(sum(m.quantity),0) AS available
          FROM goods_receipt_lines l JOIN goods_receipts g ON g.id=l.receipt_id
          LEFT JOIN invoice_receipt_matches m ON m.receipt_line_id=l.id
          WHERE g.supplier_id=? AND l.item_id=? AND l.id=? GROUP BY l.id`).get(supplier,item,match);
        if (!available || units<=0 || available.available<units) throw new Error('Receipt mismatch');
        receiptLine = match;
      } else {
        receipt ??= sql(`INSERT INTO goods_receipts(supplier_id,reference,received_date,actor_id)
          VALUES (?,?,?,?)`).run(supplier,'invoice/'+file.date+'/'+file.number,file.date,actor).lastInsertRowid;
        receiptLine = sql('INSERT INTO goods_receipt_lines(receipt_id,item_id,quantity) VALUES (?,?,?)')
          .run(receipt,item,units).lastInsertRowid;
        sql('INSERT INTO stock_movements(item_id,quantity_change,receipt_line_id) VALUES (?,?,?)')
          .run(item,units,receiptLine);
      }
      sql('INSERT INTO invoice_receipt_matches VALUES (?,?,?)').run(line,receiptLine,units);
    }
  }

  function report(file, id) {
    const previous = sql('SELECT max(report_date) AS date FROM pos_reports').get().date;
    if (previous && file.date <= previous) throw new Error('Report date already posted or out of order');
    sql('INSERT INTO pos_reports VALUES (?,?)').run(id, file.date);
    const seen = new Set();
    for (const r of file.rows) {
      const key = r.code + '/' + r.measure;
      if (seen.has(key)) throw new Error('Duplicate register counter');
      seen.add(key);
      const old = sql('SELECT * FROM pos_counters WHERE pos_code=? AND measure=?').get(r.code, r.measure);
      const units = r.quantity - (old?.quantity ?? 0);
      const weight = r.weight - (old?.weight_milli_lb ?? 0);
      const revenue = r.revenue - (old?.revenue_cents ?? 0);
      if (old && !units && !weight && !revenue) continue;
      const counter = sql(`INSERT INTO pos_counters(first_report_id,pos_code,measure,quantity,weight_milli_lb,revenue_cents)
        VALUES (?,?,?,?,?,?) ON CONFLICT(pos_code,measure) DO UPDATE SET
        quantity=excluded.quantity,weight_milli_lb=excluded.weight_milli_lb,revenue_cents=excluded.revenue_cents
        RETURNING id`).get(id, r.code, r.measure, r.quantity, r.weight, r.revenue).id;
      if (!previous || (!units && !weight && !revenue)) continue;
      // Register exports pad numeric product codes to 20 digits. Short PLUs
      // require explicit mappings. Never truncate a product's final digit.
      const digits = r.code.replace(/^0+/, '');
      const scale = r.measure === 'lb';
      const mapping = sql('SELECT * FROM pos_codes WHERE pos_code=? AND measure=?').get(digits,r.measure);
      const candidates = new Set();
      if (!mapping && !scale && digits.length >= 8) {
        for (const length of [8,12,13,14,20]) {
          if (digits.length>length) continue;
          const found=lookup(digits.padStart(length,'0'));
          if(found) candidates.add(found);
        }
      }
      const item = mapping ? mapping.item_id : candidates.size===1 ? [...candidates][0] : null;
      const amount = scale ? weight : units * (mapping?.multiplier ?? 1);
      if (!Number.isSafeInteger(amount)) throw new Error('Quantity overflow');
      let status = 'posted';
      if (!old) status = 'new_code';
      else if (units < 0 || weight < 0) status = 'reset';
      else if (!amount || revenue < 0) status = 'review';
      else if (mapping?.group_id) status = 'group';
      else if (!item) status = 'unmatched';
      else if (!scale && sql("SELECT stock_unit FROM items WHERE id=?").get(item).stock_unit==='lb') status='review';
      else if (sql('SELECT 1 FROM count_entries WHERE item_id=? AND counted_at IS NOT NULL AND date(counted_at)>=?').get(item,previous)) status='review';
      else if (sql('SELECT 1 FROM supplier_invoice_lines WHERE item_id=? AND review_reason IS NOT NULL LIMIT 1').get(item)) {
        status = 'review';
      }
      const change = sql(`INSERT INTO pos_changes
        (report_id,counter_id,quantity_change,weight_change_milli_lb,revenue_change_cents,status)
        VALUES (?,?,?,?,?,?)`).run(id, counter, units, weight, revenue, status).lastInsertRowid;
      if (status === 'posted') {
        sql('INSERT INTO stock_movements(item_id,quantity_change,pos_change_id) VALUES (?,?,?)')
          .run(item, -amount, change);
      }
    }
  }

  function post(file, actor = null, preview = false) {
    if (sql('SELECT 1 FROM import_batches WHERE file_hash=?').get(file.hash)) return false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const id = sql('INSERT INTO import_batches(file_hash,filename,business_date,source_rows,actor_id) VALUES (?,?,?,?,?)')
        .run(file.hash, file.name, file.date, file.rows.length, actor).lastInsertRowid;
      require('./lots').postWithLots(db,()=>{
        if (file.kind === 'invoice') invoice(file, id, actor);
        else if (file.kind === 'pos') report(file, id);
        else throw new Error('Unknown document type');
      });
      const summary = file.kind === 'invoice'
        ? sql(`SELECT coalesce(review_reason,'accepted') AS status,count(*) AS lines FROM supplier_invoice_lines
          WHERE invoice_id=? GROUP BY review_reason`).all(id)
        : sql('SELECT status,count(*) AS lines FROM pos_changes WHERE report_id=? GROUP BY status').all(id);
      db.exec(preview ? 'ROLLBACK' : 'COMMIT');
      return { id, summary };
    } catch (error) {
      // SQLite can roll back automatically on storage errors. Preserve the original failure.
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
  }
  // Undo later changes, including signed resets. Missing codes carry forward.
  function countersAt(date) {
    const report = sql('SELECT id FROM pos_reports WHERE report_date=?').get(date);
    if (!report) throw new Error('Unknown report');
    return sql(`WITH later AS (
      SELECT counter_id, sum(quantity_change) AS units,
        sum(weight_change_milli_lb) AS weight, sum(revenue_change_cents) AS revenue
      FROM pos_changes WHERE report_id > ? GROUP BY counter_id
    )
    SELECT c.pos_code AS code, c.measure, c.quantity - coalesce(l.units,0) AS quantity,
      c.weight_milli_lb - coalesce(l.weight,0) AS weight,
      c.revenue_cents - coalesce(l.revenue,0) AS revenue
    FROM pos_counters c LEFT JOIN later l ON l.counter_id=c.id
    WHERE c.first_report_id <= ?`).all(report.id,report.id);
  }
  return { db, post, countersAt };
}

module.exports = { createLedger };
