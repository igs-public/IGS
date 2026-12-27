'use strict';

const { Store } = require('express-session');

class SqliteSessionStore extends Store {
  constructor(pool) {
    super();
    this.pool = pool;
    pool.exec('CREATE TABLE IF NOT EXISTS session (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expire TEXT NOT NULL)');
  }

  get(sid, callback) {
    try {
      const { rows } = this.pool.query('SELECT sess, expire FROM session WHERE sid = $1', [sid]);
      const row = rows[0];
      if (!row) return callback(null, null);
      if (new Date(row.expire).getTime() <= Date.now()) return this.destroy(sid, err => callback(err, null));
      callback(null, typeof row.sess === 'string' ? JSON.parse(row.sess) : row.sess);
    } catch (err) { callback(err); }
  }

  set(sid, value, callback = () => {}) {
    try {
      const expire = new Date(value.cookie?.expires || Date.now() + 7 * 86400000).toISOString();
      this.pool.query('DELETE FROM session WHERE expire <= $1', [new Date().toISOString()]);
      this.pool.query('INSERT INTO session (sid, sess, expire) VALUES ($1,$2,$3) ON CONFLICT (sid) DO UPDATE SET sess=$2, expire=$3', [sid, JSON.stringify(value), expire]);
      callback(null);
    } catch (err) { callback(err); }
  }

  touch(sid, value, callback = () => {}) {
    try {
      const expire = new Date(value.cookie?.expires || Date.now() + 7 * 86400000).toISOString();
      this.pool.query('UPDATE session SET expire=$2 WHERE sid=$1', [sid, expire]);
      callback(null);
    } catch (err) { callback(err); }
  }

  destroy(sid, callback = () => {}) {
    try {
      this.pool.query('DELETE FROM session WHERE sid=$1', [sid]);
      callback(null);
    } catch (err) { callback(err); }
  }
}

module.exports = SqliteSessionStore;
