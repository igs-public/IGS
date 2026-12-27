'use strict';

const express = require('express');
const requireSiteAccess = require('../middleware/requireSiteAccess');
const { activeSite } = require('../middleware/site-context');

const router = express.Router();

router.get('/', requireSiteAccess, (req, res) => {
  res.json({ ok: true, data: req.igsSite });
});

router.put('/', requireSiteAccess, async (req, res, next) => {
  try {
    if (req.apiToken) return res.status(403).json({ error: 'API tokens are bound to one site' });
    const siteId = String(req.body?.siteId || req.body?.site_id || '');
    const site = await activeSite(req.app.locals.db, siteId);
    if (!site) return res.status(404).json({ error: 'Active stock site not found' });
    req.session.activeSiteId = site.id;
    await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
    res.json({ ok: true, data: site });
  } catch (err) { next(err); }
});

module.exports = router;
