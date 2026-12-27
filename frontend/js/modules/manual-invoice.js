/** Create a received invoice using the same atomic operation as file imports. */
(function () {
  'use strict';
  let uncertain = null;
  let submitting = false;
  let activeView = null;
  const esc = value => window.escHtml(String(value ?? ''));
  const site = () => window.IGSSite?.getActiveId?.() || 'local-main-site';
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  async function init(container, { onSaved } = {}) {
    let alive = true, pending = false, searchTimer, searchController, searchSerial = 0;
    let suppliers = [], results = [], rows = [];
    container._pageCleanup = () => { alive = false; clearTimeout(searchTimer); searchController?.abort(); if (activeView?.container === container) activeView = null; };
    const can = permission => window.IGSAuth?.hasPermission?.(permission) !== false;
    if (!['invoices.import', 'stock.receive', 'items.edit', 'inventory.read'].every(can)) {
      container.innerHTML = '<p>You need invoice import, stock receive, item edit and inventory access to create an invoice.</p>';
      return;
    }
    container.innerHTML = `
      <section class="section" aria-labelledby="manual-invoice-title">
        <h2 id="manual-invoice-title" class="page-title">Create Invoice</h2>
        <p class="text-muted">${window.IGSStock?'Select a supplier, then add linked products. Use whole cases. Review held lines in Reconcile. For weighed products use supplier CSV.':'Saving receives stock: cases × units per case. Product prices stay unchanged. Invoice stock has no expiry batch; use Count to assign expiry details without receiving it twice.'}</p>
        <div id="mi-message" role="status" aria-live="polite"></div>
        <fieldset id="mi-fields" style="border:0;padding:0;margin:0;min-width:0">
          <div style="display:flex;flex-wrap:wrap;gap:12px;margin:16px 0">
            <label>Supplier <select id="mi-supplier" class="input-select" required><option value="">Select a supplier</option></select></label>
            <label>Invoice number <input id="mi-number" class="input-select" maxlength="120" required></label>
            <label>Invoice date <input id="mi-date" class="input-select" type="date" required></label>
            <label>Delivery date <input id="mi-delivery" class="input-select" type="date" required></label>
          </div>
          <label for="mi-search">Find an existing item by name, SKU or barcode</label>
          <input id="mi-search" class="input-select" style="display:block;width:min(100%,500px);margin:6px 0" autocomplete="off">
          <div id="mi-results" aria-live="polite"></div>
          <div style="overflow-x:auto;margin-top:16px"><table class="data-table" style="width:100%">
            <thead><tr><th>Item</th><th>Cases</th><th>Units per case</th><th>Cost per case</th><th>Units received</th><th>Line total</th><th></th></tr></thead>
            <tbody id="mi-rows"></tbody>
          </table></div>
          <p id="mi-total" style="text-align:right;font-weight:700"></p>
        </fieldset>
        <button id="mi-save" class="btn btn-primary">Save Invoice and Receive Stock</button>
      </section>`;
    const $ = selector => container.querySelector(selector);
    const message = text => { if (alive) $('#mi-message').textContent = text; };
    $('#mi-date').value = today(); $('#mi-delivery').value = today();
    const renderRows = () => {
      $('#mi-rows').innerHTML = rows.length ? rows.map((row, index) => `<tr>
        <td><strong>${esc(row.item.name)}</strong><br><small>${esc(row.item.sku)}</small></td>
        <td><input aria-label="Cases for ${esc(row.item.name)}" data-index="${index}" data-field="qty" type="number" min="0.001" step="any" value="${esc(row.qty)}" style="width:90px"></td>
        <td><input aria-label="Units per case for ${esc(row.item.name)}" data-index="${index}" data-field="pack" type="number" min="1" step="1" value="${esc(row.pack)}" style="width:90px"></td>
        <td><input aria-label="Cost per case for ${esc(row.item.name)}" data-index="${index}" data-field="cost" type="number" min="0" step="0.01" value="${esc(row.cost)}" style="width:100px"></td>
        <td data-units="${index}"></td><td data-total="${index}"></td>
        <td><button type="button" class="btn btn-sm btn-outline" data-remove="${index}" aria-label="Remove ${esc(row.item.name)}">Remove</button></td>
      </tr>`).join('') : '<tr><td colspan="7">Search for items and add them to the invoice.</td></tr>';
      updateTotals();
    };
    function updateTotals() {
      let total = 0;
      rows.forEach((row, index) => {
        const qty = Number(row.qty), pack = Number(row.pack), cost = Number(row.cost);
        const units = qty * pack, line = qty * cost;
        $(`[data-units="${index}"]`).textContent = Number.isFinite(units) ? String(units) : '—';
        $(`[data-total="${index}"]`).textContent = Number.isFinite(line) ? `$${line.toFixed(2)}` : '—';
        if (Number.isFinite(line)) total += line;
      });
      $('#mi-total').textContent = `Invoice total: $${total.toFixed(2)}`;
    }
    const setBusy = locked => { $('#mi-fields').disabled = locked; $('#mi-save').disabled = pending || submitting; $('#mi-save').textContent = uncertain ? 'Retry Same Invoice' : 'Save Invoice and Receive Stock'; };
    const syncPending = () => {
      setBusy(!!uncertain);
      if (uncertain) message(submitting ? `Saving invoice ${uncertain.invoice.invoiceNo}…` : `Invoice ${uncertain.invoice.invoiceNo} for ${uncertain.invoice.supplierName} has an unconfirmed save. Retry the same invoice before creating another.`);
    };
    activeView = { container, syncPending, onSaved, message };
    try { suppliers = (await window.DB.getAllSuppliers()).filter(s => s.active !== false && s.active !== 0); }
    catch (err) { if (alive) message(`Could not load suppliers: ${err.message}`); return; }
    if (!alive) return;
    $('#mi-supplier').innerHTML += suppliers.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (!suppliers.length) message('Add an active supplier in Settings before creating an invoice.');
    $('#mi-search').addEventListener('input', () => {
      clearTimeout(searchTimer); searchController?.abort(); const serial = ++searchSerial;
      const q = $('#mi-search').value.trim();
      if (!q) { $('#mi-results').replaceChildren(); return; }
      searchTimer = setTimeout(async () => {
        searchController = new AbortController();
        try {
          const data = await window.DB.getInventoryPage({ q, page: 1, perPage: 25, supplier:$('#mi-supplier').value }, { signal: searchController.signal });
          if (!alive || serial !== searchSerial) return;
          results = data.items;
          $('#mi-results').innerHTML = results.length ? results.map((item, index) => `<button type="button" class="btn btn-sm btn-outline" data-add="${index}" style="margin:3px">Add ${esc(item.name)} · ${esc(item.sku)}</button>`).join('') : 'No matching items.';
        } catch (err) { if (alive && serial === searchSerial && err.name !== 'AbortError') message(`Could not search inventory: ${err.message}`); }
      }, 200);
    });
    $('#mi-results').addEventListener('click', event => {
      const button = event.target.closest('[data-add]'); if (!button) return;
      const item = results[Number(button.dataset.add)]; if (!item) return;
      if (rows.some(row => row.item.id === item.id)) { message('This item is already on the invoice.'); return; }
      if (!item.sku) { message('This item needs a SKU before it can be added to an invoice.'); return; }
      rows.push({ item, qty: '1', pack: String(item.caseQty || 1), cost: String(item.costPerCase ?? ((Number(item.costPrice) || 0) * (Number(item.caseQty) || 1))) });
      message(''); renderRows();
    });
    $('#mi-rows').addEventListener('input', event => {
      const { index, field } = event.target.dataset; if (index == null || !['qty','pack','cost'].includes(field) || !rows[index]) return;
      rows[index][field] = event.target.value; updateTotals();
    });
    $('#mi-rows').addEventListener('click', event => {
      const button = event.target.closest('[data-remove]'); if (!button) return;
      rows.splice(Number(button.dataset.remove), 1); renderRows();
    });
    function buildInvoice() {
      const supplier = suppliers.find(s => String(s.id) === $('#mi-supplier').value);
      const invoiceNo = $('#mi-number').value.trim(), invoiceDate = $('#mi-date').value, deliveryDate = $('#mi-delivery').value;
      if (!supplier || !invoiceNo || !invoiceDate || !deliveryDate) throw new Error('Select a supplier and enter the invoice number and dates.');
      if (!rows.length) throw new Error('Add at least one item.');
      const lines = rows.map(({ item, qty, pack, cost }) => {
        if (!qty || !pack || cost === '' || !Number.isFinite(Number(qty)) || Number(qty) <= 0 || !Number.isSafeInteger(Number(pack)) || Number(pack) <= 0 || !Number.isFinite(Number(cost)) || Number(cost) < 0) throw new Error('Each item needs positive cases, whole units per case and a non-negative cost.');
        return { itemId: item.id, name: item.name, sku: item.sku, upc: item.barcode || '', qty: Number(qty), pack: Number(pack), costPerCase: Number(cost), _department: item.category || '' };
      });
      return { rows: lines, invoice: { supplierId: supplier.id, supplierName: supplier.name, invoiceNo, invoiceDate, deliveryDate, source: 'manual' }, siteId: site() };
    }
    $('#mi-save').addEventListener('click', async () => {
      if (pending || submitting) return;
      let payload;
      try { payload = uncertain || buildInvoice(); if (payload.siteId !== site()) throw new Error('Return to the original site to retry this invoice.'); }
      catch (err) { message(err.message); return; }
      pending = true; submitting = true; uncertain = payload; setBusy(true); message('Saving the invoice and receiving stock…');
      let saved = false;
      try {
        await window.DB.importInvoice(payload.rows, payload.invoice);
        uncertain = null;
        saved = true;
      } catch (err) {
        const knownFailure = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status);
        uncertain = knownFailure ? null : payload;
        activeView?.message(knownFailure ? err.message : 'Save could not be confirmed. Retry the same invoice; stock will not be received twice.');
      } finally { pending = false; submitting = false; activeView?.syncPending(); }
      if (saved) {
        window.showToast?.(window.IGSStock?'Invoice saved. Check Reconcile for held lines.':'Invoice saved and stock received.', 'success');
        try { await activeView?.onSaved?.(); } catch (err) { activeView?.message(`Invoice saved, but history could not be refreshed: ${err.message}`); }
      }
    });
    renderRows();
    syncPending();
  }
  window.IGSManualInvoice = { init };
})();
