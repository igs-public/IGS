'use strict';
const router=require('express').Router(),db=require('../db/pool'),permission=require('../middleware/requirePermission'),q=require('./print-queue-service'),{normalisePayload}=require('./sync-helpers');
const user=req=>req.authUser||req.session.user;
router.use(permission('print.manage'));
const route=fn=>(req,res,next)=>{try{fn(req,res);}catch(err){next(err);}};
router.get('/page',route((req,res)=>res.json({ok:true,data:q.paging(db,req.igsSiteId,req.query,user(req))})));
router.get('/export',route((req,res)=>{
 const status=req.query.status||'all';if(!['all','pending','printed','claimed','failed'].includes(status))q.fail('Invalid print status');
 const rows=db.query(`SELECT *,${q.effective} effective_status FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL${status==='all'?'':` AND (${q.effective})=$2`} ORDER BY enqueued_at DESC,id DESC LIMIT 10001`,status==='all'?[req.igsSiteId]:[req.igsSiteId,status]).rows;
 if(rows.length>10000)q.fail('Export supports up to 10,000 jobs. Clear older printed jobs first.');res.json({ok:true,data:rows.map(r=>q.decode(r,user(req)))});
}));
router.get('/config',route((req,res)=>res.json({ok:true,data:q.config(db)})));
router.post('/actions',route((req,res)=>res.json({ok:true,data:q.action(db,req.igsSiteId,req.body,user(req))})));
router.get('/',route((req,res)=>{const status=req.query.status;if(status&&!['pending','printed','failed','claimed'].includes(status))q.fail('Invalid print status');const params=[req.igsSiteId];if(status)params.push(status);const rows=db.query(`SELECT *,${q.effective} effective_status FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL${status?` AND (${q.effective})=$2`:''} ORDER BY enqueued_at DESC,id DESC`,params).rows;res.json({ok:true,data:rows.map(r=>q.decode(r,user(req)))});}));
router.post('/',route((req,res)=>{const result=q.enqueue(db,req.igsSiteId,normalisePayload('print_queue',req.body),user(req));res.status(result.replayed?200:201).json({ok:true,data:result.job});}));
router.get('/pending',route((req,res)=>res.json({ok:true,jobs:db.query(`SELECT *,${q.effective} effective_status FROM print_queue WHERE site_id=$1 AND deleted_at IS NULL AND (${q.effective})='pending' ORDER BY enqueued_at,id LIMIT 50`,[req.igsSiteId]).rows.map(r=>q.decode(r,user(req)))})));
router.get('/status/:id',route((req,res)=>{const job=q.decode(q.selected(db,req.igsSiteId,req.params.id),user(req));res.json({ok:true,...job,job});}));
for(const [endpoint,state]of [['claim','claimed'],['complete','printed'],['fail','failed']])router.post(`/${endpoint}/:id`,route((req,res)=>{
 const job=db.transaction(()=>{const row=q.selected(db,req.igsSiteId,req.params.id);if(state==='claimed'?row.effective_status!=='pending':row.effective_status!=='claimed'||!q.owns(row,user(req)))q.fail('Job is already claimed/completed or belongs to another user',409);
 const token=state==='claimed'?JSON.stringify({user:String(user(req).id),agent:String(req.body.claimedBy||'printer').slice(0,100),operation:require('node:crypto').randomUUID()}):null;
 q.transition(db,row,state,new Date().toISOString(),token,state==='failed'?String(req.body.error||req.body.errorMsg||'Print failed').slice(0,2000):null);return q.decode(q.selected(db,req.igsSiteId,row.id),user(req));});res.json({ok:true,job});}));
// Compatibility writes cannot bypass another client's claim.
router.put('/:id',route((req,res)=>{const result=db.transaction(()=>{const row=q.selected(db,req.igsSiteId,req.params.id),body=normalisePayload('print_queue',req.body);if(body.version&&body.version!==q.version(row))q.fail('Print job changed. Refresh first.',409);if(row.effective_status==='claimed')q.fail('Use the claim completion/release action',409);const state=body.status||row.effective_status;if(!['pending','printed','failed'].includes(state))q.fail('Invalid print status');
 if(body.copies!=null)db.query('UPDATE print_queue SET copies=$2 WHERE id=$1',[row.id,q.copies(body.copies)]);q.transition(db,row,state,new Date().toISOString(),null,state==='failed'?String(body.error_msg||'Print failed').slice(0,2000):null);return q.decode(q.selected(db,req.igsSiteId,row.id),user(req));});res.json({ok:true,data:result});}));
router.delete('/:id',route((req,res)=>{db.transaction(()=>{const row=q.selected(db,req.igsSiteId,req.params.id);if(row.effective_status==='claimed')q.fail('Release the print claim first',409);db.query('UPDATE print_queue SET deleted_at=NOW(),updated_at=NOW() WHERE id=$1',[row.id]);});res.json({ok:true});}));
module.exports=router;
