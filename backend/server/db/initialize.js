'use strict';

async function initializeDatabase(pool) {
  const { initializeSqliteDatabase } = require('./sqlite/initialize');
  initializeSqliteDatabase(pool);
}

module.exports = { initializeDatabase };
