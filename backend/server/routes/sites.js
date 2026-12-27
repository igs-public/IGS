'use strict';

const crypto = require('crypto');
const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');
const requireSiteAccess = require('../middleware/requireSiteAccess');

const LOCAL_COMPANY_ID = 'local-company';
const LOCAL_MAIN_SITE_ID = 'local-main-site';
const router = express.Router();

function sitePayload(body = {}) {
  return {
    name: String(body.name || '').trim(),
    code: String(body.code || '').trim() || null,
    address: String(body.address || '').trim() || null,
  };
}

router.get('/', requireSiteAccess, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT * FROM sites WHERE company_id = $1 AND deleted_at IS NULL ${req.apiToken ? 'AND id = $2' : ''}
       ORDER BY is_default DESC, name ASC`,
      req.apiToken ? [LOCAL_COMPANY_ID, req.igsSiteId] : [LOCAL_COMPANY_ID]
    );
    res.json({ ok: true, data: result.rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('settings.manage'), async (req, res, next) => {
  const site = sitePayload(req.body);
  if (!site.name) return res.status(400).json({ error: 'Site name required' });
  try {
    const id=req.body.id||crypto.randomUUID();
    if(typeof id!=='string'||id.length>200)return res.status(400).json({error:'Invalid site ID'});
    const existing=pool.query('SELECT * FROM sites WHERE id=$1',[id]).rows[0];
    if(existing){
      if(existing.deleted_at||existing.company_id!==LOCAL_COMPANY_ID||existing.name!==site.name||existing.code!==site.code||existing.address!==site.address)return res.status(409).json({error:'Site ID already used for different data'});
      return res.json({ok:true,data:existing});
    }
    const result=pool.query('INSERT INTO sites(id,company_id,name,code,address) VALUES($1,$2,$3,$4,$5) RETURNING *',[id,LOCAL_COMPANY_ID,site.name,site.code,site.address]);
    res.status(201).json({ok:true,data:result.rows[0]});
  } catch (err) {
    next(err);
  }
});

router.put('/:id', requirePermission('settings.manage'), async (req, res, next) => {
  const site = sitePayload(req.body);
  if (!site.name) return res.status(400).json({ error: 'Site name required' });
  try {
    const result = await pool.query(
      `UPDATE sites SET name = $3, code = $4, address = $5, updated_at = NOW()
       WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL RETURNING *`,
      [req.params.id, LOCAL_COMPANY_ID, site.name, site.code, site.address]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Site not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requirePermission('settings.manage'), async (req, res, next) => {
  if (req.params.id === LOCAL_MAIN_SITE_ID) {
    return res.status(400).json({ error: 'The Main Site cannot be removed' });
  }
  try {
    const result=pool.transaction(()=>{
      const tables=['locations','inventory_lots','inventory_events','inventory_documents','order_history','print_queue','pos_imports','pos_sales','reconciliations'];
      for(const table of tables)if(pool.query(`SELECT 1 FROM ${table} WHERE site_id=$1 AND deleted_at IS NULL LIMIT 1`,[req.params.id]).rows.length)throw Object.assign(new Error('This site still owns stock, shelves or history. Keep the site to preserve access to those records.'),{status:409});
      if(pool.query('SELECT 1 FROM inventory_balances WHERE site_id=$1 AND quantity<>0 LIMIT 1',[req.params.id]).rows.length)throw Object.assign(new Error('Move the remaining stock before removing this site'),{status:409});
      const updated=pool.query('UPDATE sites SET deleted_at=NOW(),updated_at=NOW() WHERE id=$1 AND company_id=$2 AND deleted_at IS NULL RETURNING id',[req.params.id,LOCAL_COMPANY_ID]);
      if(updated.rows.length)pool.query('UPDATE api_tokens SET revoked_at=NOW() WHERE site_id=$1 AND revoked_at IS NULL',[req.params.id]);
      return updated;
    });
    if(!result.rows.length)return res.status(404).json({error:'Site not found'});
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
