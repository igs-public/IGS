'use strict';

// Only run inside the posting transaction. Undated stock stays unallocated.
function postWithLots(db,write) {
  const previous=db.prepare('SELECT coalesce(max(id),0) AS id FROM stock_movements').get().id;
  const result=write();
  const debits=db.prepare(`SELECT id,item_id,-quantity_change AS quantity FROM stock_movements
    WHERE id>? AND quantity_change<0 ORDER BY id`).all(previous);
  if (!debits.length) return result;
  const oldest=db.prepare(`SELECT id,remaining_quantity FROM stock_lots WHERE item_id=? AND remaining_quantity>0
    ORDER BY expiry_date,received_date,id`);
  const update=db.prepare('UPDATE stock_lots SET remaining_quantity=remaining_quantity-? WHERE id=?');
  const allocate=db.prepare('INSERT INTO lot_allocations VALUES (?,?,?)');
  for(const movement of debits) {
    let remaining=movement.quantity;
    for(const lot of oldest.all(movement.item_id)) {
      const used=Math.min(remaining,lot.remaining_quantity);
      update.run(used,lot.id);
      allocate.run(movement.id,lot.id,used);
      remaining-=used;
      if(!remaining) break;
    }
  }
  return result;
}
module.exports={postWithLots};
