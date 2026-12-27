/**
 * seed-locations.js — Dev seed data for shelf map
 * Run once from the browser console: seedLocations()
 * Safe to re-run: skips locations that already have data.
 */

window.seedLocations = async function () {
  const existing = await window.DB.getAllLocations();
  if (existing.length > 0) {
    console.info('IGS seed: locations already exist (%d), skipping.', existing.length);
    return;
  }

  const shelves = [
    // Zone A — Dry Storage
    { label: 'A1', zone: 'Dry Storage',  x:  40, y:  40, w: 100, h:  50, levels: 4, color: '#a5b4fc', barcode: 'LOC-A1', notes: 'Top row — bulk grains' },
    { label: 'A2', zone: 'Dry Storage',  x:  40, y: 110, w: 100, h:  50, levels: 4, color: '#a5b4fc', barcode: 'LOC-A2', notes: 'Canned goods' },
    { label: 'A3', zone: 'Dry Storage',  x:  40, y: 180, w: 100, h:  50, levels: 4, color: '#a5b4fc', barcode: 'LOC-A3', notes: 'Spices & condiments' },

    // Zone B — Refrigerated
    { label: 'B1', zone: 'Refrigerated', x: 220, y:  40, w:  90, h:  60, levels: 3, color: '#6ee7b7', barcode: 'LOC-B1', notes: 'Dairy — top 2 levels' },
    { label: 'B2', zone: 'Refrigerated', x: 220, y: 120, w:  90, h:  60, levels: 3, color: '#6ee7b7', barcode: 'LOC-B2', notes: 'Meat & poultry' },

    // Zone C — Frozen
    { label: 'C1', zone: 'Frozen',       x: 400, y:  40, w:  80, h:  55, levels: 2, color: '#93c5fd', barcode: 'LOC-C1', notes: 'Frozen veg' },
    { label: 'C2', zone: 'Frozen',       x: 400, y: 115, w:  80, h:  55, levels: 2, color: '#93c5fd', barcode: 'LOC-C2', notes: 'Frozen meals' },

    // Zone D — Receiving Bay
    { label: 'D1', zone: 'Receiving',    x: 600, y:  40, w: 120, h:  70, levels: 1, color: '#fcd34d', barcode: 'LOC-D1', notes: 'Incoming pallets' },
  ];

  let added = 0;
  for (const shelf of shelves) {
    await window.DB.addLocation(shelf);
    added++;
  }

  console.info('IGS seed: added %d shelf locations.', added);
  return added;
};
