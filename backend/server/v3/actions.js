'use strict';
const {validDate}=require('./date');

const {createHash, randomUUID} = require('node:crypto');

function check(ok, message, status=400) {
  if (!ok) throw Object.assign(new Error(message),{status});
}
function text(value) {
  check(typeof value==='string' && value.trim() && value.length<=180,'Enter a value of at most 180 characters');
  return value.trim();
}
function integer(value, min=1) {
  check(Number.isSafeInteger(value) && value>=min && value<=1e12,'Invalid quantity or identifier');
  return value;
}
function date(value) {
  check(validDate(value),'Invalid date');
  return value;
}
function lines(value) {
  check(Array.isArray(value) && value.length && value.length<=10000,'Choose at least one line');
  return value;
}

function actions(db) {
  const run = (s,...args) => db.prepare(s).run(...args).lastInsertRowid;
  const one = (s,...args) => db.prepare(s).get(...args);
  const all = (s,...args) => db.prepare(s).all(...args);
  const balance = id => one('SELECT * FROM stock_balances WHERE item_id=?',id) ?? {revision:0,on_hand_quantity:0};
  function current(id, revision) {
    const row = balance(id);
    check(row.revision===revision,'Stock changed. Refresh and recount before saving.',409);
    return row;
  }
  function configureOffer(id, offer) {
    const {supplier,sku,pack} = offer;
    run(`INSERT INTO supplier_items(supplier_id,supplier_sku,item_id,units_per_case)
      VALUES (?,?,?,?) ON CONFLICT(supplier_id,supplier_sku,item_id) DO UPDATE SET
      units_per_case=excluded.units_per_case`,text(supplier),text(sku),id,integer(pack));
  }
  function mapCode(b) {
    const code=text(b.code).replace(/^0+/,'');
    check(/^\d+$/.test(code),'Enter a numeric register code');
    const owners=all("SELECT DISTINCT item_id FROM item_barcodes WHERE ltrim(barcode,'0')=?",code);
    if (b.group) {
      check(!owners.length && Array.isArray(b.items) && b.items.length>=2,'Choose multiple products and an unused group code');
      const group=run('INSERT INTO pos_groups(name) VALUES (?)',text(b.group));
      for (const item of lines(b.items)) {
        check(one("SELECT 1 FROM items WHERE id=? AND stock_unit='each'",integer(item)),'Group members must use each');
        run('INSERT INTO pos_group_items VALUES (?,?)',group,item);
      }
      run("INSERT INTO pos_codes(pos_code,measure,group_id) VALUES (?,'each',?)",code,group);
      return {id:group};
    }
    const item=one('SELECT * FROM items WHERE id=?',integer(b.item));
    check(item,'Unknown product');
    const measure=item.stock_unit==='lb'?'lb':'each';
    const multiplier=integer(b.multiplier ?? 1);
    check(measure!=='lb'||multiplier===1,'Scale codes use measured pounds');
    const collision=owners.find(row=>row.item_id!==item.id);
    check(!collision || collision.item_id===item.id,'Code belongs to another product',409);
    run('INSERT INTO pos_codes(pos_code,measure,item_id,multiplier) VALUES (?,?,?,?)',code,measure,item.id,multiplier);
    if(multiplier>1) run('INSERT INTO item_packages(item_id,name,stock_units) VALUES (?,?,?)',item.id,text(b.packageName),multiplier);
    return {id:item.id};
  }

  function receive(b,actor) {
    const order=one("SELECT * FROM purchase_orders WHERE id=? AND status IN ('placed','partial')",integer(b.order));
    check(order,'Order is closed or has not been placed',409);
    const receipt=run('INSERT INTO goods_receipts(supplier_id,reference,received_date,actor_id) VALUES (?,?,?,?)',
      order.supplier_id,text(b.reference),date(b.date),actor);
    for(const l of lines(b.lines)) {
      const open=one('SELECT * FROM outstanding_orders WHERE order_id=? AND id=?',order.id,integer(l.id));
      check(open && integer(l.quantity)<=open.outstanding_quantity,'Check outstanding order quantity',409);
      const id=run('INSERT INTO goods_receipt_lines(receipt_id,item_id,order_line_id,quantity) VALUES (?,?,?,?)',
        receipt,open.item_id,open.id,l.quantity);
      if (l.expiry) run(`INSERT INTO stock_lots(receipt_line_id,item_id,received_quantity,remaining_quantity,expiry_date,received_date)
        VALUES (?,?,?,?,?,?)`,id,open.item_id,l.quantity,l.quantity,date(l.expiry),b.date);
      run('INSERT INTO stock_movements(item_id,quantity_change,receipt_line_id) VALUES (?,?,?)',open.item_id,l.quantity,id);
    }
    const pending=one('SELECT 1 FROM outstanding_orders WHERE order_id=? AND outstanding_quantity>0',order.id);
    run('UPDATE purchase_orders SET status=? WHERE id=?',pending?'partial':'received',order.id);
    return {id:receipt};
  }
  function order(b,actor) {
    const id=run(`INSERT INTO purchase_orders(supplier_id,status,due_date,actor_id) VALUES (?,'draft',?,?)`,
      text(b.supplier),date(b.due),actor);
    if(b.reason)run('INSERT INTO order_notes VALUES (?,?)',id,text(b.reason));
    for(const l of lines(b.lines)) {
      const offer=one(`SELECT s.*,i.name FROM supplier_items s JOIN items i ON i.id=s.item_id
        WHERE s.id=? AND s.supplier_id=?`,integer(l.offer),b.supplier);
      check(offer && offer.units_per_case===l.pack,'Supplier package changed',409);
      current(offer.item_id,l.revision);
      const incoming=one('SELECT coalesce(sum(outstanding_quantity),0) AS n FROM outstanding_orders WHERE item_id=? AND due_date<=?',offer.item_id,b.due).n;
      check(incoming===(l.incoming??0),'Outstanding supply changed. Reload the order sheet.',409);
      const cases=integer(l.cases,0), loose=integer(l.loose,0);
      integer(cases*l.pack+loose);
      run(`INSERT INTO purchase_order_lines(order_id,item_id,item_name,supplier_sku,units_per_case,cases_ordered,loose_units,stock_revision,pending_quantity)
        VALUES (?,?,?,?,?,?,?,?,?)`,id,offer.item_id,offer.name,offer.supplier_sku,l.pack,cases,loose,l.revision,incoming);
    }
    return {id};
  }
  function startCount(b,actor) {
    const id=run('INSERT INTO count_sessions(actor_id,template_id) VALUES (?,?)',actor,b.template??null);
    const ids=b.template ? all('SELECT item_id FROM count_template_items WHERE template_id=?',integer(b.template)).map(r=>r.item_id) : b.items;
    for(const item of lines(ids)) {
      const snapshot=balance(integer(item));
      run('INSERT INTO count_entries(session_id,item_id,expected_quantity,baseline_revision) VALUES (?,?,?,?)',
        id,item,snapshot.on_hand_quantity,snapshot.revision);
    }
    return {id};
  }
  function observe(b) {
    const entry=one(`SELECT e.* FROM count_entries e JOIN count_sessions s ON s.id=e.session_id
      WHERE e.id=? AND s.finalized_at IS NULL`,integer(b.entry));
    check(entry,'Count is closed',409);
    check(entry.counted_at===b.version,'Another count was saved. Refresh first.',409);
    const state=current(entry.item_id,b.revision);
    if(state.revision!==entry.baseline_revision) {
      check(b.restart===true,'Stock changed. Restart this item and recount all locations.',409);
      run('DELETE FROM count_observations WHERE entry_id=?',entry.id);
    }
    run(`INSERT INTO count_observations VALUES (?,?,?) ON CONFLICT(entry_id,location_name)
      DO UPDATE SET quantity=excluded.quantity`,entry.id,text(b.location),integer(b.quantity,0));
    const total=one('SELECT sum(quantity) AS n FROM count_observations WHERE entry_id=?',entry.id).n;
    const time=new Date(Math.max(Date.now(),(Date.parse(entry.counted_at)||0)+1)).toISOString();
    run('UPDATE count_entries SET observed_quantity=?,counted_at=?,expected_quantity=?,baseline_revision=? WHERE id=?',
      integer(total,0),time,state.on_hand_quantity,state.revision,entry.id);
    return {id:entry.id,total};
  }
  function finalize(b,actor) {
    const session=integer(b.session);
    check(one('SELECT 1 FROM count_sessions WHERE id=? AND finalized_at IS NULL',session),'Count closed',409);
    const entries=all('SELECT * FROM count_entries WHERE session_id=? AND observed_quantity IS NOT NULL',session);
    check(entries.length && entries.every(e=>b.versions?.[e.id]===e.counted_at)
      && Object.keys(b.versions).length===entries.length,'Review the latest counted items before finalizing',409);
    const residual=new Map();
    for(const e of entries) {
      current(e.item_id,e.baseline_revision);
      residual.set(e.item_id,e.observed_quantity-e.expected_quantity);
    }
    for (const a of b.allocations??[]) {
      const change=one(`SELECT p.*,m.group_id FROM pos_changes p JOIN pos_counters c ON p.counter_id=c.id
        JOIN pos_codes m ON m.pos_code=ltrim(c.pos_code,'0') AND m.measure=c.measure
        WHERE p.id=? AND p.status='group' AND m.group_id IS NOT NULL`,integer(a.change));
      check(change,'Review the pending group sale',409);
      let assigned=0;
      for(const l of lines(a.lines)) {
        const item=integer(l.item), quantity=integer(l.quantity);
        check(one('SELECT 1 FROM pos_group_items WHERE group_id=? AND item_id=?',change.group_id,item)
          && -residual.get(item)>=quantity,'Allocation exceeds the counted shortage');
        const id=run('INSERT INTO pos_sale_allocations(pos_change_id,item_id,quantity,actor_id,count_session_id) VALUES (?,?,?,?,?)',
          change.id,item,quantity,actor,session);
        run('INSERT INTO stock_movements(item_id,quantity_change,allocation_id) VALUES (?,?,?)',item,-quantity,id);
        assigned+=quantity;
        residual.set(item,residual.get(item)+quantity);
      }
      check(assigned===change.quantity_change,'Allocate exactly the pending quantity');
      run("UPDATE pos_changes SET status='allocated' WHERE id=?",change.id);
    }
    for(const e of entries) {
      const delta=residual.get(e.item_id);
      if(delta) run('INSERT INTO stock_movements(item_id,quantity_change,count_entry_id) VALUES (?,?,?)',e.item_id,delta,e.id);
    }
    run('UPDATE count_sessions SET finalized_at=CURRENT_TIMESTAMP WHERE id=?',session);
    return {id:session,counted:entries.length};
  }
  function apply(b,actor) {
    switch(b.action) {
      case 'shelf': {
        const x=integer(b.x,0),y=integer(b.y,0);
        check(x<8&&y<8,'Choose a grid position from 0 to 7');
        const id=b.id?text(b.id):randomUUID();
        check(!one('SELECT 1 FROM locations WHERE x=? AND y=? AND active=1 AND id<>?',x,y,id),'Position already occupied');
        if(b.id){
          check(one('SELECT 1 FROM locations WHERE id=? AND active=1',id),'Shelf removed');
          run('UPDATE locations SET name=?,zone=?,x=?,y=? WHERE id=?',text(b.name),text(b.zone),x,y,id);
        }else run("INSERT INTO locations(id,site_id,name,zone,x,y) VALUES (?,'local-main-site',?,?,?,?)",id,text(b.name),text(b.zone),x,y);
        return {id};
      }
      case 'removeShelf':
        check(!one('SELECT 1 FROM shelf_items WHERE location_id=?',text(b.id)),'Unassign shelf items first');
        run('UPDATE locations SET active=0 WHERE id=?',b.id);
        return {id:b.id};
      case 'placement': {
        const shelf=text(b.shelf),item=integer(b.item);
        check(one('SELECT 1 FROM locations WHERE id=? AND active=1',shelf),'Unknown shelf');
        if(b.remove)run('DELETE FROM shelf_items WHERE location_id=? AND item_id=?',shelf,item);
        else run('INSERT INTO shelf_items VALUES (?,?)',shelf,item);
        return {id:item};
      }
      case 'bulkReview': {
        const ids=lines(b.ids);
        check(ids.length<=100 && ['acknowledge','group'].includes(b.outcome),'Choose up to 100 decisions');
        for(const id of ids)require('./review').resolve(db,{kind:b.kind,id:integer(id),reason:b.reason,outcome:b.outcome},actor,check);
        return {resolved:ids.length};
      }
      case 'resolve': return require('./review').resolve(db,b,actor,check);
      case 'supplier': {
        const id=randomUUID();
        run('INSERT INTO suppliers(id,name) VALUES (?,?)',id,text(b.name));
        return {id};
      }
      case 'department': {
        const id=randomUUID();
        run('INSERT INTO departments(id,code,name) VALUES (?,?,?)',id,text(b.code),text(b.name));
        return {id};
      }
      case 'details': {
        const id=integer(b.item);
        check(one('SELECT 1 FROM items WHERE id=? AND name=? AND department_id IS ?',id,b.previousName,b.previousDepartment??null),
          'Item changed. Refresh inventory.',409);
        run('UPDATE items SET name=?,department_id=? WHERE id=?',text(b.name),b.department||null,id);
        return {id};
      }
      case 'item': {
        const id=run('INSERT INTO items(name,stock_unit,target_quantity,department_id) VALUES (?,?,?,?)',
          text(b.name),text(b.unit),integer(b.target??0,0),b.department||null);
        if(b.barcode)apply({action:'barcode',barcode:b.barcode,item:id},actor);
        if(b.offer) configureOffer(id,b.offer);
        if(b.code) mapCode({...b,item:id});
        return {id};
      }
      case 'barcode':
        check(!one("SELECT 1 FROM pos_codes WHERE pos_code=ltrim(?,'0') AND (group_id IS NOT NULL OR item_id<>?)",text(b.barcode),integer(b.item)),'Barcode conflicts with a mapped register code');
        run('INSERT INTO item_barcodes VALUES (?,?)',text(b.barcode),integer(b.item));
        return {id:b.item};
      case 'offer':
        configureOffer(integer(b.item),b);
        return {id:b.item};
      case 'map': return mapCode(b);
      case 'target':
        run('UPDATE items SET target_quantity=? WHERE id=?',integer(b.target,0),integer(b.item));
        return {id:b.item};
      case 'countItem': {
        const item=integer(b.item);
        current(item,b.revision);
        const session=startCount({items:[item]},actor).id;
        const entry=one('SELECT id FROM count_entries WHERE session_id=?',session).id;
        observe({entry,version:null,revision:b.revision,location:'All locations',quantity:b.quantity});
        const stamp=one('SELECT counted_at FROM count_entries WHERE id=?',entry).counted_at;
        return finalize({session,versions:{[entry]:stamp}},actor);
      }
      case 'discard':
      case 'adjust': {
        const item=integer(b.item);
        const stock=current(item,b.revision);
        let reason=text(b.reason);
        if(b.action==='discard') {
          check(b.change<0 && stock.on_hand_quantity>=-b.change,'Check available stock before discarding');
          reason='Discard: '+reason;
        } else check(!/^discard: /i.test(reason),'Use Discard to record waste');
        const id=run('INSERT INTO stock_adjustments(reason,actor_id) VALUES (?,?)',reason,actor);
        integer(Math.abs(b.change));
        check(Number.isSafeInteger(b.change),'Invalid change');
        run('INSERT INTO stock_movements(item_id,quantity_change,adjustment_id) VALUES (?,?,?)',item,b.change,id);
        return {id};
      }
      case 'order': return order(b,actor);
      case 'place':
      case 'cancel': {
        const row=one('SELECT * FROM purchase_orders WHERE id=?',integer(b.order));
        check(row && (row.status==='draft'||(b.action==='cancel' && ['placed','partial'].includes(row.status))),'Order state changed',409);
        if (b.action==='place') {
          for (const l of all('SELECT * FROM purchase_order_lines WHERE order_id=?',row.id)) {
            current(l.item_id,l.stock_revision);
            const incoming=one('SELECT coalesce(sum(outstanding_quantity),0) AS n FROM outstanding_orders WHERE item_id=? AND due_date<=?',l.item_id,row.due_date).n;
            check(incoming===l.pending_quantity,'Outstanding supply changed. Rebuild the draft.',409);
          }
        }
        run('UPDATE purchase_orders SET status=? WHERE id=?',b.action==='place'?'placed':'cancelled',row.id);
        return {id:row.id};
      }
      case 'receive': return receive(b,actor);
      case 'template': {
        const id=run('INSERT INTO count_templates(name) VALUES (?)',text(b.name));
        for(const item of lines(b.items)) run('INSERT INTO count_template_items VALUES (?,?)',id,integer(item));
        return {id};
      }
      case 'count': return startCount(b,actor);
      case 'observe': return observe(b);
      case 'finalize': return finalize(b,actor);
      default: throw new Error('Unknown action');
    }
  }
  return function execute(body,actor) {
    const id=text(body.operationId);
    const hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const old=one('SELECT * FROM operation_receipts WHERE operation_id=?',id);
      if(old) {
        check(old.actor_id===actor && old.payload_hash===hash,'Operation already used',409);
        db.exec('COMMIT');
        return JSON.parse(old.result);
      }
      const result=require('./lots').postWithLots(db,()=>apply(body,actor));
      run('INSERT INTO operation_receipts(operation_id,actor_id,payload_hash,result) VALUES (?,?,?,?)',
        id,actor,hash,JSON.stringify(result));
      db.exec('COMMIT');
      return result;
    } catch(err) {
      // SQLite can roll back automatically on storage errors. Preserve the original failure.
      if(db.isTransaction)db.exec('ROLLBACK');
      throw err;
    }
  };
}
module.exports={actions,check};
