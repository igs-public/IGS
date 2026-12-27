'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openStore(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const application = db.prepare('PRAGMA application_id').get().application_id;
    if (!version && !application && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec('BEGIN IMMEDIATE');
      db.exec(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));
      db.exec('COMMIT');
    } else if (version !== 3 || application !== 1229411123) {
      throw new Error('Expected a fresh directory or an IGS v3 database');
    }
    db.prepare('SELECT id,quantity_change FROM stock_movements LIMIT 0').all();
    db.exec('BEGIN IMMEDIATE');
    db.exec(fs.readFileSync(path.join(__dirname,'workspace.sql'),'utf8'));
    db.exec('COMMIT');
    db.exec('PRAGMA journal_mode=WAL');
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

module.exports = { openStore };
