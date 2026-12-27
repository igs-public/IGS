'use strict';

// Runs inside the command transaction. Corrections never edit original counters.
function resolve(db,b,actor,check) {
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args).lastInsertRowid;
  check(typeof b.reason==='string' && b.reason.trim() && b.reason.length<=300,'Explain the decision');
  check(['invoice','pos'].includes(b.kind) && Number.isSafeInteger(b.id),'Choose a review line');
  const invoice=b.kind==='invoice';
  const row=invoice
    ? one(`SELECT l.*,s.supplier_id,s.delivery_date FROM supplier_invoice_lines l
        JOIN supplier_invoices s ON s.id=l.invoice_id WHERE l.id=? AND l.review_reason IS NOT NULL`,b.id)
    : one(`SELECT p.*,c.measure,c.pos_code,r.report_date FROM pos_changes p
        JOIN pos_counters c ON c.id=p.counter_id JOIN pos_reports r ON r.id=p.report_id
        WHERE p.id=? AND p.status IN ('review','unmatched','new_code','reset')`,b.id);
  check(row,'Line already resolved or unavailable',409);
  const id=run(`INSERT INTO review_decisions(actor_id,invoice_line_id,pos_change_id,outcome,reason)
    VALUES (?,?,?,?,?)`,actor,invoice?b.id:null,invoice?null:b.id,b.outcome,b.reason);
  if(b.outcome==='acknowledge') {
    // e.g. a financial credit, reset, or stock already covered by a count.
    if(!invoice) run("UPDATE pos_changes SET status='acknowledged' WHERE id=?",b.id);
  } else if(invoice) {
    const quantity=b.quantity;
    check(Number.isSafeInteger(quantity) && quantity>0 && quantity<=1e12 && row.purchase_quantity!==0,'Enter actual stock units');
    let receiptLine;
    if(b.outcome==='post')check(!one('SELECT 1 FROM count_entries WHERE item_id=? AND date(counted_at)>=?',row.item_id,row.delivery_date),
      'A later count may include this delivery. Reconcile it against the count first.',409);
    if(b.outcome==='match') {
      const available=one(`SELECT l.quantity-coalesce(sum(m.quantity),0) AS n FROM goods_receipt_lines l
        JOIN goods_receipts g ON g.id=l.receipt_id LEFT JOIN invoice_receipt_matches m ON m.receipt_line_id=l.id
        WHERE g.supplier_id=? AND l.item_id=? AND l.id=? GROUP BY l.id`,row.supplier_id,row.item_id,b.receipt);
      check(row.purchase_quantity>0 && available?.n>=quantity,'Receipt is unavailable or fully matched');
      receiptLine=b.receipt;
    } else {
      check(b.outcome==='post','Confirm physical delivery or return');
      const signed=row.purchase_quantity<0?-quantity:quantity;
      check(!one(`SELECT 1 FROM outstanding_orders WHERE supplier_id=? AND item_id=? AND outstanding_quantity>0`,
        row.supplier_id,row.item_id),'Receive against the open order first');
      check(!one(`SELECT 1 FROM goods_receipt_lines l JOIN goods_receipts g ON g.id=l.receipt_id
        WHERE g.supplier_id=? AND l.item_id=? AND l.quantity>coalesce(
        (SELECT sum(quantity) FROM invoice_receipt_matches WHERE receipt_line_id=l.id),0)`,
        row.supplier_id,row.item_id),'Match the existing delivery first');
      const receipt=run('INSERT INTO goods_receipts(supplier_id,reference,received_date,actor_id) VALUES (?,?,?,?)',
        row.supplier_id,'review/'+id,row.delivery_date,actor);
      receiptLine=run('INSERT INTO goods_receipt_lines(receipt_id,item_id,quantity) VALUES (?,?,?)',receipt,row.item_id,signed);
      run('INSERT INTO stock_movements(item_id,quantity_change,receipt_line_id) VALUES (?,?,?)',row.item_id,signed,receiptLine);
    }
    run('INSERT INTO invoice_receipt_matches VALUES (?,?,?)',b.id,receiptLine,row.purchase_quantity<0?-quantity:quantity);
  } else {
    const mapping=one('SELECT * FROM pos_codes WHERE pos_code=? AND measure=?',row.pos_code.replace(/^0+/,''),row.measure);
    check(mapping,'Map this POS code first');
    if(mapping.group_id) {
      check(b.outcome==='group' && row.quantity_change>0,'Use group allocation for this code');
      run("UPDATE pos_changes SET status='group' WHERE id=?",b.id);
    } else {
      const quantity=row.measure==='lb'?row.weight_change_milli_lb:row.quantity_change*mapping.multiplier;
      check(b.outcome==='post' && quantity>0 && Number.isSafeInteger(quantity),'Verify counter reset before adjusting stock separately');
      check(!one(`SELECT 1 FROM count_entries WHERE item_id=? AND date(counted_at)>=
        coalesce((SELECT max(report_date) FROM pos_reports WHERE report_date<?),?)`,mapping.item_id,row.report_date,row.report_date),
        'A physical count covers this interval. Reconcile before adjusting stock.',409);
      check(quantity===b.quantity,'Enter the exact stock quantity for this mapped sale');
      run('INSERT INTO stock_movements(item_id,quantity_change,pos_change_id) VALUES (?,?,?)',mapping.item_id,-quantity,b.id);
      run("UPDATE pos_changes SET status='posted' WHERE id=?",b.id);
    }
  }
  if(invoice) run('UPDATE supplier_invoice_lines SET review_reason=NULL WHERE id=?',b.id);
  return {id};
}
module.exports={resolve};
