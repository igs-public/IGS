'use strict';
const {validDate}=require('./date');

// Compare the last two finalized physical counts. Only movements recorded between
// their revisions belong here. Exclude count corrections and include known waste.
function countHistory(db){
  const rows=db.prepare(`SELECT c.item_id,c.counted_at,c.observed_quantity,
      p.counted_at previous_at,p.observed_quantity previous_quantity,
      p.observed_quantity-c.observed_quantity+coalesce(sum(CASE WHEN m.receipt_line_id IS NOT NULL
        OR m.adjustment_id IS NOT NULL THEN m.quantity_change ELSE 0 END),0) estimated_use,
      coalesce(sum(CASE WHEN m.pos_change_id IS NOT NULL OR (m.allocation_id IS NOT NULL AND a.count_session_id<>p.session_id) THEN -m.quantity_change ELSE 0 END),0) posted_use
    FROM counted_stock c LEFT JOIN counted_stock p ON p.item_id=c.item_id AND p.position=2
    LEFT JOIN stock_movements m ON m.item_id=c.item_id AND m.id>p.baseline_revision AND m.id<=c.baseline_revision
    LEFT JOIN pos_sale_allocations a ON a.id=m.allocation_id
    WHERE c.position=1
    GROUP BY c.id`).all();
  return new Map(rows.map(row=>[row.item_id,row]));
}
function enrich(db,offers){
  const history=countHistory(db);
  const held=new Set(db.prepare('SELECT DISTINCT item_id FROM supplier_invoice_lines WHERE review_reason IS NOT NULL').all().map(r=>r.item_id));
  const pending=new Map();
  for(const r of db.prepare(`SELECT g.item_id,p.pos_code,sum(c.quantity_change) qty
    FROM pos_changes c JOIN pos_counters k ON k.id=c.counter_id
    JOIN pos_codes p ON p.pos_code=ltrim(k.pos_code,'0') AND p.measure=k.measure
    JOIN pos_group_items g ON g.group_id=p.group_id
    WHERE c.status IN ('group','unmatched') GROUP BY g.item_id,p.pos_code`).all()){
    if(!pending.has(r.item_id))pending.set(r.item_id,[]);
    pending.get(r.item_id).push(r);
  }
  for(const o of offers){
    o.count=history.get(o.item_id);
    o.pendingGroups=pending.get(o.item_id)||[];
    o.warnings=[];
    if(!o.count)o.warnings.push('Never counted');
    else if(Date.now()-Date.parse(o.count.counted_at)>7*86400000)o.warnings.push('Count older than 7 days');
    if(held.has(o.item_id))o.warnings.push('Held invoice');
    if(o.pendingGroups.length)o.warnings.push('Shared sales pending');
    if(o.quantity<0)o.warnings.push('Negative balance');
    o.suggested=o.target_quantity==null||o.warnings.length?null:
      Math.max(0,Math.ceil((o.target_quantity-o.quantity-o.incoming)/o.units_per_case));
  }
}
function analysis(db,query){
  const start=query.start||'0001-01-01',end=query.end||'9999-12-31';
  if(![start,end].every(validDate)||start>end)
    throw Error('Choose a valid date range');
  const rows=db.prepare(`WITH period AS(
      SELECT m.*,a.reason,date(m.posted_at) day FROM stock_movements m LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id
      WHERE date(m.posted_at)<=:end
    )
    SELECT i.id,i.name,i.stock_unit,d.name department,
      sum(CASE WHEN p.day<:start THEN p.quantity_change ELSE 0 END) opening,
      sum(CASE WHEN p.day>=:start AND p.receipt_line_id IS NOT NULL THEN p.quantity_change ELSE 0 END) received,
      sum(CASE WHEN p.day>=:start AND (p.pos_change_id IS NOT NULL OR p.allocation_id IS NOT NULL) THEN -p.quantity_change ELSE 0 END) sold,
      sum(CASE WHEN p.day>=:start AND p.reason LIKE 'Discard: %' THEN -p.quantity_change ELSE 0 END) wasted,
      coalesce(sum(p.quantity_change),0) closing,
      (SELECT min(expiry_date) FROM stock_lots l WHERE l.item_id=i.id AND remaining_quantity>0) expiry
    FROM items i LEFT JOIN period p ON p.item_id=i.id LEFT JOIN departments d ON d.id=i.department_id
    GROUP BY i.id ORDER BY i.name COLLATE NOCASE`).all({start,end});
  return rows.map(r=>({...r,adjusted:r.closing-r.opening-r.received+r.sold+r.wasted}));
}
// Only completed orders belong to paged history. Every open order must
// remain actionable, even when newer orders have filled several pages.
function supplierOrders(db,supplier,requestedPage){
  const pageSize=20;
  const closed="o.status IN ('received','cancelled')";
  const filter='FROM purchase_orders o WHERE o.supplier_id=? AND '+closed;
  const total=db.prepare('SELECT count(*) AS n '+filter).get(supplier).n;
  const pages=Math.ceil(total/pageSize);
  const page=Math.max(0,Math.min(pages-1,Number.parseInt(requestedPage,10)||0));
  const select=`SELECT o.*,n.reason FROM purchase_orders o
    LEFT JOIN order_notes n ON n.order_id=o.id WHERE o.supplier_id=? AND `;
  const open=db.prepare(select+'NOT ('+closed+') ORDER BY o.id DESC').all(supplier);
  const history=db.prepare(select+closed+' ORDER BY o.id DESC LIMIT ? OFFSET ?')
    .all(supplier,pageSize,page*pageSize);
  const orders=[...open,...history];
  const lines=db.prepare(`SELECT l.*,i.stock_unit,v.outstanding_quantity
    FROM purchase_order_lines l JOIN items i ON i.id=l.item_id
    LEFT JOIN outstanding_orders v ON v.id=l.id WHERE l.order_id=? ORDER BY l.id`);
  for(const order of orders)order.lines=lines.all(order.id);
  return {orders,history:{page,pages,total,openCount:open.length}};
}
module.exports={enrich,countHistory,analysis,supplierOrders};
