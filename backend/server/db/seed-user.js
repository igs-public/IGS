'use strict';
require('dotenv').config({ path: __dirname + '/../.env' });
const bcrypt = require('bcryptjs');
const pool   = require('./pool');

async function seedUser() {
  const username = process.argv[2] || 'admin';
  const password = process.argv[3];

  if (!password) {
    console.error('Usage: node seed-user.js <username> <password>');
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users (username, password_hash)
     VALUES ($1, $2)
     ON CONFLICT (username) DO UPDATE SET password_hash = $2, updated_at = NOW()`,
    [username.toLowerCase(), hash]
  );

  console.log(`[seed] User "${username}" created/updated.`);
  if (typeof pool.close === 'function') pool.close();
}

seedUser().catch((err) => { console.error(err); process.exit(1); });
