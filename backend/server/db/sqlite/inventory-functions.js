'use strict';
// Inventory search intentionally follows IGSBarcode.variants, not phone lookup's
// narrower indexed exact-code contract. Differential HTTP tests guard parity.
function variants(value) {
  const raw = String(value ?? '').trim().replace(/[\s-]+/g,'');
  if (!raw) return [];
  const out = new Set([raw.toLowerCase()]);
  const d = raw.replace(/\D/g,'');
  if (d) {
    const nz = d.replace(/^0+/,'') || '0';
    out.add(d); out.add(nz);
    if (d.length > 8) out.add(d.slice(0,-1));
    if (nz.length > 8) out.add(nz.slice(0,-1));
    if (/^[01]\d{6}\d$/.test(d)) {
      const body = d.slice(1,7), mode = Number(body[5]);
      let middle;
      if (mode <= 2) middle = body[0]+body[1]+mode+'0000'+body[2]+body[3]+body[4];
      else if (mode === 3) middle = body[0]+body[1]+body[2]+'00000'+body[3]+body[4];
      else if (mode === 4) middle = body[0]+body[1]+body[2]+body[3]+'00000'+body[4];
      else middle = body[0]+body[1]+body[2]+body[3]+body[4]+'0000'+body[5];
      const upc = d[0]+middle+d[7];
      out.add(upc); out.add(upc.replace(/^0+/,'') || '0'); out.add('0'+upc);
    }
    if (d.length === 12) out.add('0'+d);
    if (d.length === 13 && d.startsWith('0')) out.add(d.slice(1));
    if (d.length > 12) out.add(d.slice(-12));
    if (d.length > 13) out.add(d.slice(-13));
  }
  return [...out].filter(Boolean);
}
function install(db) {
  db.function('igs_lower', { deterministic: true }, value=>String(value ?? '').toLowerCase());
  // Fixed-width code units preserve JS relational (UTF-16), not SQLite UTF-8,
  // ordering after JS lowercasing. Never iterate code points here.
  db.function('igs_text_sort_key', { deterministic: true }, value => {
    const text = String(value ?? '').toLowerCase();
    return Buffer.from(text, 'utf16le').swap16();
  });
  // Only the current search term is retained. Avoid two JSON tables per candidate.
  let term, keys;
  db.function('igs_barcode_matches', { deterministic: true }, (value, query) => {
    if (!value) return 0;
    if (term !== query) {
      term = query;
      keys = new Set(variants(query));
    }
    return Number(variants(value).some(key => keys.has(key)));
  });
  db.function('igs_barcode_variants', { deterministic: true }, value=>JSON.stringify(variants(value)));
}
module.exports = { install, variants };
