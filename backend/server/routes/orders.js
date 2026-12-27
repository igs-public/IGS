'use strict';
const { createCrudRouter } = require('./master-data');
const router=require('express').Router();
const pool=require('../db/pool');
const requirePermission=require('../middleware/requirePermission');
const {sheetPage,printSheet,saveSheet}=require('./order-sheet');

router.get('/sheet',requirePermission('reports.view'),(req,res,next)=>{try{res.json({ok:true,data:sheetPage(pool,req.igsSiteId,req.query)});}catch(err){next(err);}});
router.post('/sheet',requirePermission('orders.manage'),(req,res,next)=>{try{res.status(201).json({ok:true,data:saveSheet(pool,req.igsSiteId,req.body,req.authUser?.id||req.session.user.id)});}catch(err){next(err);}});
router.post('/sheet/print',requirePermission('reports.view'),(req,res,next)=>{try{res.json({ok:true,data:pool.transaction(()=>printSheet(pool,req.igsSiteId,req.body))});}catch(err){next(err);}});
router.delete('/:id',requirePermission('orders.manage'),(req,res,next)=>{try{
  if(!pool.query('SELECT id FROM order_history WHERE id=$1 AND site_id=$2',[req.params.id,req.igsSiteId]).rows.length)return res.status(404).json({error:'Order not found'});
  next();
}catch(err){next(err);}});
router.use(createCrudRouter({
  table: 'order_history',
  publicName: 'Order',
  writePermission: 'orders.manage',
  readPermission: 'reports.view',
  columns: [
    'id', 'site_id', 'supplier_id', 'supplier_name', 'order_date', 'item_id', 'ordered_at',
    'qty', 'unit_cost', 'lines', 'status', 'notes', 'updated_at', 'deleted_at',
  ],
  jsonColumns: ['lines'],
  orderBy: 'ordered_at DESC, updated_at DESC',
}));
module.exports=router;
