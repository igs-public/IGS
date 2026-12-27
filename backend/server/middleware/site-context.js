'use strict';

const LOCAL_COMPANY_ID = 'local-company';
const LOCAL_MAIN_SITE_ID = 'local-main-site';
const READ_PATHS = new Set(['/inventory_lots', '/locations', '/item-locations', '/stock', '/consumption', '/discards', '/invoices']);
const WRITE_PATHS = new Set(['/inventory_lots', '/locations', '/item-locations', '/stock', '/consumption', '/discards', '/invoices', '/inventory-operations']);

async function activeSite(db, requestedId) {
  const id = String(requestedId || '');
  const result = await db.query(
    `SELECT id, company_id, name, code, is_default
       FROM sites
      WHERE id=$1 AND company_id=$2 AND active=1 AND deleted_at IS NULL`,
    [id, LOCAL_COMPANY_ID]
  );
  return result.rows[0] || null;
}

async function defaultSite(db) {
  const result = await db.query(
    `SELECT id, company_id, name, code, is_default
       FROM sites
      WHERE company_id=$1 AND active=1 AND deleted_at IS NULL
      ORDER BY is_default DESC, name ASC LIMIT 1`,
    [LOCAL_COMPANY_ID]
  );
  return result.rows[0] || null;
}

function requestedSiteId(req) {
  return req.body?.siteId || req.body?.site_id || req.query?.site_id || req.query?.siteId;
}

function rejectMismatch(req, res, next) {
  if (req.path.toLowerCase().replace(/\/+$/, '') === '/site-context') return next();
  const requested = requestedSiteId(req);
  if (requested && String(requested) !== String(req.igsSiteId)) {
    return res.status(403).json({ error: 'Request site does not match the active site' });
  }
  const rootPath = '/' + String(req.path || '').toLowerCase().split('/').filter(Boolean)[0];
  if (req.apiToken && ['/pos', '/orders'].includes(rootPath)) {
    return res.status(403).json({ error: 'Site-bound tokens cannot access company-wide reports' });
  }
  if (['GET', 'HEAD'].includes(req.method) && READ_PATHS.has(rootPath)) req.query.site_id = req.igsSiteId;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && WRITE_PATHS.has(rootPath) && req.body && typeof req.body === 'object') {
    if (rootPath === '/inventory-operations') req.body.siteId = req.igsSiteId;
    else req.body.site_id = req.igsSiteId;
  }
  next();
}

async function attachSiteContext(req, res, next) {
  try {
    const db = req.app.locals.db;
    let site = await activeSite(db, req.apiToken?.siteId || req.session.activeSiteId);
    if (!site && req.apiToken) return res.status(403).json({ error: 'API token site is unavailable' });
    if (!site) site = await defaultSite(db);
    if (!site) return res.status(503).json({ error: 'No active stock site is configured' });
    req.igsSiteId = site.id;
    req.igsSite = site;
    if (!req.apiToken && req.session.activeSiteId !== site.id) req.session.activeSiteId = site.id;
    return rejectMismatch(req, res, next);
  } catch (err) { return next(err); }
}

module.exports = { LOCAL_COMPANY_ID, LOCAL_MAIN_SITE_ID, activeSite, defaultSite, attachSiteContext };
