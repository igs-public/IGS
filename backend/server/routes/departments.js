'use strict';

const crypto = require('crypto');
const express = require('express');
const pool = require('../db/pool');
const requirePermission = require('../middleware/requirePermission');

const router = express.Router();

function cleanText(value, label, max = 120) {
  const text = String(value || '').trim();
  if (!text) {
    const err = new Error(`${label} is required`);
    err.status = 400;
    throw err;
  }
  if (text.length > max) {
    const err = new Error(`${label} must be ${max} characters or fewer`);
    err.status = 400;
    throw err;
  }
  return text;
}

async function assertParent(parentId, selfId = null) {
  if (!parentId) return null;
  if (parentId === selfId) {
    const err = new Error('A department cannot be its own parent');
    err.status = 400;
    throw err;
  }
  const result = await pool.query(
    'SELECT id, parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL AND active = 1',
    [parentId]
  );
  if (!result.rows.length || result.rows[0].parent_id) {
    const err = new Error('Subdepartments must belong to an active top-level department');
    err.status = 400;
    throw err;
  }
  return parentId;
}

function uniqueError(err) {
  if (!/unique constraint/i.test(err.message || '')) return err;
  const conflict = new Error('Department code or name is already in use');
  conflict.status = 409;
  return conflict;
}

router.get('/', requirePermission('inventory.read'), async (req, res, next) => {
  try {
    const includeInactive = req.query.include_inactive === 'true';
    const result = await pool.query(
      `SELECT id, code, name, parent_id, active, created_at, updated_at
         FROM departments
        WHERE deleted_at IS NULL${includeInactive ? '' : ' AND active = 1'}
        ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, code COLLATE NOCASE`,
      []
    );
    res.json({ ok: true, data: result.rows });
  } catch (err) {
    next(err);
  }
});

router.post('/', requirePermission('settings.manage'), async (req, res, next) => {
  try {
    const code = cleanText(req.body?.code, 'Code', 32);
    const name = cleanText(req.body?.name, 'Name');
    const parentId = await assertParent(req.body?.parentId ?? req.body?.parent_id ?? null);
    const result = await pool.query(
      `INSERT INTO departments (id, code, name, parent_id, active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, code, name, parent_id, active, created_at, updated_at`,
      [crypto.randomUUID(), code, name, parentId, req.body?.active === false ? 0 : 1]
    );
    res.status(201).json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(uniqueError(err));
  }
});

router.put('/:id', requirePermission('settings.manage'), async (req, res, next) => {
  try {
    const existing = await pool.query('SELECT * FROM departments WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
    if (!existing.rows.length) return res.status(404).json({ error: 'Department not found' });
    const current = existing.rows[0];
    const code = req.body?.code === undefined ? current.code : cleanText(req.body.code, 'Code', 32);
    const name = req.body?.name === undefined ? current.name : cleanText(req.body.name, 'Name');
    const parentId = req.body?.parentId === undefined && req.body?.parent_id === undefined
      ? current.parent_id
      : await assertParent(req.body?.parentId ?? req.body?.parent_id ?? null, current.id);
    if (parentId && !current.parent_id) {
      const children = await pool.query(
        'SELECT 1 FROM departments WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1',
        [current.id]
      );
      if (children.rows.length) {
        return res.status(409).json({ error: 'Move or delete subdepartments before making this department a subdepartment' });
      }
    }
    const result = await pool.query(
      `UPDATE departments
          SET code = $2, name = $3, parent_id = $4, active = $5, updated_at = NOW()
        WHERE id = $1
        RETURNING id, code, name, parent_id, active, created_at, updated_at`,
      [current.id, code, name, parentId, req.body?.active === undefined ? current.active : (req.body.active ? 1 : 0)]
    );
    res.json({ ok: true, data: result.rows[0] });
  } catch (err) {
    next(uniqueError(err));
  }
});

router.delete('/:id', requirePermission('settings.manage'), async (req, res, next) => {
  try {
    const unassignItems = req.query.unassign_items === 'true';
    const outcome = pool.transaction(() => {
      const existing = pool.query('SELECT id, parent_id FROM departments WHERE id = $1 AND deleted_at IS NULL', [req.params.id]);
      if (!existing.rows.length) return { missing: true };
      const current = existing.rows[0];
      const children = pool.query('SELECT 1 FROM departments WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1', [current.id]);
      if (children.rows.length) return { hasChildren: true };
      const items = pool.query(
        req.app?.locals?.v3 ? 'SELECT id FROM items WHERE department_id=$1' : 'SELECT id FROM items WHERE deleted_at IS NULL AND (department_id = $1 OR subdepartment_id = $1)',
        [current.id]
      );
      if (items.rows.length && !unassignItems) return { itemCount: items.rows.length };
      if (items.rows.length && req.app?.locals?.v3) {
        pool.query('UPDATE items SET department_id=NULL WHERE department_id=$1',[current.id]);
      } else if (items.rows.length) {
        if (current.parent_id) {
          pool.query('UPDATE items SET subdepartment_id = NULL, updated_at = NOW() WHERE deleted_at IS NULL AND subdepartment_id = $1', [current.id]);
        } else {
          pool.query('UPDATE items SET department_id = NULL, subdepartment_id = NULL, updated_at = NOW() WHERE deleted_at IS NULL AND department_id = $1', [current.id]);
        }
      }
      pool.query(
        'UPDATE departments SET active = 0, deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
        [current.id]
      );
      return { unassigned: items.rows.length };
    });
    if (outcome.missing) return res.status(404).json({ error: 'Department not found' });
    if (outcome.hasChildren) return res.status(409).json({ error: 'Remove or reassign subdepartments before removing this department', errorCode: 'DEPARTMENT_HAS_SUBDEPARTMENTS' });
    if (outcome.itemCount) return res.status(409).json({ error: `${outcome.itemCount} active item${outcome.itemCount === 1 ? ' is' : 's are'} assigned to this department`, errorCode: 'DEPARTMENT_HAS_ITEMS' });
    res.json({ ok: true, unassigned: outcome.unassigned });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
