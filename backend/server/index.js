'use strict';
require('dotenv').config();

const express = require('express');
const morgan  = require('morgan');
const crypto = require('crypto');
const { isAuthDisabled } = require('./auth/runtime');
const { apiMetadata } = require('./api-contract');
const perf = require('./performance');
const metrics = require('./metrics');

const PORT = process.env.PORT || 3000;
const DISABLE_AUTH = isAuthDisabled();

const { allowedCorsOrigins, createCorsMiddleware } = require('./config/cors');

process.on('uncaughtException', (err) => {
  console.error('[process] Uncaught exception:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[process] Unhandled rejection:', reason);
});

function formatErrorCode(id) {
  const numericId = Number(id);
  return Number.isSafeInteger(numericId) && numericId > 0 ? String(numericId).padStart(6, '0') : '';
}

function requestLogContext(req, detail = {}) {
  const user = req.authUser || req.session?.user || null;
  const userId = req.authUserId || req.session?.userId || user?.id || null;
  return {
    userId: userId != null && userId !== '' && Number.isSafeInteger(Number(userId)) ? Number(userId) : null,
    page: String(detail.page || req.get?.('X-IGS-Page') || '').slice(0, 160),
    action: String(detail.action || `${req.method || 'REQUEST'} ${req.path || ''}`).slice(0, 160),
    requestId: String(detail.requestId || req.requestId || '').slice(0, 80),
    user: user ? { id: user.id, username: user.username, displayName: user.displayName, role: user.role } : null,
  };
}

async function writeAppLog(pool, { scope = 'server', level = 'info', message = '', detail = {}, userAgent = '', ip = '', userId = null, page = '', action = '', requestId = '' }) {
  try {
    const result = await pool.query(
      `INSERT INTO app_logs (scope, level, message, detail, user_agent, ip, user_id, page, action, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        String(scope).slice(0, 80),
        String(level).slice(0, 20),
        String(message || '').slice(0, 1000),
        JSON.stringify(detail || {}),
        String(userAgent || '').slice(0, 300),
        String(ip || '').slice(0, 80),
        userId == null ? null : Number(userId),
        String(page || '').slice(0, 160),
        String(action || '').slice(0, 160),
        String(requestId || '').slice(0, 80),
      ]
    );
    const id = result?.rows?.[0]?.id ?? result?.lastID ?? null;
    return { id, errorCode: formatErrorCode(id) };
  } catch (err) {
    console.warn('[app-log] failed to write log:', err.message);
    return { id: null, errorCode: '' };
  }
}

// ── Wait for DB to accept connections ──────────────────────────────────────────────────
async function waitForDb(pool, retries = 30, delayMs = 1000) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query('SELECT 1');
      console.log('[startup] DB connection established.');
      return;
    } catch (err) {
      console.log(`[startup] Waiting for DB... (attempt ${i}/${retries}): ${err.message}`);
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  console.error('[startup] Could not connect to DB after maximum retries. Exiting.');
  process.exit(1);
}

function reportAccountSetup(pool) {
  if (!pool.query('SELECT 1 FROM users LIMIT 1').rowCount) {
    console.log('[startup] No users found. First-run admin setup is required.');
  }
}

function createApp(options = {}) {
  const app = express();
  const appVersion = options.appVersion || process.env.IGS_APP_VERSION || require('./package.json').version;
  const pool = options.db || require('./db/pool');
  app.locals.appVersion = appVersion;
  if (options.v3) app.locals.v3 = options.v3;
  const databaseVersion = options.v3?.db.prepare('PRAGMA user_version').get().user_version;

  if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);

  app.get('/metrics', async (req, res) => {
    if (!metrics.enabled()) return res.sendStatus(404);
    const expectedToken = String(process.env.IGS_METRICS_TOKEN || '');
    if (!expectedToken || req.get('authorization') !== `Bearer ${expectedToken}`) return res.sendStatus(401);
    let databaseReady = false;
    try {
      await pool.query('SELECT 1');
      databaseReady = true;
    } catch {}
    res.type('text/plain; version=0.0.4; charset=utf-8');
    res.send(metrics.render({ activeApiWrites: app.locals.activeApiWrites, databaseReady }));
  });

  // ── Security headers ──────────────────────────────────────────────────────────────────
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options',  'nosniff');
    res.setHeader('X-Frame-Options',         'SAMEORIGIN');
    res.setHeader('Referrer-Policy',         'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection',        '1; mode=block');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
      "style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob:; " +
      "connect-src 'self'; " +
      "font-src 'self'; " +
      "worker-src 'self' blob:"
    );
    next();
  });

  // ── HTTP request logging ────────────────────────────────────────────────────────────
  // Never log raw URLs, referrers, user agents or request headers.
  app.use(morgan((tokens, req, res) => [
    tokens.method(req, res), req.path, tokens.status(req, res) || '-',
    tokens['response-time'](req, res) || '-', 'ms',
  ].join(' '), { stream: options.accessLogStream || process.stdout }));

  // ── Body parser (API routes) ────────────────────────────────────────────────────────────
  app.use('/api', createCorsMiddleware());
  const parseJson = express.json({ limit: process.env.IGS_JSON_LIMIT || '25mb' });
  app.use('/api', (req, res, next) => ['/backup/restore', '/backup/restore-archive'].includes(req.path) ? next() : parseJson(req, res, next));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // ── Session middleware ─────────────────────────────────────────────────────────────────
  const sessionMiddleware = options.sessionMiddleware || (options.sessionCookieSecure === undefined
    ? require('./middleware/session')
    : require('./middleware/session').createSessionMiddleware({ secure: options.sessionCookieSecure }));
  app.use(sessionMiddleware);
  const requireAuth = require('./middleware/requireAuth');

  app.use('/api', (req, res, next) => {
    const requestId = crypto.randomUUID();
    const startMs = perf.nowMs();
    req.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    res.once('finish', () => {
      perf.logRequest({
        requestId,
        method: req.method,
        path: req.route?.path ? req.baseUrl + req.route.path : req.path,
        status: res.statusCode,
        durationMs: perf.durationMs(startMs),
        bytes: Number(res.getHeader('content-length') || 0),
      });
      metrics.observeHttp({ status: res.statusCode, duration: perf.durationMs(startMs) });
    });
    const json = res.json.bind(res);
    res.json = body => {
      const failures = Array.isArray(body?.errors) ? body.errors : [];
      if ((res.statusCode >= 500 || failures.length) && !req._errorLogged && req.path !== '/client-log') {
        req._errorLogged = true;
        const trace = requestLogContext(req, { requestId, action: `${req.method} ${req.path}` });
        writeAppLog(pool, { level: 'error', message: body?.error || 'Request completed with record errors', detail: { requestId, method: req.method, path: req.path, status: res.statusCode, failedRecords: failures.length, user: trace.user }, ip: req.ip, ...trace });
      }
      return json(res.statusCode >= 400 && body && typeof body === 'object' ? { ...body, ok: false, requestId } : body);
    };
    next();
  });

  const { csrfProtection, ensureCsrfToken, isCsrfProtectionEnabled } = require('./middleware/csrf');
  app.use('/api', csrfProtection);
  app.get('/api/auth/csrf', (req, res) => {
    res.json({ ok: true, data: { token: ensureCsrfToken(req) } });
  });

  // ── DB pool ───────────────────────────────────────────────────────────────────────
  app.locals.db = pool;

  for (const route of ['health', 'ready']) {
    app.get('/api/' + route, async (req, res, next) => {
      try {
        const result = await pool.query('SELECT NOW() AS time');
        res.json({ ok: true, ...(route === 'ready' ? { ready: true } : {}),
          db_time: result.rows[0].time, app_version: appVersion, database_version: databaseVersion });
      } catch (err) {
        if (route === 'ready') err.status = 503;
        next(err);
      }
    });
  }

  app.get('/api/meta', (req, res) => {
    res.json({ ok: true, data: apiMetadata({ appVersion, csrfProtected: isCsrfProtectionEnabled() }) });
  });

  app.post('/api/client-log', requireAuth, async (req, res, next) => {
    const body = req.body || {};
    const scope = String(body.scope || 'client').slice(0, 40);
    const level = String(body.level || 'info').slice(0, 12);
    const message = String(body.message || '').slice(0, 300);
    const detail = body.detail == null ? '' : JSON.stringify(body.detail).slice(0, 500);
    const ua = String(req.get('user-agent') || '').includes('iPhone') ? 'iPhone' : req.ip;
    console.log(`[client:${scope}:${level}:${ua}] ${message}${detail ? ' ' + detail : ''}`);
    try {
      const clientDetail = body.detail || {};
      const traceDetail = clientDetail.extra && typeof clientDetail.extra === 'object' ? clientDetail.extra : clientDetail;
      const trace = requestLogContext(req, {
        page: traceDetail.page,
        action: traceDetail.action || clientDetail.source || scope,
        requestId: traceDetail.requestId,
      });
      const result = await writeAppLog(pool, {
        scope: `client:${scope}`,
        level,
        message,
        detail: { ...clientDetail, user: trace.user },
        userAgent: req.get('user-agent') || '',
        ip: req.ip,
        ...trace,
      });
      res.json({ ok: true, data: result });
    } catch (err) { next(err); }
  });

  // ── Auth routes (public — no guard) ───────────────────────────────────────────────────
  app.locals.activeApiWrites = 0;
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !['/backup/restore', '/backup/restore-archive'].includes(req.path)) {
      app.locals.activeApiWrites++;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        app.locals.activeApiWrites--;
      };
      res.once('finish', release);
      res.once('close', release);
    }
    next();
  });
  require('./routes/register')(app, requireAuth);

  app.use((req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

  app.use(async (err, req, res, next) => {
    const uploadStatus = err.code === 'LIMIT_FILE_SIZE'
      ? 413
      : (typeof err.code === 'string' && err.code.startsWith('LIMIT_') ? 400 : 0);
    const status = Number(err.status) || uploadStatus || 500;
    const unexpected = status >= 500;
    if (unexpected) console.error('[server] Unhandled request error:', err);
    let errorLog = { errorCode: '' };
    if (!req._errorLogged && unexpected) {
      const trace = requestLogContext(req, { action: `${req.method} ${req.path}` });
      errorLog = await writeAppLog(pool, {
        scope: 'server',
        level: 'error',
        message: err.message || 'Unhandled request error',
        detail: { requestId: req.requestId, stack: err.stack, method: req.method, path: req.path, user: trace.user },
        userAgent: req.get('user-agent') || '',
        ip: req.ip,
        ...trace,
      });
    }
    req._errorLogged = true;
    if (res.headersSent) return next(err);
    res.status(status).json({
      ok: false,
      error: unexpected
        ? 'An unexpected server error occurred'
        : (err.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file is too large' : (err.message || 'Request failed')),
      requestId: req.requestId,
      errorCode: errorLog.errorCode || undefined,
    });
  });

  return app;
}

async function startServer(options = {}) {
  const pool = options.db || require('./db/pool');
  const port = options.port ?? PORT;
  const host = options.host;
  const app = await prepareApp({ ...options, db: pool });
  if (options.localSetupDir) {
    app.locals.localSetup = require('./auth/bootstrap').createLocalSetup(pool, options.localSetupDir);
  }
  if (options.automaticBackups) {
    app.locals.automaticBackup = require('./services/auto-backup').startBackups(pool);
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      if (DISABLE_AUTH) console.warn('[startup] ⚠️  AUTH IS DISABLED — do not use in production!');
      const address = server.address();
      const shownHost = host || 'localhost';
      const shownPort = typeof address === 'object' && address ? address.port : port;
      console.log(`IGS Inventory server running on http://${shownHost}:${shownPort}`);
      resolve(server);
    });
    server.on('error', reject);
  });
}

function closeServer(server, pool, { timeoutMs = 10_000 } = {}) {
  return new Promise(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(forceTimer);
      try { pool?.checkpoint?.(); } catch (err) { console.warn('[shutdown] SQLite checkpoint failed:', err.message); }
      try { pool?.close?.(); } catch (err) { console.warn('[shutdown] SQLite close failed:', err.message); }
      resolve();
    };
    const forceTimer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, timeoutMs);
    forceTimer.unref?.();
    server.closeIdleConnections?.();
    server.close(finish);
  });
}

function installSignalHandlers(server, pool) {
  let shuttingDown = false;
  const shutdown = signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] Received ${signal}; draining HTTP requests.`);
    closeServer(server, pool).then(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  return shutdown;
}

async function prepareApp(options = {}) {
  const pool = options.db || require('./db/pool');
  const { initializeDatabase } = require('./db/initialize');
  const app = createApp({ ...options, db: pool });
  await waitForDb(pool);
  if (!options.v3) await initializeDatabase(pool);
  reportAccountSetup(pool);
  return app;
}

// Start after the database schema and local defaults are ready.
if (require.main === module) {
  startServer({ automaticBackups: true, localSetupDir: process.env.IGS_LOCAL_SETUP_DIR }).then(server => {
    installSignalHandlers(server, require('./db/pool'));
  }).catch((err) => {
    console.error('[startup] Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { allowedCorsOrigins, closeServer, createCorsMiddleware, createApp, formatErrorCode, installSignalHandlers, prepareApp, startServer, waitForDb, reportAccountSetup, writeAppLog };
