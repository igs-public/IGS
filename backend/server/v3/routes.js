'use strict';
const {createLedger}=require('./ledger');
const {actions}=require('./actions');
const {imports}=require('./imports');
const {permitted}=require('./access');

function register(app,store) {
  const {db,dir}=store;
  const ledger=createLedger(db);
  const execute=actions(db);
  const upload=imports(db,ledger,dir);
  const all=(s,...args)=>db.prepare(s).all(...args);
  const router=require('express').Router();
  app.use('/api',(req,res,next)=>{
    if(req.apiToken || req.igsSiteId!=='local-main-site' || !req.session?.user)
      return res.status(403).json({error:'Main store session required'});
    next();
  });
  const permission=require('../middleware/requirePermission');
  app.use('/api/users',permission('users.manage'),require('../routes/users'));
  for(const name of ['settings','suppliers','departments','company','print']){
    app.use('/api/'+name,require('../routes/'+name));
  }
  app.use('/api/sites',(req,res,next)=>['GET','PUT'].includes(req.method)?next():res.sendStatus(405),require('../routes/sites'));
  app.use('/api/v3',router);
  router.use((req,res,next)=>{
    if(!permitted(req.session.user,req.method,req.path,req.body))
      return res.status(403).json({error:'This account lacks permission for the requested operation'});
    next();
  });
  const office=require('./office');
  office.registerOffice(router,db);
  require('./workspace')(router,store);
  router.get('/inventory',(req,res)=>{
    res.json({...office.inventory(db,req.query),
      departments:all('SELECT id,code,name FROM departments WHERE active=1 AND deleted_at IS NULL ORDER BY name'),
      suppliers:all('SELECT id,name FROM suppliers WHERE active=1 AND deleted_at IS NULL ORDER BY name'),
      templates:all('SELECT id,name FROM count_templates'),
      sessions:all('SELECT id,started_at FROM count_sessions WHERE finalized_at IS NULL ORDER BY id DESC'),
      summary:db.prepare(`SELECT (SELECT count(*) FROM items) AS products,(SELECT count(*) FROM stock_movements) AS movements,
        (SELECT count(*) FROM pos_changes WHERE status NOT IN ('posted','allocated','acknowledged')) AS pending,
        (SELECT count(*) FROM supplier_invoice_lines WHERE review_reason IS NOT NULL) AS held`).get()});
  });
  router.get('/history',(req,res)=>res.json(all(`SELECT m.*,a.reason FROM stock_movements m
    LEFT JOIN stock_adjustments a ON a.id=m.adjustment_id WHERE m.item_id=? ORDER BY m.id DESC LIMIT 100`,Number(req.query.item))));
  router.get('/count',(req,res)=>{
    const entries=all(`SELECT e.*,i.name,i.stock_unit,coalesce(b.revision,0) AS revision,
      (SELECT group_concat(location_name||' '||CASE WHEN i.stock_unit='lb' THEN printf('%.3f lb',quantity/1000.0) ELSE quantity END,', ') FROM count_observations WHERE entry_id=e.id) AS places
      FROM count_entries e JOIN items i ON i.id=e.item_id LEFT JOIN stock_balances b ON b.item_id=e.item_id
      JOIN count_sessions s ON s.id=e.session_id WHERE e.session_id=? AND s.finalized_at IS NULL ORDER BY i.name`,Number(req.query.id));
    const history=require('./planning').countHistory(db);
    for(const e of entries)e.previous=history.get(e.item_id);
    office.attachPackages(db,entries);
    const groups=all(`SELECT p.id,p.quantity_change,g.name,r.report_date,
      (SELECT group_concat(item_id) FROM pos_group_items WHERE group_id=g.id) AS members
      FROM pos_changes p JOIN pos_reports r ON r.id=p.report_id JOIN pos_counters c ON c.id=p.counter_id
      JOIN pos_codes m ON m.pos_code=ltrim(c.pos_code,'0') AND m.measure=c.measure
      JOIN pos_groups g ON g.id=m.group_id WHERE p.status='group'`);
    res.json({entries,groups});
  });
  router.get('/orders',(req,res)=>{
    const supplier=String(req.query.supplier||'');
    const due=String(req.query.due||'');
    const offers=all(`SELECT s.*,i.name,i.stock_unit,i.target_quantity,coalesce(b.on_hand_quantity,0) AS quantity,
       coalesce(b.revision,0) AS revision,coalesce((SELECT sum(outstanding_quantity) FROM outstanding_orders o
         WHERE o.item_id=i.id AND o.due_date<=?),0) AS incoming
       FROM supplier_items s JOIN items i ON i.id=s.item_id LEFT JOIN stock_balances b ON b.item_id=i.id
       WHERE s.supplier_id=? ORDER BY i.name`,due,supplier);
    const {enrich,supplierOrders}=require('./planning');
    enrich(db,offers);
    const {orders,history}=supplierOrders(db,supplier,req.query.historyPage);
    const coverage=db.prepare('SELECT max(report_date) AS end_date FROM pos_reports').get();
    const start=all("SELECT report_date FROM pos_reports WHERE report_date>=date(?,'-7 days') ORDER BY report_date",coverage.end_date);
    coverage.start_date=start.length>1 ? start[0].report_date : null;
    coverage.complete=!!coverage.start_date && Date.parse(coverage.end_date)-Date.parse(coverage.start_date)===7*86400000;
    const sold=new Map(all(`SELECT m.item_id,sum(-m.quantity_change) AS sold FROM stock_movements m
      LEFT JOIN pos_sale_allocations a ON a.id=m.allocation_id
      JOIN pos_changes c ON c.id=coalesce(m.pos_change_id,a.pos_change_id)
      JOIN pos_reports r ON r.id=c.report_id WHERE r.report_date>? GROUP BY m.item_id`,coverage.start_date)
      .map(r=>[r.item_id,r.sold]));
    for(const o of offers) o.sold=coverage.start_date ? sold.get(o.item_id)??0 : null;
    const q=String(req.query.q||'').trim().toLowerCase();
    const filtered=offers.filter(o=>!q||o.name.toLowerCase().includes(q)||o.supplier_sku.toLowerCase().includes(q));
    const offset=Math.max(0,parseInt(req.query.page,10)||0)*50;
    res.json({offers:filtered.slice(offset,offset+50),total:filtered.length,orders,history,coverage});
  });
  router.get('/reports',(req,res)=>{
    const offset=Math.max(0,Math.min(100000,Number.parseInt(req.query.page,10)||0))*100;
    const code=String(req.query.code||'').trim().replace(/^0+/,'');
    res.json({
    files:all('SELECT id,filename,business_date,source_rows FROM import_batches ORDER BY id DESC LIMIT 100'),
    pos:all(`SELECT p.id,c.pos_code,c.measure,p.status,p.quantity_change,p.weight_change_milli_lb,r.report_date
      FROM pos_changes p JOIN pos_counters c ON c.id=p.counter_id JOIN pos_reports r ON r.id=p.report_id
      WHERE p.status NOT IN ('posted','allocated','acknowledged') AND (?='' OR ltrim(c.pos_code,'0')=?)
      ORDER BY p.id DESC LIMIT 100 OFFSET ?`,code,code,offset),
    held:all(`SELECT l.id,i.name,i.stock_unit,l.barcode,l.supplier_sku,l.purchase_quantity,l.units_per_case,l.review_reason FROM supplier_invoice_lines l
      JOIN items i ON i.id=l.item_id WHERE l.review_reason IS NOT NULL ORDER BY l.id DESC LIMIT 100 OFFSET ?`,offset),
    receipts:all(`SELECT l.id,g.reference,i.name,i.stock_unit,l.quantity-coalesce(sum(m.quantity),0) AS available
      FROM goods_receipt_lines l JOIN goods_receipts g ON g.id=l.receipt_id JOIN items i ON i.id=l.item_id
      LEFT JOIN invoice_receipt_matches m ON m.receipt_line_id=l.id GROUP BY l.id HAVING available>0 ORDER BY l.id DESC LIMIT 100`)
  });});
  router.get('/counters',(req,res)=>res.json(ledger.countersAt(String(req.query.date))));
  router.post('/actions',(req,res)=>res.json(execute(req.body,req.session.user.id)));
  router.post('/imports',(req,res)=>res.json(upload(req.body,req.session.user.id)));
  router.use((err,req,res,next)=>{
    if(err.code==='ERR_SQLITE_ERROR' && err.errcode===13)
      return res.status(507).json({error:'Inventory storage is full. Free space on the server before retrying.'});
    if(err.status) return res.status(err.status).json({error:err.message});
    if(err.code==='ERR_SQLITE_ERROR' && /constraint/i.test(err.message)) return res.status(409).json({error:'Duplicate or invalid records. Check identifiers and quantities.'});
    if(!err.code && err instanceof Error && err.constructor===Error) return res.status(400).json({error:err.message});
    next(err);
  });
}
module.exports=register;
