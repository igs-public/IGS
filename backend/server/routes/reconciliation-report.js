'use strict';

const RECEIPTS="'batch_in','stock_in','invoice_in','invoice_return','receive','transfer_in'";
const ADJUSTMENTS="'discard','consumption','use','transfer_out','stock_out'";
function date(value,name){
  if(!value)return null;
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value){
    throw Object.assign(new Error(`${name} must be a valid YYYY-MM-DD date`),{status:400});
  }
  return value;
}
function reconciliationReport(db,siteId,query){
  const from=date(query.dateFrom||query.date_from,'dateFrom'),to=date(query.dateTo||query.date_to,'dateTo');
  if(from&&to&&from>to)throw Object.assign(new Error('dateFrom must not be after dateTo'),{status:400});
  return db.transaction(()=>{
    const params=[siteId,from,to];
    const eventDay="CASE WHEN type='plu_out' AND json_valid(meta) THEN COALESCE(json_extract(meta,'$.reportDate'),SUBSTR(created_at,1,10)) ELSE SUBSTR(created_at,1,10) END";
    const window='($2 IS NULL OR day >= $2) AND ($3 IS NULL OR day <= $3)';
    const events=db.query(`WITH events AS (SELECT *,${eventDay} AS day FROM inventory_events WHERE site_id=$1 AND deleted_at IS NULL)
      SELECT item_id,
        SUM(CASE WHEN ${window} AND type IN (${RECEIPTS}) THEN quantity ELSE 0 END) AS received,
        SUM(CASE WHEN ${window} AND type IN (${RECEIPTS}) THEN 1 ELSE 0 END) AS receives,
        SUM(CASE WHEN ${window} AND type IN (${ADJUSTMENTS}) THEN quantity ELSE 0 END) AS adjustments,
        SUM(CASE WHEN $2 IS NOT NULL AND day < $2 AND type <> 'plu_out' THEN CASE WHEN type='count_adjust' THEN COALESCE(variance,0) ELSE quantity END ELSE 0 END) AS opening,
        SUM(CASE WHEN $3 IS NOT NULL AND day > $3 THEN CASE WHEN type='count_adjust' THEN COALESCE(variance,0) ELSE quantity END ELSE 0 END) AS after_end,
        MAX(CASE WHEN ${window} AND type IN (${RECEIPTS}) AND quantity > 0 THEN day END) AS last_rcvd
      FROM events GROUP BY item_id`,params).rows;
    const salesBase=`SELECT s.*,COALESCE(NULLIF(p.report_date,''),SUBSTR(s.logged_at,1,10)) AS day FROM pos_sales s
      LEFT JOIN pos_imports p ON p.id=s.snapshot_id
      WHERE COALESCE(s.site_id,p.site_id,'local-main-site')=$1 AND s.deleted_at IS NULL`;
    const unit="(is_scale IS NULL OR is_scale=0 OR is_scale='false')";
    const sold=db.query(`WITH sales AS (${salesBase}) SELECT item_id,
      SUM(CASE WHEN ${window} THEN qty_sold ELSE 0 END) AS sold,
      SUM(CASE WHEN ${window} THEN 1 ELSE 0 END) AS sales_count,
      SUM(CASE WHEN $2 IS NOT NULL AND day < $2 THEN qty_sold ELSE 0 END) AS before_start
      FROM sales WHERE ${unit} AND item_id IS NOT NULL GROUP BY item_id`,params).rows;
    function extras(scale){return db.query(`WITH sales AS (${salesBase}) SELECT upc,MAX(description) AS description,SUM(qty_sold) AS qtySold
      FROM sales WHERE ${window} AND ${scale?`NOT ${unit}`:`${unit} AND item_id IS NULL`}
      GROUP BY upc ORDER BY qtySold DESC,upc LIMIT 500`,params).rows;}
    const unmatched=extras(false),scaleItems=extras(true);
    const snapshots=db.query(`SELECT id,filename,imported_at,report_date,row_count,prev_snapshot_id,updated_at FROM pos_imports
      WHERE site_id=$1 AND deleted_at IS NULL ORDER BY imported_at DESC,id DESC`,[siteId]).rows;
    const items=db.query(`SELECT i.id,i.name,i.barcode,i.category,i.supplier,i.department_id,i.subdepartment_id,
      d.code AS department_code,d.name AS department_name,sd.code AS subdepartment_code,sd.name AS subdepartment_name,
      COALESCE(b.quantity,0) AS scanned FROM items i
      LEFT JOIN departments d ON d.id=i.department_id LEFT JOIN departments sd ON sd.id=i.subdepartment_id
      LEFT JOIN inventory_balances b ON b.item_id=i.id AND b.site_id=$1
      WHERE i.deleted_at IS NULL AND i.id IN (SELECT item_id FROM inventory_events WHERE site_id=$1 AND deleted_at IS NULL
        UNION SELECT s.item_id FROM pos_sales s LEFT JOIN pos_imports p ON p.id=s.snapshot_id
          WHERE COALESCE(s.site_id,p.site_id,'local-main-site')=$1 AND s.deleted_at IS NULL AND s.item_id IS NOT NULL)`,[siteId]).rows;
    const reportDates=snapshots.map(s=>String(s.report_date||s.imported_at).slice(0,10)).sort();
    const periodStartStr=from||reportDates[0]||null,periodEndStr=to||reportDates.at(-1)||null;
    const periodDays=periodStartStr&&periodEndStr&&periodEndStr>=periodStartStr?Math.max(1,(new Date(periodEndStr)-new Date(periodStartStr))/86400000):null;
    const em=new Map(events.map(e=>[e.item_id,e])),sm=new Map(sold.map(s=>[s.item_id,s]));
    const rows=items.map(item=>{
      const e=em.get(item.id)||{},s=sm.get(item.id)||{};
      const received=Number(e.received||0),sales=Number(s.sold||0),opening=Number(e.opening||0)-Number(s.before_start||0);
      const adjustments=Number(e.adjustments||0),expected=opening+received+adjustments-sales;
      const scanned=Number(item.scanned||0)-Number(e.after_end||0);
      const hasReceives=Number(e.receives||0)>0||opening!==0,hasSales=Number(s.sales_count||0)>0;
      if(!hasReceives&&!hasSales)return null;
      return {itemId:item.id,name:item.name,barcode:item.barcode||'',category:item.category||'',supplier:item.supplier||'',
        departmentId:item.department_id||'',subdepartmentId:item.subdepartment_id||'',departmentCode:item.department_code||'',departmentName:item.department_name||'',
        subdepartmentCode:item.subdepartment_code||'',subdepartmentName:item.subdepartment_name||'',received,sold:sales,opening,adjustments,expected,scanned,
        variance:hasReceives&&hasSales?scanned-expected:null,hasReceives,hasSales,lastRcvd:e.last_rcvd||null,
        velocity:periodDays&&hasSales?Math.round(sales/(periodDays/7)*10)/10:null};
    }).filter(Boolean).sort((a,b)=>(a.variance===null)-(b.variance===null)||(a.variance||0)-(b.variance||0)||a.name.localeCompare(b.name)||a.itemId.localeCompare(b.itemId));
    return {rows,unmatched,scaleItems,snapshots,hasSalesData:rows.some(r=>r.hasSales)||unmatched.length>0||scaleItems.length>0||snapshots.length>=2,
      periodStartStr,periodEndStr,periodDays,siteId};
  }, { deferred: true });
}
module.exports={reconciliationReport};
