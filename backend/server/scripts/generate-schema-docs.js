'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { migrateInventorySchema } = require('../db/sqlite/unify-inventory');

const root = path.resolve(__dirname, '../../..');
const docs = path.join(root, 'docs');
const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(path.join(__dirname, '../db/sqlite/schema.sql'), 'utf8'));
// The production migration receives the app's SQLite adapter. Adapt Node's
// built-in DatabaseSync only for this disposable in-memory documentation DB.
const migrationDb = {
  exec: sql => db.exec(sql),
  query(sql, params = []) {
    const statement = db.prepare(sql.replace(/\$\d+/g, '?'));
    return { rows: /^\s*(select|pragma)/i.test(sql) ? statement.all(...params) : (statement.run(...params), []) };
  },
  transaction(fn) {
    db.exec('BEGIN');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  },
};
migrateInventorySchema(migrationDb);
const quote = value => '"' + value.replaceAll('"', '""') + '"';
const xml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
const meta = Object.fromEntries(tables.map(name => [name, {
  columns: db.prepare(`PRAGMA table_info(${quote(name)})`).all(),
  fks: db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all(),
  indexes: db.prepare(`PRAGMA index_list(${quote(name)})`).all().map(index => ({ ...index, columns: db.prepare(`PRAGMA index_info(${quote(index.name)})`).all() })),
}]));
const count = tables.reduce((total, name) => total + meta[name].columns.length, 0);
const fkCount = tables.reduce((total, name) => total + meta[name].fks.length, 0);

function entity(name) {
  const table = meta[name];
  const singleUnique = new Set(table.indexes.filter(index => index.unique && index.origin !== 'pk' && index.columns.length === 1).map(index => index.columns[0].name));
  const foreign = new Set(table.fks.map(fk => fk.from));
  return [`  ${name} {`, ...table.columns.map(column => `    ${column.type || 'TEXT'} ${column.name}${[column.pk && 'PK', foreign.has(column.name) && 'FK', singleUnique.has(column.name) && 'UK'].filter(Boolean).join(', ') ? ' ' + [column.pk && 'PK', foreign.has(column.name) && 'FK', singleUnique.has(column.name) && 'UK'].filter(Boolean).join(', ') : ''}`), '  }'].join('\n');
}

const mmd = ['erDiagram', '  direction LR'];
for (const child of tables) for (const fk of meta[child].fks) {
  const col = meta[child].columns.find(column => column.name === fk.from);
  mmd.push(`  ${fk.table} ${col.notnull || col.pk ? '||' : 'o|'}--o{ ${child} : "${fk.from} / ${fk.on_delete}"`);
}
for (const name of tables) mmd.push(entity(name));
const mermaid = mmd.join('\n') + '\n';
fs.writeFileSync(path.join(docs, 'sqlite-database-diagram.mmd'), mermaid);

const overview = [
  '# SQLite database diagram — current unified v2 schema', '',
  `Generated from the bootstrap schema plus the v2 migration: **${tables.length} tables, ${count} columns, ${fkCount} declared foreign keys**. This is the current structure, without legacy inventory-history tables.`, '',
  '[Open the diagram](sqlite-database-diagram.html) · [Full SVG](sqlite-database-diagram.svg) · [Mermaid source](sqlite-database-diagram.mmd) · [Every field](SQLITE-SCHEMA-COMPLETE.md)', '',
  '`PK` means primary key and `FK` means foreign key. The SVG lists every table and every declared key; the field dictionary includes all columns.', '',
  '## Relationships', '', '```mermaid', mermaid.trimEnd(), '```', '', '## Table keys and connections',
];
for (const name of tables) {
  const table = meta[name];
  const pk = table.columns.filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => column.name).join(', ');
  overview.push('', `### \`${name}\``, '', `Primary key: \`${pk}\`.`, '');
  if (!table.fks.length) overview.push('No declared foreign keys.');
  else {
    overview.push('| FK column | References | Delete rule |', '| --- | --- | --- |');
    for (const fk of table.fks) overview.push(`| \`${fk.from}\` | \`${fk.table}.${fk.to}\` | ${fk.on_delete} |`);
  }
}
overview.push('', '## Regenerate', '', '```sh', 'node backend/server/scripts/generate-schema-docs.js', '```', '');
fs.writeFileSync(path.join(docs, 'SQLITE-DATABASE-DIAGRAM.md'), overview.join('\n'));

const dictionary = ['# Complete SQLite v2 schema: every table, field, and key', '', `**${tables.length} tables, ${count} columns, ${fkCount} declared foreign keys.** Generated using the actual v2 migration in memory.`, '', '[Diagram](sqlite-database-diagram.html) · [Table connection overview](SQLITE-DATABASE-DIAGRAM.md)'];
for (const name of tables) {
  const table = meta[name];
  dictionary.push('', `## \`${name}\``, '', '| Column | Type | Keys | NOT NULL | Default | References |', '| --- | --- | --- | --- | --- | --- |');
  for (const column of table.columns) {
    const fk = table.fks.find(key => key.from === column.name);
    const unique = table.indexes.some(index => index.unique && index.origin !== 'pk' && index.columns.length === 1 && index.columns[0].name === column.name);
    const keys = [column.pk && 'PK', fk && 'FK', unique && 'UK'].filter(Boolean).join(', ') || '—';
    dictionary.push(`| \`${column.name}\` | ${column.type || 'TEXT'} | ${keys} | ${column.notnull ? 'Yes' : 'No'} | ${column.dflt_value === null ? '—' : '`' + column.dflt_value + '`'} | ${fk ? '`' + fk.table + '.' + fk.to + '` (' + fk.on_delete + ')' : '—'} |`);
  }
}
dictionary.push('', '## Regenerate', '', '```sh', 'node backend/server/scripts/generate-schema-docs.js', '```', '');
fs.writeFileSync(path.join(docs, 'SQLITE-SCHEMA-COMPLETE.md'), dictionary.join('\n'));

const order = ['companies', 'sites', 'users', 'api_tokens', 'departments', 'suppliers', 'items', 'locations', 'inventory_lots', 'inventory_balances', 'item_locations', 'inventory_events', 'inventory_documents', 'inventory_document_lines', 'pos_imports', 'pos_sales', 'activity_log', 'app_logs', 'inventory_operations', 'order_history', 'print_queue', 'reconciliations', 'session', 'settings', 'branding_assets', 'sync_queue'].filter(name => meta[name]);
const cols = 4, width = 380, gapX = 32, gapY = 34, margin = 38;
const pos = new Map(); let y = margin;
for (let start = 0; start < order.length; start += cols) {
  const row = order.slice(start, start + cols);
  const height = Math.max(...row.map(name => 66 + (1 + meta[name].fks.length) * 20));
  row.forEach((name, i) => pos.set(name, { x: margin + i * (width + gapX), y, height }));
  y += height + gapY;
}
const svgWidth = margin * 2 + cols * width + (cols - 1) * gapX, svgHeight = y + 10;
const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" role="img" aria-labelledby="title desc"><title id="title">IGS Inventory unified SQLite v2 database diagram</title><desc id="desc">All 26 tables with primary and foreign keys.</desc><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#78909c"/></marker><style>text{font-family:Arial,sans-serif;fill:#17212b}.title{font-size:16px;font-weight:bold;fill:#fff}.key{font-size:13px}.sub{font-size:12px;fill:#52616d}.line{stroke:#90a4ae;stroke-width:1.2;fill:none;opacity:.72}.card{fill:#fff;stroke:#9fb3c8;stroke-width:1.2}.head{fill:#165b92}</style></defs><rect width="${svgWidth}" height="${svgHeight}" fill="#f4f7fa"/>`];
for (const child of order) for (const fk of meta[child].fks) {
  const parent = pos.get(fk.table), target = pos.get(child); if (!parent || !target) continue;
  const x1 = parent.x + width / 2, y1 = parent.y + parent.height, x2 = target.x + width / 2, y2 = target.y, mid = (y1 + y2) / 2;
  svg.push(`<path class="line" marker-end="url(#arrow)" d="M${x1} ${y1} C${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}"/>`);
}
for (const name of order) {
  const table = meta[name], p = pos.get(name), pk = table.columns.filter(column => column.pk).sort((a,b) => a.pk - b.pk).map(column => column.name).join(', ');
  svg.push(`<g id="table-${name}"><rect class="card" x="${p.x}" y="${p.y}" width="${width}" height="${p.height}" rx="7"/><path class="head" d="M${p.x + 7} ${p.y}h${width - 14}v30H${p.x + 7}z"/><text class="title" x="${p.x + 16}" y="${p.y + 21}">${xml(name)}</text><text class="key" x="${p.x + 16}" y="${p.y + 51}">PK  ${xml(pk)}</text>`);
  table.fks.forEach((fk, i) => svg.push(`<text class="key" x="${p.x + 16}" y="${p.y + 71 + i * 20}">FK  ${xml(fk.from)} → ${xml(fk.table)}.${xml(fk.to)}</text>`));
  if (!table.fks.length) svg.push(`<text class="sub" x="${p.x + 16}" y="${p.y + 73}">No declared foreign keys</text>`);
  svg.push('</g>');
}
svg.push('</svg>');
fs.writeFileSync(path.join(docs, 'sqlite-database-diagram.svg'), svg.join(''));
fs.writeFileSync(path.join(docs, 'sqlite-database-diagram.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>IGS SQLite v2 diagram</title><style>body{margin:0;background:#f4f7fa;color:#17212b;font:16px system-ui,sans-serif}header{padding:20px 28px;background:white;border-bottom:1px solid #d8e0e8}h1{margin:0 0 6px}p{margin:5px 0}a{color:#125b96}main{padding:20px;overflow:auto}img{display:block;width:100%;min-width:1640px;height:auto;background:white;border:1px solid #c8d4df}.legend{font-size:14px}</style><header><h1>IGS Inventory SQLite — unified v2 schema</h1><p>${tables.length} tables · ${count} columns · ${fkCount} declared foreign keys</p><p class="legend">Every card lists its primary key and foreign keys. Arrows point from the parent table to the table that stores the foreign key.</p><p><a href="SQLITE-DATABASE-DIAGRAM.md">Table connections</a> · <a href="SQLITE-SCHEMA-COMPLETE.md">Every field and key</a> · <a href="sqlite-database-diagram.mmd">Mermaid source</a></p></header><main><img src="sqlite-database-diagram.svg" alt="IGS Inventory unified v2 database diagram"></main></html>`);

// DrawDB's SQLite importer is deliberately narrower than SQLite itself. Emit
// its portable table/key/relationship subset, rather than copying SQLite's
// executable DDL (which includes PRAGMAs, expression indexes, and defaults).
function drawDbTable(name) {
  const table = meta[name];
  const pk = table.columns.filter(column => column.pk).sort((a, b) => a.pk - b.pk);
  const uniqueIndexes = table.indexes.filter(index => index.unique && index.origin !== 'pk');
  const singleUnique = new Set(uniqueIndexes.filter(index => index.columns.length === 1).map(index => index.columns[0].name));
  const definitions = table.columns.map(column => {
    const parts = [quote(column.name), column.type || 'TEXT'];
    if (pk.length === 1 && column.pk) parts.push('PRIMARY KEY');
    if (column.notnull && !(pk.length === 1 && column.pk)) parts.push('NOT NULL');
    if (singleUnique.has(column.name)) parts.push('UNIQUE');
    return `  ${parts.join(' ')}`;
  });
  if (pk.length > 1) definitions.push(`  PRIMARY KEY (${pk.map(column => quote(column.name)).join(', ')})`);
  for (const index of uniqueIndexes.filter(index => index.columns.length > 1)) {
    definitions.push(`  UNIQUE (${index.columns.sort((a, b) => a.seqno - b.seqno).map(column => quote(column.name)).join(', ')})`);
  }
  for (const fk of table.fks) {
    definitions.push(`  FOREIGN KEY (${quote(fk.from)}) REFERENCES ${quote(fk.table)} (${quote(fk.to)}) ON DELETE ${fk.on_delete}`);
  }
  return `CREATE TABLE ${quote(name)} (\n${definitions.join(',\n')}\n);`;
}
const schemaExport = [
  '-- IGS Inventory unified SQLite v2 schema for DrawDB import',
  '-- Generated by: node backend/server/scripts/generate-schema-docs.js',
  '-- Structure only: this file contains no inventory, invoice, POS, user, or log data.',
  '-- Includes tables, primary/unique keys, and foreign keys. SQLite-only defaults and indexes are omitted for DrawDB compatibility.',
  '',
  ...tables.map(drawDbTable),
  '',
];
fs.writeFileSync(path.join(docs, 'igs-unified-v2-schema.sql'), schemaExport.join('\n'));
db.close();
console.log(`Generated v2 diagram: ${tables.length} tables, ${count} columns, ${fkCount} foreign keys.`);
