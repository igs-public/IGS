'use strict';

const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const requireAuth = require('../middleware/requireAuth');
const requirePermission = require('../middleware/requirePermission');

const router = express.Router();
const BRANDING_SETTING_KEY = 'branding';
const LOGO_ASSET_ID = 'logo';
const DEFAULT_DISPLAY_NAME = 'IGS Inventory';
const MAX_DISPLAY_NAME_LENGTH = 80;
const MAX_LOGO_UPLOAD_BYTES = Number(process.env.IGS_BRANDING_LOGO_UPLOAD_LIMIT || 4 * 1024 * 1024);
const MAX_LOGO_EDGE = Number(process.env.IGS_BRANDING_LOGO_EDGE || 512);
const MAX_LOGO_PIXELS = 20_000_000;
const MAX_OUTPUT_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function normalizeDisplayName(value) {
  if (typeof value !== 'string') throw badRequest('Display name must be text');
  if (/[\x00-\x1F\x7F]/.test(value)) throw badRequest('Display name contains unsupported characters');
  const displayName = value.replace(/\s+/g, ' ').trim();
  if (!displayName) throw badRequest('Display name is required');
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    throw badRequest(`Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer`);
  }
  return displayName;
}

function parseBranding(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

function getStoredBranding(db) {
  const row = db.query('SELECT value FROM settings WHERE key = $1', [BRANDING_SETTING_KEY]).rows[0];
  return parseBranding(row?.value);
}

function getLogoAsset(db) {
  return db.query('SELECT mime_type, data_base64, updated_at FROM branding_assets WHERE id = $1', [LOGO_ASSET_ID]).rows[0] || null;
}

function currentBranding(db) {
  const branding = getStoredBranding(db);
  const logo = getLogoAsset(db);
  return {
    displayName: typeof branding.displayName === 'string' && branding.displayName.trim()
      ? branding.displayName.trim()
      : DEFAULT_DISPLAY_NAME,
    logoUrl: logo ? `/api/branding/logo?v=${encodeURIComponent(logo.updated_at)}` : null,
    logoUpdatedAt: logo?.updated_at || null,
  };
}

function saveDisplayName(db, displayName) {
  const result = db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()
     RETURNING value`,
    [BRANDING_SETTING_KEY, JSON.stringify({ displayName })]
  );
  return parseBranding(result.rows[0]?.value);
}

function uploadError(error) {
  if (!error) return null;
  if (error.code === 'LIMIT_FILE_SIZE') return badRequest('Logo must be 4 MB or smaller');
  error.status = error.status || 400;
  return error;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_LOGO_UPLOAD_BYTES, files: 1 },
  fileFilter(_req, file, callback) {
    if (!ALLOWED_MIME_TYPES.has(String(file.mimetype || '').toLowerCase())) {
      return callback(badRequest('Logo must be a PNG, JPEG, or WebP image'));
    }
    callback(null, true);
  },
});

function handleLogoUpload(req, res, next) {
  upload.single('logo')(req, res, error => next(uploadError(error)));
}

async function sanitizeLogo(file) {
  if (!file?.buffer?.length) throw badRequest('Logo file is required');
  try {
    const image = sharp(file.buffer, { failOn: 'truncated', limitInputPixels: MAX_LOGO_PIXELS, animated: false });
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height) throw badRequest('Logo image has no dimensions');
    const output = await image
      .rotate()
      .resize({ width: MAX_LOGO_EDGE, height: MAX_LOGO_EDGE, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9, palette: true, effort: 8 })
      .toBuffer();
    if (!output.length || output.length > MAX_OUTPUT_LOGO_BYTES) {
      throw badRequest('Logo is too complex after processing; use a smaller image');
    }
    return output;
  } catch (error) {
    if (error?.status) throw error;
    throw badRequest('Logo must be a valid PNG, JPEG, or WebP image');
  }
}

function isCanonicalBase64(value) {
  if (typeof value !== 'string' || !value.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try { return Buffer.from(value, 'base64').toString('base64') === value; } catch { return false; }
}

// Public: login, loading, phone, and the self-hosted web client can render the installation brand.
router.get('/', (req, res, next) => {
  try {
    res.json({ ok: true, data: currentBranding(req.app.locals.db) });
  } catch (error) { next(error); }
});

router.get('/logo', (req, res, next) => {
  try {
    const logo = getLogoAsset(req.app.locals.db);
    if (!logo || !isCanonicalBase64(logo.data_base64)) return res.status(404).json({ error: 'Brand logo not found' });
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type('image/png');
    res.send(Buffer.from(logo.data_base64, 'base64'));
  } catch (error) { next(error); }
});

router.put('/', requireAuth, requirePermission('settings.manage'), (req, res, next) => {
  try {
    const displayName = normalizeDisplayName(req.body?.displayName);
    saveDisplayName(req.app.locals.db, displayName);
    res.json({ ok: true, data: currentBranding(req.app.locals.db) });
  } catch (error) { next(error); }
});

router.post('/logo', requireAuth, requirePermission('settings.manage'), handleLogoUpload, async (req, res, next) => {
  try {
    const output = await sanitizeLogo(req.file);
    req.app.locals.db.query(
      `INSERT INTO branding_assets (id, mime_type, data_base64, updated_at) VALUES ($1, $2, $3, NOW())
       ON CONFLICT (id) DO UPDATE SET mime_type = $2, data_base64 = $3, updated_at = NOW()`,
      [LOGO_ASSET_ID, 'image/png', output.toString('base64')]
    );
    res.json({ ok: true, data: currentBranding(req.app.locals.db) });
  } catch (error) { next(error); }
});

router.delete('/logo', requireAuth, requirePermission('settings.manage'), (req, res, next) => {
  try {
    req.app.locals.db.query('DELETE FROM branding_assets WHERE id = $1', [LOGO_ASSET_ID]);
    res.json({ ok: true, data: currentBranding(req.app.locals.db) });
  } catch (error) { next(error); }
});

module.exports = router;
