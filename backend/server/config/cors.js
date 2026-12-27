'use strict';

function allowedCorsOrigins(value = process.env.IGS_CORS_ORIGINS || '') {
  return new Set(String(value).split(',').map(origin => origin.trim()).filter(Boolean));
}

function createCorsMiddleware(origins = allowedCorsOrigins()) {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (!origin || !origins.has(origin)) return next();
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Requested-With, X-CSRF-Token');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

module.exports = { allowedCorsOrigins, createCorsMiddleware };
