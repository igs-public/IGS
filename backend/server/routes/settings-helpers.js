'use strict';

function normalizeCategory(value) {
  return String(value || '').trim();
}

function mergeList(existing, additions) {
  const merged = [];
  const seen = new Set();
  for (const value of [...(existing || []), ...(additions || [])]) {
    const category = normalizeCategory(value);
    if (!category) continue;
    const key = category.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(category);
  }
  return merged;
}

function readSettingArray(db, key) {
  const row = db.query('SELECT value FROM settings WHERE key=$1', [key]).rows[0];
  if (!row) return [];
  if (Array.isArray(row.value)) return row.value;
  try {
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveSetting(db, key, value) {
  db.query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}

function mergeSettingArray(db, key, additions) {
  const next = mergeList(readSettingArray(db, key), additions);
  if (!next.length) return next;
  saveSetting(db, key, next);
  return next;
}

function syncCategoriesFromItems(db) {
  const rows = db.query(
    `SELECT DISTINCT category FROM items
     WHERE deleted_at IS NULL
       AND category IS NOT NULL
       AND TRIM(category) <> ''
     ORDER BY LOWER(category)`
  ).rows;
  return mergeSettingArray(db, 'categories', rows.map(row => row.category));
}

module.exports = {
  mergeList,
  mergeSettingArray,
  readSettingArray,
  syncCategoriesFromItems,
};
