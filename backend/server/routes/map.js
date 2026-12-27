'use strict';
const router=require('express').Router(),pool=require('../db/pool'),permission=require('../middleware/requirePermission'),data=require('./map-data');
router.get('/summary',permission('inventory.read'),(req,res,next)=>{try{res.json({ok:true,data:data.summary(pool,req.igsSiteId)});}catch(err){next(err);}});
router.get('/search',permission('inventory.read'),(req,res,next)=>{try{res.json({ok:true,data:data.search(pool,req.igsSiteId,req.query.q)});}catch(err){next(err);}});
router.get('/shelves/:id/items',permission('inventory.read'),(req,res,next)=>{try{res.json({ok:true,data:data.shelfItems(pool,req.igsSiteId,req.params.id,req.query)});}catch(err){next(err);}});
router.post('/mutations',permission('settings.manage'),(req,res,next)=>{try{res.json({ok:true,data:data.mutate(pool,req.igsSiteId,req.body,req.authUser||req.session.user)});}catch(err){next(err);}});
module.exports=router;
