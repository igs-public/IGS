'use strict';

const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const router = express.Router();

function backupStatus(db) {
  const dataDir = process.env.IGS_DATA_DIR || path.dirname(db.filename || '');
  if (!dataDir) return null;
  try {
    const status = JSON.parse(fs.readFileSync(path.join(dataDir, '.igs-backup-status.json'), 'utf8'));
    return typeof status === 'object' && status ? status : null;
  } catch { return null; }
}

async function tokenSummary(db) {
  const now = new Date().toISOString();
  const warning = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
  const { rows } = await db.query(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $1) THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at > $1 AND expires_at <= $2 THEN 1 ELSE 0 END) AS expiring_soon,
            SUM(CASE WHEN expires_at IS NOT NULL AND expires_at <= $1 THEN 1 ELSE 0 END) AS expired,
            SUM(CASE WHEN revoked_at IS NOT NULL THEN 1 ELSE 0 END) AS revoked
       FROM api_tokens`,
    [now, warning]
  );
  const summary = rows[0] || {};
  return Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value || 0)]));
}

function configuredSecret(name, minLength = 32) {
  const value = String(process.env[name] || '');
  return { configured: value.length >= minLength, length: value.length };
}

async function accountSummary(db) {
  const { rows } = await db.query(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN active=1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS active,
            SUM(CASE WHEN active=1 AND deleted_at IS NULL AND permissions LIKE '%"*"%' THEN 1 ELSE 0 END) AS full_admins
       FROM users`
  );
  const summary = rows[0] || {};
  return Object.fromEntries(Object.entries(summary).map(([key, value]) => [key, Number(value || 0)]));
}

router.get('/summary',(req,res,next)=>{try{
 const db=req.app.locals.db,counts=db.query(`SELECT COUNT(*) serverLogs,SUM(CASE WHEN level='error' THEN 1 ELSE 0 END) errorLog,SUM(CASE WHEN scope IN ('client:sync','sync') THEN 1 ELSE 0 END) syncEventLog,SUM(CASE WHEN scope IN ('client:perf','perf') THEN 1 ELSE 0 END) perfLog FROM app_logs`).rows[0];
 const tables={items:'items',batches:'inventory_lots',suppliers:'suppliers',sites:'sites',departments:'departments',stockLog:'inventory_events',printQueue:'print_queue',users:'users'};
 const records={};for(const [name,table]of Object.entries(tables))records[name]=db.query(`SELECT COUNT(*) n FROM ${table} WHERE deleted_at IS NULL`).rows[0].n;
 res.json({ok:true,data:{...Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,Number(v||0)])),errorLog_archive:0,syncEventLog_archive:0,perfLog_archive:0,records}});
}catch(err){next(err);}});
router.get('/retention',(req,res,next)=>{try{
 const db=req.app.locals.db,definitions=[['retentionStockLog','Stock activity','inventory_events',''],['retentionDiscards','Discards','inventory_events'," AND type='discard'"],['retentionConsumption','Usage / Consumption','inventory_events'," AND type='consumption'"],['retentionSyncLog','Sync events','app_logs'," AND scope IN ('client:sync','sync')"]];
 const rows=definitions.map(([key,label,table,filter])=>{const days=db.query('SELECT value FROM settings WHERE key=$1',[key]).rows[0]?.value;const threshold=Number.isInteger(days)&&days>=7&&days<=3650?days:null;
 const date=new Date(Date.now()-(threshold||0)*86400000).toISOString();return{key,label,days:threshold,older:threshold?db.query(`SELECT COUNT(*) n FROM ${table} WHERE created_at<$1${filter}`,[date]).rows[0].n:0};});
 res.json({ok:true,data:{mode:'review',rows,message:'All history stays in SQLite. This review does not move or delete records.'}});
}catch(err){next(err);}});

router.get('/status', async (req, res, next) => {
  try {
    const db = req.app.locals.db;
    const { rows } = await db.query('SELECT NOW() AS time');
    const tokens = await tokenSummary(db);
    const accounts = await accountSummary(db);
    res.json({
      ok: true,
      data: {
        appVersion: req.app.locals.appVersion,
        database: { ready: true, storage: require('../services/maintenance').storage(db.filename), time: rows[0]?.time || null },
        activeApiWrites: req.app.locals.activeApiWrites || 0,
        backup: backupStatus(db),
        automaticBackup: req.app.locals.automaticBackup || { enabled: false },
        apiTokens: tokens,
        accounts,
        security: {
          sessionSecret: configuredSecret('SESSION_SECRET'),
          bootstrapToken: configuredSecret('IGS_BOOTSTRAP_TOKEN'),
          csrfProtection: process.env.IGS_CSRF_PROTECTION !== 'false',
          secureCookies: Boolean(req.session?.cookie?.secure),
          trustProxy: process.env.TRUST_PROXY === 'true',
        },
        deployment: { tenancy: 'single-company', companyId: 'local-company' },
      },
    });
  } catch (err) { next(err); }
});

router.get('/logs', async (req, res, next) => {
  try {
    const db = req.app.locals.db;
    const limit = Math.max(1, Math.min(Math.trunc(Number(req.query.limit)) || 100, 500));
    const where = [];
    const params = [];
    if (req.query.scope) {
      params.push(String(req.query.scope).slice(0, 80));
      if(['client:sync','client:perf'].includes(params[params.length-1])){params.push(params[params.length-1].slice(7));where.push(`scope IN ($${params.length-1},$${params.length})`);}else where.push(`scope = $${params.length}`);
    }
    if (req.query.level) {
      params.push(String(req.query.level).slice(0, 20));
      where.push(`level = $${params.length}`);
    }
    params.push(limit);
    const { rows } = await db.query(
      `SELECT al.id, al.scope, al.level, al.message, al.detail, al.user_agent, al.ip,
              al.user_id, al.page, al.action, al.request_id, al.created_at,
              u.username AS user_username, u.display_name AS user_display_name
         FROM app_logs al
         LEFT JOIN users u ON u.id = al.user_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY al.created_at DESC
        LIMIT $${params.length}`,
      params
    );
    res.json({ ok: true, data: rows.map(row => ({ ...row, errorCode: String(row.id).padStart(6, '0') })) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
