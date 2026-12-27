'use strict';
const express = require('express');
const pool    = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const router  = express.Router();

const page = require('./settings-page');
const {hasPermission}=require('../auth/permissions');
const {isAuthDisabled}=require('../auth/runtime');
router.get('/page',(req,res,next)=>{
 const user=req.authUser||req.session?.user;
 if(!isAuthDisabled()&&!hasPermission(user,'settings.manage')&&!hasPermission(user,'print.manage'))return res.status(403).json({error:'Missing settings or print permission'});
 try{res.json({ok:true,data:page.snapshot(pool,!isAuthDisabled()&&!hasPermission(user,'settings.manage'))});}catch(err){next(err);}
});
router.post('/batch',requirePermission('settings.manage'),(req,res,next)=>{try{res.json({ok:true,data:page.batch(pool,req.body,(req.authUser||req.session.user).id)});}catch(err){next(err);}});
router.get('/organization',requirePermission('settings.manage'),(req,res,next)=>{try{res.json({ok:true,data:{company:pool.query("SELECT * FROM companies WHERE id='local-company'").rows[0],sites:pool.query("SELECT * FROM sites WHERE company_id='local-company' AND deleted_at IS NULL ORDER BY is_default DESC,name,id").rows}});}catch(err){next(err);}});
router.get('/departments',requirePermission('settings.manage'),(req,res,next)=>{try{res.json({ok:true,data:pool.query('SELECT * FROM departments WHERE deleted_at IS NULL AND active=1 ORDER BY parent_id,code COLLATE NOCASE,id').rows});}catch(err){next(err);}});
router.get('/suppliers',requirePermission('settings.manage'),(req,res,next)=>{try{res.json({ok:true,data:page.suppliers(pool,req.query)});}catch(err){next(err);}});

// GET /api/settings
router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const result = await pool.query('SELECT key, value, updated_at FROM settings ORDER BY key');
    const settings = {};
    for (const row of result.rows) settings[row.key] = row.value;
    res.json({ ok: true, data: settings });
  } catch (err) {
    next(err);
  }
});

// PUT /api/settings/:key
router.put('/:key', requirePermission('settings.manage'), async (req, res, next) => {
  const { value } = req.body;
  if (value === undefined) return res.status(400).json({ error: 'value required' });
  try {
    page.validate(req.params.key,value);
    const result = await pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()
       RETURNING *`,
      [req.params.key, JSON.stringify(value)]
    );
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
