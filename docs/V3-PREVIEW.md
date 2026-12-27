# Inventory v3

See [local operations](../deploy/docker/README.md) to start, update or recover the stack.

## Office and phone

Settings manages departments, suppliers, staff and backups. Assign products to shelves on the map. Inventory supports photos and queued labels. Manual invoices use whole cases from a current supplier offer. Reports filter by UTC posting date and export to CSV.

For a single item, open Count on the phone and enter the total across all locations. Review the new balance before confirming. Use the office Counts page for saved templates, multiple locations or shared POS codes. It also fits a phone screen. Avoid counting the same item in both workflows at once. Discard removes stock by earliest expiry.

## First workflow

1. In Inventory, add a supplier. Create items or preview a supplier CSV. Use the receiving checkbox only when goods arrived and have not already been received. Leave it clear to hold quantities for later matching. Credits need confirmation. For existing deliveries, enter invoice line and receipt line pairs using the receipt IDs in Reconcile. Invoice line numbers start at one after removing category headings.
2. In Inventory, use Manage to register additional barcodes, supplier offers, POS package codes and targets. For a pack stocked individually, map its carton code with a multiplier of ten when applicable. Map weighed produce to a pound-based item. Assign shared register codes to product groups before importing POS reports. The app has no hardcoded catalogue.
3. Choose Invoices → Import or Reconcile → PLU Import. Import one report at a time, oldest printed date first. The first report creates a baseline. Unmatched codes create pending changes. Resolve those in Reconcile after mapping the code. Do not post a sale again if an earlier physical count already reflects it. The acknowledgement option records the reason and leaves stock unchanged.
4. Select items and save a count template. Count each location, including backroom stock, before confirming an item. Reusing the same location name replaces its observation. Skipped items stay unchanged. Finalize only after checking every counted item. Allocate a group sale only when its interval belongs to the count and the full quantity can be assigned. The residual difference becomes a count adjustment.
5. Load a supplier sheet and choose the delivery target date. Suggestions consider confirmed incoming supply due by that date. Check the sales coverage dates. Enter order quantities explicitly, save a draft and mark placed when ordered. This never contacts a supplier. Receive partial deliveries against their outstanding lines. A dated receipt creates a lot. Deductions use earliest expiry first.
6. Open Activity for recent stock movements or History for an individual item. Posted movements cannot be edited or deleted. Correct a mistake with a new adjustment and an explanation.

## Weekly ordering

The sheet shows 50 offers per page. Entered quantities carry between pages. Save the draft before leaving. Estimated usage compares two finalized counts, adds deliveries and accounts for recorded adjustments. Shrinkage may appear as usage. Posted POS sales are a separate measure. Shared codes require allocation. Uncounted items, counts older than seven days, negative balances, pending shared changes and held invoice lines suppress suggestions.

## Limits

This build supports one store and one register system. Match one receipt per invoice line. Confirm carton conversions and review reports spanning a count manually. CSV and TTX layouts must match the supported adapters. Backup assembly uses memory proportional to the archive and restore limits the decompressed envelope to 512 MiB. A desktop phone-sized browser does not verify iPhone scanning or installation.

See the [schema diagram](DATABASE-V3.md) and [storage rules](V3-STORAGE.md).
