# Database v3 import storage

This document defines the storage model. The [v3 Compose project](V3-PREVIEW.md) uses this model. Compose now defaults to v3.

## What gets stored

| Record | Keep | Rebuild |
| --- | --- | --- |
| Products | One item and registered package identifiers | Catalogue, barcode lookup |
| Invoices | Header and every line, including credits, zero quantities, original SKU, pack and actual cost | Purchase reports and cost history |
| Register reports | Import metadata, business cutoff, counter source and checksum | Report index |
| POS counters | First appearance and latest cumulative quantity, weight and revenue for each code and measure | Earlier counter values |
| POS changes | Signed differences, report reference, resolution and exceptions | Period sales once reviewed |
| Stock movements | One signed posting per physical change with source and stock unit | Balances, movement history and reconciliation |
| Original files | One compressed copy per unique file in the private data volume | Exact original report, including names, ordering, price fields and formatting |

The sales report reads approved POS differences. The inventory report reads physical postings. A single group sale can link to several allocations. Never sum a POS difference and its stock posting together. A late allocation against a closed count must reclassify any existing adjustment without deducting stock twice.

## Import rules

1. Validate file type and source. Scope counter keys and duplicate checks to the store and register system. Distinguish file retries from changed documents with the same business identity.
2. Verify compressed bytes against the original hash. Store a durable archive before committing its reference. Clean up orphan files after failed transactions. Include archives and the manifest in backup, restore and integrity tests.
3. Parse into temporary staging. Keep original text codes. Exact product mappings take precedence. Never drop the final digit to match a prefix. Supplier SKU collisions and uncertain conversions require review.
4. Use the first report as baseline. Carry missing counters forward. Keep cumulative quantity, weight and revenue independently. Store a difference only when at least one changes. Preserve signed decreases for reconstruction. Hold resets, corrections and newly active codes without known baselines for review.
5. Use weight differences for pounds. Map shared register buttons to groups. Keep unidentified changes pending without creating placeholder products. Apply confirmed package conversions to direct sales. Never infer a physical sale from a price correction.
6. Commit changes, counter updates and validated postings atomically. Reject stale reports. A corrected historical report requires a controlled replay from source archives. Record operator decisions separately so replay preserves them.
7. Rebuild an earlier counter by subtracting all subsequent signed changes from its latest value. Exclude codes first seen later. This reconstructs carried-forward counters. Exact row presence, omitted codes, coupon rows and display fields remain available in the original archive.

## Verification

Run `npm run test:v3` for synthetic tests. The optional [local fixture checks](TESTING.md) compare reconstructed POS counters against the original reports, verify archive round trips, retry duplicate imports and check the resulting stock postings. Keep source files and measured store totals private.
