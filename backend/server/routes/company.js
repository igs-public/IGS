'use strict';

const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');

const LOCAL_COMPANY_ID = 'local-company';
const router = express.Router();

router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT * FROM companies WHERE id = $1 AND deleted_at IS NULL',
      [LOCAL_COMPANY_ID]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Company not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

router.put('/', requirePermission('settings.manage'), async (req, res, next) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Company name required' });
  try {
    const result = await pool.query(
      `UPDATE companies SET name = $2, updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
      [LOCAL_COMPANY_ID, name]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Company not found' });
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
