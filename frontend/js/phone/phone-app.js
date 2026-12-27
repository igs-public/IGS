(function () {
  'use strict';

  const state = {
    selectedItem: null,
    batches: [],
    scanner: null,
    scannerGeneration: 0,
    refreshingAfterSync: false,
    scannerBusy: false,
    lastScanRaw: '',
    lastScanAt: 0,
    pendingBarcode: '',
    newItemOptionsError: '',
    serverOnline: null,
    mode: null,
    lookupSource: 'search',
    selectedItemSource: 'search',
    discardReasons: [],
    lookupCache: new Map(),
    lookupTimer: null,
    lookupRequestSerial: 0,
    selectionRequestSerial: 0,
    pendingSelection: null,
    lookupCacheEpoch: 0,
    actionPending: false,
    newItemPending: false,
    imageUploadPending: false,
  };

  const $ = (id) => document.getElementById(id);
  const esc = escapeHtmlQuoted;

  function toast(message, type) {
    if (typeof showToast === 'function') showToast(message, type || 'info');
  }

  function scanFeedback(message, type) {
    const el = $('phone-scan-feedback');
    if (!el) return;
    el.textContent = message || '';
    el.className = `phone-scan-feedback${type ? ' is-' + type : ''}`;
  }

  function norm(value) {
    return String(value || '').trim().toLowerCase();
  }

  function barcodeVariants(value) {
    return window.IGSBarcode?.variants?.(value) || [];
  }

  function codeMatches(candidate, queryVariants) {
    const candidateVariants = new Set(barcodeVariants(candidate));
    return queryVariants.some((variant) => candidateVariants.has(variant));
  }

  function can(permission) {
    return !window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission(permission);
  }

  function qtyOf(batch) {
    return Number(batch.remaining ?? batch.openQty ?? batch.quantity ?? 0) || 0;
  }

  function totalQty(batches) {
    return batches.reduce((sum, batch) => sum + qtyOf(batch), 0);
  }

  function money(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    return number.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  }

  function departmentLabel(item) {
    const department = item?.departmentName || item?.department_name || '';
    const departmentCode = item?.departmentCode || item?.department_code || '';
    const subdepartment = item?.subdepartmentName || item?.subdepartment_name || '';
    const subdepartmentCode = item?.subdepartmentCode || item?.subdepartment_code || '';
    const root = [departmentCode, department].filter(Boolean).join(' ');
    const child = [subdepartmentCode, subdepartment].filter(Boolean).join(' ');
    return [root, child].filter(Boolean).join(' / ') || item?.category || '';
  }

  function formatItemLocation(item) {
    const loc = item?.location;
    if (!loc || loc.zone === 'Unassigned') return '';
    const parts = [];
    if (loc.zone) parts.push(loc.zone);
    if (loc.shelf) parts.push(loc.shelf);
    if (loc.levelIndex != null && loc.levelIndex !== '') parts.push(`L${Number(loc.levelIndex) + 1}`);
    return parts.filter(Boolean).join(' > ');
  }

  function expiryState(expiryDate) {
    if (!expiryDate) return '';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const expiry = new Date(expiryDate);
    expiry.setHours(0, 0, 0, 0);
    const days = Math.round((expiry - today) / 86400000);
    if (days < 0) return 'expired';
    if (days <= 14) return 'expiring';
    return '';
  }

  function describeExpiry(expiryDate) {
    const stateName = expiryState(expiryDate);
    if (!expiryDate) return 'No expiry';
    if (stateName === 'expired') return `Expired ${expiryDate}`;
    if (stateName === 'expiring') return `Expiring ${expiryDate}`;
    return `Expires ${expiryDate}`;
  }

  async function waitForDB() {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (window.DB?.lookupItems) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Phone data adapter did not load. Refresh the page.');
  }

  async function loadPhoneContext() {
    await waitForDB();
    const discardReasons = await window.DB.getSetting('discardReasons');
    state.discardReasons = Array.isArray(discardReasons) && discardReasons.length
      ? discardReasons
      : ['Expired', 'Damaged', 'Recalled', 'Spoiled', 'In-house consumption', 'Other'];
  }

  function clearLookupCache() {
    state.lookupCacheEpoch++;
    state.lookupCache.clear();
  }

  async function lookupItems(query, { exact = false } = {}) {
    const value = String(query || '').trim();
    if (!value) return [];
    const site=window.IGSSite?.getActiveId?.()||'local-main-site', epoch=state.lookupCacheEpoch;
    const key = `${site}:${exact ? 'exact' : 'search'}:${norm(value)}`;
    const cached = state.lookupCache.get(key);
    if (cached && !window.IGSStock) return cached;
    const items = await window.DB.lookupItems(value, { exact });
    if(epoch!==state.lookupCacheEpoch || site!==(window.IGSSite?.getActiveId?.()||'local-main-site'))return items;
    state.lookupCache.set(key, items);
    if (state.lookupCache.size > 32) state.lookupCache.delete(state.lookupCache.keys().next().value);
    return items;
  }

  function clearResults() {
    $('phone-results').replaceChildren();
  }

  function showModeLauncher() {
    clearTimeout(state.lookupTimer);
    state.lookupRequestSerial++;
    state.selectionRequestSerial++;
    state.pendingSelection = null;
    state.mode = null;
    state.selectedItem = null;
    state.batches = [];
    state.lookupSource = 'search';
    state.selectedItemSource = 'search';
    $('phone-search').value = '';
    clearResults();
    scanFeedback('');
    stopScannerPanel(true);
    document.querySelector('.phone-mode-panel').hidden = false;
    document.querySelector('.phone-scan-panel').hidden = true;
    $('phone-item-panel').hidden = true;
    document.body.classList.remove('is-mode-selected');
    document.body.classList.remove('is-scanning');
    document.querySelectorAll('[data-mode]').forEach(button => {
      button.classList.remove('is-active');
    });
  }

  const modeCopy = {
    search: {
      title: 'Search / Scan',
      help: 'Barcode, SKU, QR, or item name',
      empty: 'Scan or search an item to see stock, shelf, batch, and expiry info.',
    },
    count: {
      title: 'Count',
      help: 'Scan each item, then save the actual quantity',
      empty: 'Scan or search an item to start an inventory count.',
    },
    discard: {
      title: 'Discard',
      help: 'Scan damaged or expired stock, then record the quantity',
      empty: 'Scan or search an item to discard damaged or expired stock.',
    },
  };

  function renderEmptyItemPanel() {
    const copy = modeCopy[state.mode] || modeCopy.search;
    const panel = $('phone-item-panel');
    panel.className = 'phone-panel phone-item-empty';
    panel.innerHTML = `<p class="phone-empty">${esc(copy.empty)}</p>`;
  }

  function applyMode(mode) {
    if(mode!=='search' && window.IGSAuth?.hasPermission && !window.IGSAuth.hasPermission('stock.count')){toast('This operation is not enabled for your account.','warning');return;}
    state.selectionRequestSerial++;
    state.mode = modeCopy[mode] ? mode : 'search';
    const copy = modeCopy[state.mode];
    document.querySelector('.phone-mode-panel').hidden = true;
    document.querySelector('.phone-scan-panel').hidden = false;
    $('phone-item-panel').hidden = false;
    document.body.classList.add('is-mode-selected');
    $('phone-mode-title').textContent = copy.title;
    $('phone-mode-help').textContent = copy.help;
    document.querySelectorAll('[data-mode]').forEach(button => {
      button.classList.toggle('is-active', button.dataset.mode === state.mode);
    });
    if (state.selectedItem) renderItem();
    else renderEmptyItemPanel();
    scanFeedback('');
  }

  async function selectItem(item, source = state.lookupSource || 'search', isCurrent = () => true) {
    clearTimeout(state.lookupTimer);
    state.lookupRequestSerial++;
    $('phone-results').replaceChildren();
    // Submitting a unique search and tapping its result can overlap. Share
    // that selection so a second batch response cannot reset an edited form.
    if (state.pendingSelection?.id === item.id && state.pendingSelection.source === source) return state.pendingSelection.promise;
    const serial = ++state.selectionRequestSerial;
    const promise = (async () => {
      const batches = window.IGSStock ? [] : await window.DB.getBatchesByItem(item.id);
      if (serial !== state.selectionRequestSerial || !isCurrent()) return false;
      state.selectedItem = item;
      state.selectedItemSource = source === 'camera' ? 'camera' : 'search';
      state.batches = batches.sort((a, b) => String(a.expiryDate || '9999').localeCompare(String(b.expiryDate || '9999')));
      renderItem();
      $('phone-search').value = item.sku || item.barcode || item.name || '';
      return true;
    })();
    state.pendingSelection = { id: item.id, source, promise };
    try { return await promise; }
    finally {
      if (state.pendingSelection?.promise === promise) state.pendingSelection = null;
    }
  }

  async function selectByQuery(query, source = 'search', isCurrent = () => true) {
    clearTimeout(state.lookupTimer);
    const requestSerial = ++state.lookupRequestSerial;
    state.lookupSource = source === 'camera' ? 'camera' : 'search';
    if (!norm(query)) {
      clearResults();
      return { type: 'empty', matches: [] };
    }
    const matches = await lookupItems(query, { exact: source === 'camera' });
    if (requestSerial !== state.lookupRequestSerial || !isCurrent()) return { type: 'stale', matches: [] };
    if (matches.length === 1) {
      if (!await selectItem(matches[0], state.lookupSource, isCurrent)) return { type: 'stale', matches: [] };
      return { type: 'found', item: matches[0], matches };
    }
    renderResults(matches, query);
    return { type: matches.length ? 'multiple' : 'none', matches };
  }

  function renderResults(items, query) {
    const el = $('phone-results');
    el.replaceChildren();
    if (!norm(query)) return;
    if (!items.length) {
      state.pendingBarcode = String(query || '').trim();
      el.insertAdjacentHTML('beforeend', `
        <div class="phone-not-found">
          <p class="phone-empty">No match for "${esc(query)}".</p>
          ${can('items.create')
            ? `<button class="phone-add-item-button" type="button" data-add-new-item="${esc(query)}">Add New Item</button>`
            : '<p class="phone-muted">Your account can search inventory but cannot add new items.</p>'}
        </div>
      `);
      return;
    }
    for (const item of items) {
      const location = formatItemLocation(item);
      const image = itemImageUrl(item);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'phone-result';
      button.innerHTML = `
        ${image ? `<img class="phone-item-thumb" src="${esc(image)}" alt="">` : ''}
        <span class="phone-result-copy">
          <strong>${esc(item.name || 'Unnamed item')}</strong>
          <span>${esc(item.sku || 'No SKU')} ${item.barcode ? '&middot; ' + esc(item.barcode) : ''}</span>
          ${location ? `<span>Location: ${esc(location)}</span>` : ''}
        </span>
      `;
      button.addEventListener('click', () => selectItem(item, state.lookupSource));
      el.append(button);
    }
  }

  function batchOptions() {
    const options = state.batches.map((batch, index) => {
      const label = `${batchDisplayName(batch, index)} · qty ${qtyOf(batch)} · ${batch.expiryDate || 'no expiry'}`;
      return `<option value="${esc(batchOptionValue(batch, index))}">${esc(label)}</option>`;
    });
    options.push('<option value="__new__">Add a new expiration batch</option>');
    return options.join('');
  }

  function batchOptionValue(batch, index) {
    return String(batch?.id ?? `__batch_index_${index}`);
  }

  function batchDisplayName(batch, index) {
    const ref = String(batch.batchRef || '').trim();
    if (ref && ref !== batch.id) return ref;
    const received = batch.receivedDate ? `Received ${batch.receivedDate}` : '';
    const label = received || `Batch ${index + 1}`;
    return label;
  }

  function findBatchById(batchId) {
    const value = String(batchId || '');
    const indexMatch = value.match(/^__batch_index_(\d+)$/);
    if (indexMatch) return state.batches[Number(indexMatch[1])] || null;
    return state.batches.find(batch => String(batch.id) === value);
  }

  function firstBatchValue() {
    return state.batches.length ? batchOptionValue(state.batches[0], 0) : '';
  }

  function selectedBatchValue(preferred) {
    if (preferred && findBatchById(preferred)) return String(preferred);
    return firstBatchValue();
  }

  function renderItem() {
    const item = state.selectedItem;
    const panel = $('phone-item-panel');
    if (!item) return;
    if (window.IGSStock) return window.IGSStock.phoneItem(panel, item, state.mode, showModeLauncher);
    const batches = state.batches;
    const location = formatItemLocation(item);
    const image = itemImageUrl(item);
    const expiring = batches.filter((batch) => expiryState(batch.expiryDate) === 'expiring').length;
    const expired = batches.filter((batch) => expiryState(batch.expiryDate) === 'expired').length;

    panel.className = 'phone-panel';
    panel.innerHTML = state.mode === 'search' ? `
      <div class="phone-item-heading">
        <div class="phone-item-photo">
          ${image ? `<img src="${esc(image)}" alt="">` : '<span>No image</span>'}
        </div>
        <div class="phone-item-title">
          <h2>${esc(item.name || 'Unnamed item')}</h2>
          <p class="phone-muted">${esc(item.sku || 'No SKU')} ${item.barcode ? '&middot; ' + esc(item.barcode) : ''}</p>
          ${location ? `<p class="phone-muted">Location: ${esc(location)}</p>` : ''}
          ${can('items.edit') ? `<label class="phone-photo-button${state.imageUploadPending ? ' is-disabled' : ''}">
            ${state.imageUploadPending ? 'Saving Image…' : 'Add / Change Image'}
            <input id="phone-item-image-input" type="file" accept="image/*" capture="environment"${state.imageUploadPending ? ' disabled' : ''}>
          </label>` : ''}
        </div>
      </div>
      <div class="phone-metrics">
        <div class="phone-metric"><b>${Number(item.onHand ?? item.on_hand ?? totalQty(batches))}</b><span>Expected on hand</span></div>
        <div class="phone-metric"><b>${batches.length}</b><span>Batches</span></div>
        <div class="phone-metric"><b>${expired || expiring}</b><span>Expiry alerts</span></div>
      </div>
      ${renderItemDetails(item, location)}
      ${renderModeActions()}
      <div id="phone-action-form"></div>
      ${state.mode === 'search' ? renderBatchList(batches) : ''}
    ` : `
      ${renderCompactItem(item, location, image)}
      ${renderModeActions()}
      <div id="phone-action-form"></div>
    `;
    panel.querySelector('#phone-item-image-input')?.addEventListener('change', handleItemImageUpload);
    if (state.mode === 'count') renderCountForm();
    if (state.mode === 'discard') renderDiscardForm();
  }

  function renderCompactItem(item, location, image) {
    return `
      <div class="phone-item-compact">
        <div class="phone-item-thumb-wrap">
          ${image ? `<img src="${esc(image)}" alt="">` : '<span>No image</span>'}
        </div>
        <div>
          <h2>${esc(item.name || 'Unnamed item')}</h2>
          <p class="phone-muted">${esc(item.sku || 'No SKU')} ${item.barcode ? '&middot; ' + esc(item.barcode) : ''}</p>
          <p class="phone-muted">Expected on hand: ${Number(item.onHand ?? item.on_hand ?? totalQty(state.batches))}</p>
          ${location ? `<p class="phone-muted">${esc(location)}</p>` : ''}
        </div>
      </div>
    `;
  }

  function renderBatchList(batches) {
    return `
      <h3>Batches</h3>
      <div class="phone-batches">
        ${batches.length ? batches.map(renderBatch).join('') : '<p class="phone-empty">No counted expiry batches yet.</p>'}
      </div>
    `;
  }

  function renderItemDetails(item, location) {
    const retail = money(item.retailPrice ?? item.price);
    const pricePerCase = money(item.pricePerCase);
    const cost = money(item.costPrice);
    const rows = [
      ['Location', location],
      ['Retail price', retail],
      ['Price / case', pricePerCase],
      ['Supplier', item.supplier],
      ['Department', departmentLabel(item)],
      ['SKU', item.sku],
      ['Barcode', item.barcode],
      ['Case barcode', item.caseBarcode],
      ['Case qty', item.caseQty],
      ['Supplier cost', cost],
      ['Low stock at', item.lowStockThreshold],
    ].filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '');
    if (!rows.length) return '';
    return `
      <dl class="phone-item-details">
        ${rows.map(([label, value]) => `
          <div>
            <dt>${esc(label)}</dt>
            <dd>${esc(value)}</dd>
          </div>
        `).join('')}
      </dl>
    `;
  }

  function renderModeActions() {
    if (state.mode === 'search') {
      return '';
    }
    return `
      <div class="phone-actions phone-actions-single">
        <button class="phone-action secondary" type="button" data-action="refresh">Refresh</button>
      </div>
    `;
  }

  async function handleItemImageUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !state.selectedItem || state.imageUploadPending) return;
    if (!can('items.edit')) {
      toast('This account cannot change item images.', 'warning');
      return;
    }
    const item = state.selectedItem;
    state.imageUploadPending = true;
    renderItem();
    try {
      toast('Uploading image...', 'info');
      const updated = await window.DB.uploadItemImage(item.id, file);
      if (state.selectedItem?.id !== item.id) return;
      state.selectedItem = { ...state.selectedItem, ...updated };
      clearLookupCache();
      toast('Image saved.', 'success');
    } catch (err) {
      toast(err.message || 'Image upload failed.', 'error');
    } finally {
      state.imageUploadPending = false;
      if (state.selectedItem?.id === item.id) renderItem();
    }
  }

  function renderBatch(batch, index) {
    const stateName = expiryState(batch.expiryDate);
    const cls = stateName ? ` is-${stateName}` : '';
    return `
      <button class="phone-batch${cls}" type="button" data-batch-id="${esc(batch.id)}">
        <strong>${esc(batchDisplayName(batch, index))}</strong>
        <span>Qty ${qtyOf(batch)} &middot; ${esc(describeExpiry(batch.expiryDate))}</span>
        ${batch.location ? `<span>${esc(batch.location)}</span>` : ''}
      </button>
    `;
  }

  function renderCountForm(batchId) {
    if (!state.batches.length) {
      renderNewCountBatchForm();
      return;
    }
    const selectedValue = selectedBatchValue(batchId);
    $('phone-action-form').innerHTML = `
      <form class="phone-form" id="phone-count-form">
        <div class="phone-field">
          <label for="phone-count-batch">Batch</label>
          <select id="phone-count-batch" required>${batchOptions()}</select>
        </div>
        <div class="phone-field">
          <label for="phone-count-qty">Actual quantity</label>
          <input id="phone-count-qty" type="number" min="0" step="1" inputmode="numeric" required />
        </div>
        <div class="phone-field" id="phone-count-expiry-wrap" hidden>
          <label for="phone-count-expiry">Expiration date</label>
          <input id="phone-count-expiry" type="date" />
        </div>
        <button type="submit">Save Count</button>
      </form>
    `;
    const select = $('phone-count-batch');
    const qty = $('phone-count-qty');
    const expiryWrap = $('phone-count-expiry-wrap');
    const expiry = $('phone-count-expiry');
    const fillQuantity = () => {
      const selected = findBatchById(select.value);
      const isNew = select.value === '__new__';
      qty.value = isNew ? '' : (selected ? String(qtyOf(selected)) : '');
      expiryWrap.hidden = !isNew;
      expiry.required = isNew;
      if (!isNew) expiry.value = '';
    };
    $('phone-count-form').addEventListener('submit', (event) => {
      window.IGSDiagnostics.action('phone:count', event.currentTarget, () => saveCount(event));
    });
    select.value = selectedValue;
    fillQuantity();
    select.addEventListener('change', fillQuantity);
    qty.focus();
  }

  function renderNewCountBatchForm() {
    $('phone-action-form').innerHTML = `
      <form class="phone-form" id="phone-new-count-batch-form">
        <h3>Count first expiration batch</h3>
        <div class="phone-field">
          <label for="phone-new-batch-qty">Counted quantity</label>
          <input id="phone-new-batch-qty" type="number" min="0" step="1" inputmode="numeric" required />
        </div>
        <div class="phone-field">
          <label for="phone-new-batch-expiry">Expiration date</label>
          <input id="phone-new-batch-expiry" type="date" required />
        </div>
        <button type="submit">Add Batch &amp; Save Count</button>
      </form>
    `;
    $('phone-new-count-batch-form').addEventListener('submit', (event) => {
      window.IGSDiagnostics.action('phone:count-new-batch', event.currentTarget, () => saveNewCountBatch(event));
    });
    $('phone-new-batch-qty').focus();
  }

  function renderDiscardForm(batchId) {
    if (!state.batches.length) {
      renderNewDiscardBatchForm();
      return;
    }
    const selectedValue = selectedBatchValue(batchId);
    $('phone-action-form').innerHTML = `
      <form class="phone-form" id="phone-discard-form">
        <div class="phone-field">
          <label for="phone-discard-batch">Batch</label>
          <select id="phone-discard-batch" required>${batchOptions()}</select>
        </div>
        <div class="phone-field">
          <label for="phone-discard-qty">Quantity to discard</label>
          <input id="phone-discard-qty" type="number" min="1" step="1" required />
          <span id="phone-discard-available" role="status"></span>
        </div>
        <div class="phone-field">
          <label for="phone-discard-reason">Reason</label>
          <select id="phone-discard-reason" required>${discardReasonOptions()}</select>
        </div>
        <div class="phone-field">
          <label for="phone-discard-expiry">Expiration date (optional)</label>
          <input id="phone-discard-expiry" type="date" />
        </div>
        <button type="submit">Save Discard</button>
      </form>
    `;
    const select = $('phone-discard-batch');
    const qtyInput = $('phone-discard-qty');
    const available = $('phone-discard-available');
    const updateAvailable = () => {
      const selected = findBatchById(select.value);
      const qty = selected ? qtyOf(selected) : 0;
      available.textContent = selected ? `${qty} available` : '';
      qtyInput.max = selected ? String(qty) : '';
      $('phone-discard-expiry').value = selected?.expiryDate || '';
    };
    $('phone-discard-form').addEventListener('submit', (event) => {
      window.IGSDiagnostics.action('phone:discard', event.currentTarget, () => saveDiscard(event));
    });
    select.value = selectedValue;
    select.addEventListener('change', updateAvailable);
    updateAvailable();
    qtyInput.focus();
  }

  function discardReasonOptions() {
    return '<option value="">Select reason...</option>' + state.discardReasons
      .map(reason => `<option value="${esc(reason)}">${esc(reason)}</option>`)
      .join('');
  }

  function renderNewDiscardBatchForm() {
    $('phone-action-form').innerHTML = `
      <form class="phone-form" id="phone-new-discard-batch-form">
        <h3>Add batch and discard</h3>
        <div class="phone-field">
          <label for="phone-new-discard-qty">Quantity to discard</label>
          <input id="phone-new-discard-qty" type="number" min="1" step="1" inputmode="numeric" required />
        </div>
        <div class="phone-field">
          <label for="phone-new-discard-expiry">Expiration date (optional)</label>
          <input id="phone-new-discard-expiry" type="date" />
        </div>
        <div class="phone-field">
          <label for="phone-new-discard-reason">Reason</label>
          <select id="phone-new-discard-reason" required>${discardReasonOptions()}</select>
        </div>
        <button type="submit">Add Batch &amp; Save Discard</button>
      </form>
    `;
    $('phone-new-discard-batch-form').addEventListener('submit', (event) => {
      window.IGSDiagnostics.action('phone:discard-new-batch', event.currentTarget, () => saveNewDiscardBatch(event));
    });
    $('phone-new-discard-qty').focus();
  }

  function isActionFormOpen() {
    return Boolean(
      document.getElementById('phone-count-form') ||
      document.getElementById('phone-new-count-batch-form') ||
      document.getElementById('phone-discard-form') ||
      document.getElementById('phone-new-discard-batch-form') ||
      document.getElementById('phone-new-item-form')
    );
  }

  async function loadNewItemOptions() {
    const errors = [];
    const safeOptionLoad = async (label, fn, fallback = []) => {
      try {
        return await fn();
      } catch (err) {
        errors.push(label);
        window.IGSDiagnostics.capture(`phone:${label}-load`, err, { toast: false });
        return fallback;
      }
    };
    const [departments, supplierRows, legacySuppliers] = await Promise.all([
      safeOptionLoad('departments', () => window.DB.getAllDepartments?.() || []),
      safeOptionLoad('suppliers', () => window.DB.getAllSuppliers?.() || []),
      safeOptionLoad('legacy-suppliers', () => window.DB.getSetting?.('suppliers') || []),
    ]);
    const supplierMap = new Map();
    (supplierRows || []).forEach((supplier) => {
      const name = String(supplier?.name || '').trim();
      if (name) supplierMap.set(name, { id: supplier.id || '', name });
    });
    (legacySuppliers || []).forEach((name) => {
      const label = String(name || '').trim();
      if (label && !supplierMap.has(label)) supplierMap.set(label, { id: '', name: label });
    });
    state.newItemOptionsError = errors.length ? 'Some department or supplier options are unavailable right now.' : '';
    return {
      departments: (departments || []).filter(department => !department.parentId),
      subdepartments: (departments || []).filter(department => department.parentId),
      suppliers: Array.from(supplierMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  function departmentOptionList(departments, selectedId = '', emptyLabel = 'Select department...') {
    return [`<option value="">${esc(emptyLabel)}</option>`, ...departments.map(department => {
      const label = [department.code, department.name].filter(Boolean).join(' ');
      return `<option value="${esc(department.id)}"${department.id === selectedId ? ' selected' : ''}>${esc(label)}</option>`;
    })].join('');
  }

  function optionList(values, selectedValue, emptyLabel) {
    return [
      `<option value="">${esc(emptyLabel)}</option>`,
      ...values.map((value) => {
        const label = typeof value === 'string' ? value : value.name;
        const val = typeof value === 'string' ? value : value.name;
        const idAttr = typeof value === 'string' || !value.id ? '' : ` data-id="${esc(value.id)}"`;
        const selected = val === selectedValue ? ' selected' : '';
        return `<option value="${esc(val)}"${idAttr}${selected}>${esc(label)}</option>`;
      }),
    ].join('');
  }

  async function renderNewItemForm(barcode) {
    if (!can('items.create')) {
      toast('This account cannot add new items.', 'warning');
      return;
    }
    const value = String(barcode || state.pendingBarcode || $('phone-search')?.value || '').trim();
    const el = $('phone-results');
    const options = await loadNewItemOptions();
    state.pendingBarcode = value;
    el.innerHTML = `
      <form class="phone-form phone-new-item" id="phone-new-item-form">
        <div>
          <h3>Add New Item</h3>
          <p class="phone-muted">This saves to the inventory server.</p>
          ${state.newItemOptionsError ? `<p class="phone-empty">${esc(state.newItemOptionsError)}</p>` : ''}
        </div>
        <div class="phone-field">
          <label for="phone-new-name">Item name</label>
          <input id="phone-new-name" type="text" required autocomplete="off" />
        </div>
        <div class="phone-field">
          <label for="phone-new-sku">SKU</label>
          <input id="phone-new-sku" type="text" required autocomplete="off" />
        </div>
        <div class="phone-field">
          <label for="phone-new-barcode">Barcode</label>
          <input id="phone-new-barcode" type="text" required value="${esc(value)}" autocomplete="off" />
        </div>
        <div class="phone-field">
          <label for="phone-new-department">Department</label>
          <select id="phone-new-department" required>
            ${departmentOptionList(options.departments)}
          </select>
        </div>
        <div class="phone-field">
          <label for="phone-new-subdepartment">Subdepartment</label>
          <select id="phone-new-subdepartment" disabled>
            <option value="">Select department first...</option>
          </select>
        </div>
        <div class="phone-field">
          <label for="phone-new-supplier">Supplier</label>
          <select id="phone-new-supplier">
            ${optionList(options.suppliers, '', 'Select supplier...')}
          </select>
        </div>
        <div class="phone-field">
          <label for="phone-new-price">Retail price</label>
          <input id="phone-new-price" type="number" min="0" step="0.01" inputmode="decimal" />
        </div>
        <div class="phone-field">
          <label for="phone-new-qty">Opening quantity</label>
          <input id="phone-new-qty" type="number" min="0" step="1" inputmode="numeric"${can('stock.receive') ? '' : ' disabled'} />
          ${can('stock.receive') ? '' : '<span class="phone-field-help">Opening stock requires Receive Stock permission. The item will start at zero.</span>'}
        </div>
        ${can('items.edit') ? `<div class="phone-field">
          <label for="phone-new-image">Item image (optional)</label>
          <input id="phone-new-image" type="file" accept="image/*" capture="environment" />
          <span class="phone-field-help">Take a photo or choose one. It is resized and stored only after the item is saved.</span>
        </div>` : ''}
        <div class="phone-form-actions">
          <button type="submit">Save Item</button>
          <button class="secondary" type="button" data-cancel-new-item>Cancel</button>
        </div>
      </form>
    `;
    $('phone-new-department')?.addEventListener('change', () => {
      const departmentId = $('phone-new-department').value;
      const select = $('phone-new-subdepartment');
      const children = options.subdepartments.filter(department => department.parentId === departmentId);
      select.innerHTML = departmentOptionList(children, '', children.length ? 'No subdepartment' : 'No subdepartments');
      select.disabled = !departmentId || !children.length;
    });
    $('phone-new-name')?.focus();
  }

  async function saveNewItem(event) {
    event.preventDefault();
    if (state.newItemPending) {
      toast('The new item is still saving.', 'warning');
      return;
    }
    if (!can('items.create')) {
      toast('This account cannot add new items.', 'warning');
      return;
    }
    const name = $('phone-new-name').value.trim();
    const sku = $('phone-new-sku').value.trim();
    const barcode = $('phone-new-barcode').value.trim();
    const departmentId = $('phone-new-department').value;
    const subdepartmentId = $('phone-new-subdepartment').value || null;
    const supplierSelect = $('phone-new-supplier');
    const supplier = supplierSelect.value.trim();
    const supplierId = supplierSelect.selectedOptions?.[0]?.dataset?.id || null;
    const priceRaw = $('phone-new-price').value.trim();
    const price = priceRaw ? Number(priceRaw) : 0;
    const quantityRaw = $('phone-new-qty').value.trim();
    const initialQty = quantityRaw ? phoneUnitQuantity(quantityRaw) : 0;
    const image = $('phone-new-image')?.files?.[0] || null;
    if (!name || !sku || !barcode || !departmentId) {
      toast('Name, SKU, barcode, and department are required.', 'error');
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      toast('Retail price must be zero or greater.', 'error');
      return;
    }
    if (!Number.isSafeInteger(initialQty) || initialQty < 0) {
      toast('Opening quantity must be a whole number of zero or greater.', 'error');
      return;
    }
    if (initialQty > 0 && !can('stock.receive')) {
      toast('This account cannot add opening stock. Leave quantity at zero.', 'warning');
      return;
    }
    const existing = (await lookupItems(barcode, { exact: true })).find((item) => {
      const variants = barcodeVariants(barcode);
      return codeMatches(item.barcode, variants) || codeMatches(item.sku, variants);
    });
    if (existing) {
      toast('That barcode already exists. Opening the item.', 'warning');
      await selectItem(existing);
      return;
    }
    const item = {
      name,
      sku,
      barcode,
      departmentId,
      subdepartmentId,
      supplier,
      supplierId,
      price: Number.isFinite(price) ? price : 0,
      retailPrice: Number.isFinite(price) ? price : 0,
      quantity: Number.isFinite(initialQty) && initialQty > 0 ? initialQty : 0,
      lowStockThreshold: 10,
      notes: 'Added from phone scanner',
    };
    state.newItemPending = true;
    const submit = event.target.querySelector?.('button[type="submit"]');
    if (submit) submit.disabled = true;
    try {
      const itemId = await window.DB.saveItemWithStock(item, initialQty);
      clearLookupCache();
      const saved = await window.DB.getItemById(itemId);
      await selectItem(saved);
      if (!image) {
        toast('Item added.', 'success');
        return;
      }
      try {
        const updated = await window.DB.uploadItemImage(itemId, image);
        state.selectedItem = { ...state.selectedItem, ...updated };
        clearLookupCache();
        renderItem();
        toast('Item and image added.', 'success');
      } catch (err) {
        toast(`Item added, but the image was not saved. ${err.message || 'Choose another image and try again.'}`, 'warning');
      }
    } finally {
      state.newItemPending = false;
      if (submit?.isConnected) submit.disabled = false;
    }
  }

  async function saveCount(event) {
    return runPhoneStockAction(event, performCount);
  }

  async function performCount(event, action) {
    event.preventDefault();
    const item = state.selectedItem;
    const batchId = $('phone-count-batch').value;
    const qty = phoneUnitQuantity($('phone-count-qty').value);
    const batch = findBatchById(batchId);
    if (!item || !Number.isSafeInteger(qty) || qty < 0) return;
    const source = state.selectedItemSource;
    if (batchId === '__new__') {
      const expiryDate = $('phone-count-expiry').value;
      if (!expiryDate) {
        toast('Choose an expiration date for the new batch.', 'warning');
        return;
      }
      if (!await confirmModalAsync('Confirm Count', `${esc(item.name || item.sku)}\nCount: ${qty} units\nNew expiration batch\nExpiration: ${esc(expiryDate)}`)) return;
      if (!action.current()) return;
      await window.DB.countNewBatch(item.id, qty, { expiry_date: expiryDate }, phoneCountBaseline(item));
      clearLookupCache();
      if(!action.current())return;
      toast('New batch count saved.', 'success');
      await finishAction(source, 'Count saved.', { reopenScanner: true });
      return;
    }
    if (!batch) return;
    const oldQty = qtyOf(batch);
    if (!await confirmModalAsync('Confirm Count', `${esc(item.name || item.sku)}\nCount: ${qty} units\nCurrent: ${oldQty} units\nAdjustment: ${qty - oldQty > 0 ? '+' : ''}${qty - oldQty}\nExpiration: ${esc(batch.expiryDate || 'Not set')}`)) return;
    if (!action.current()) return;
    await window.DB.countStock(batchId, qty, oldQty);
    clearLookupCache();
    if(!action.current())return;
    toast('Count saved.', 'success');
    await finishAction(source, 'Count saved.', { reopenScanner: true });
  }

  async function saveNewCountBatch(event) {
    return runPhoneStockAction(event, performNewCountBatch);
  }

  async function performNewCountBatch(event, action) {
    event.preventDefault();
    const item = state.selectedItem;
    const qty = phoneUnitQuantity($('phone-new-batch-qty').value);
    const expiryDate = $('phone-new-batch-expiry').value;
    if (!item || !Number.isSafeInteger(qty) || qty < 0 || !expiryDate) return;
    const source = state.selectedItemSource;
    if (!await confirmModalAsync('Confirm Count', `${esc(item.name || item.sku)}\nCount: ${qty} units\nNew batch\nExpiration: ${esc(expiryDate || 'Not set')}`)) return;
    if (!action.current()) return;
    await window.DB.countNewBatch(item.id, qty, {
      expiry_date: expiryDate,
    }, phoneCountBaseline(item));
    clearLookupCache();
    if(!action.current())return;
    toast('Batch added and count saved.', 'success');
    await finishAction(source, 'Count saved.', { reopenScanner: true });
  }

  function resetActionLookup() {
    state.selectedItem = null;
    state.batches = [];
    state.lookupSource = 'search';
    state.selectedItemSource = 'search';
    $('phone-search').value = '';
    $('phone-results').replaceChildren();
    $('phone-action-form').replaceChildren();
    stopScannerPanel(true);
    renderEmptyItemPanel();
    $('phone-search').focus();
  }

  async function finishAction(source, message, { reopenScanner = false } = {}) {
    clearLookupCache();
    if (source !== 'camera') {
      resetActionLookup();
      return;
    }
    state.selectedItem = null;
    state.batches = [];
    $('phone-search').value = '';
    $('phone-results').replaceChildren();
    $('phone-action-form').replaceChildren();
    stopScannerPanel(true);
    if (reopenScanner) {
      renderEmptyItemPanel();
      try {
        await toggleScanner();
      } catch (err) {
        toast(err.message || 'Scanner failed. Tap Scan to try again.', 'error');
      }
      return;
    }
    const panel = $('phone-item-panel');
    panel.hidden = false;
    panel.className = 'phone-panel phone-item-empty';
    panel.innerHTML = `
      <div class="phone-count-complete">
        <p class="phone-empty">${esc(message)}</p>
        <button class="phone-action primary" id="phone-count-scan-again" type="button">Scan Again</button>
      </div>
    `;
    $('phone-count-scan-again').addEventListener('click', () => {
      renderEmptyItemPanel();
      toggleScanner();
    });
  }

  async function saveDiscard(event) {
    return runPhoneStockAction(event, performDiscard);
  }

  async function performDiscard(event, action) {
    event.preventDefault();
    const item = state.selectedItem;
    const batchId = $('phone-discard-batch').value;
    const qty = phoneUnitQuantity($('phone-discard-qty').value);
    const reason = $('phone-discard-reason').value.trim();
    const expiryDate = $('phone-discard-expiry').value;
    const batch = findBatchById(batchId);
    const available = batch ? qtyOf(batch) : 0;
    if (!item || !batch || !Number.isSafeInteger(qty) || qty <= 0 || !reason) return;
    if (qty > available) {
      toast(`Only ${available} available in that batch.`, 'error');
      return;
    }
    const source = state.selectedItemSource;
    if (!await confirmModalAsync('Confirm Discard', `${esc(item.name || item.sku)}\nDiscard: ${qty} units\nReason: ${esc(reason)}\nExpiration: ${esc(expiryDate || 'Not set')}\nRemaining after discard: ${available - qty} units`)) return;
    if (!action.current()) return;
    await window.DB.discardStock(batchId, qty, reason, { expiry_date: expiryDate || null }, {expectedQuantity:available});
    clearLookupCache();
    if(!action.current())return;
    toast('Discard saved.', 'success');
    await finishAction(source, 'Discard saved.');
  }

  async function saveNewDiscardBatch(event) {
    return runPhoneStockAction(event, performNewDiscardBatch);
  }

  async function performNewDiscardBatch(event, action) {
    event.preventDefault();
    const item = state.selectedItem;
    const qty = phoneUnitQuantity($('phone-new-discard-qty').value);
    const expiryDate = $('phone-new-discard-expiry').value;
    const reason = $('phone-new-discard-reason').value.trim();
    if (!item || !Number.isSafeInteger(qty) || qty <= 0 || !reason) return;
    const source = state.selectedItemSource;
    if (!await confirmModalAsync('Confirm Discard', `${esc(item.name || item.sku)}\nDiscard: ${qty} units\nReason: ${esc(reason)}\nExpiration: ${esc(expiryDate || 'Not set')}\nDiscovered stock; no active batch`)) return;
    if (!action.current()) return;
    await window.DB.discardNewBatch(item.id, qty, reason, { expiry_date: expiryDate || null });
    clearLookupCache();
    if(!action.current())return;
    toast('Batch added and discard saved.', 'success');
    await finishAction(source, 'Discard saved.');
  }


  function phoneUnitQuantity(value) {
    const raw=String(value ?? '').trim();
    return raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  }

  function phoneCountBaseline(item) {
    const baseline={expectedNoActiveBatches:state.batches.length===0};
    if(item.on_hand != null && Number.isFinite(Number(item.on_hand))) {
      baseline.expectedUnallocatedQuantity=Number(item.on_hand)-totalQty(state.batches);
    }
    return baseline;
  }

  async function runPhoneStockAction(event, work) {
    event.preventDefault();
    if(state.actionPending){toast('A stock operation is still awaiting confirmation.','warning');return;}
    const item=state.selectedItem,mode=state.mode,serial=state.selectionRequestSerial;
    const site=window.IGSSite?.getActiveId?.();
    const form=event.target || event.currentTarget;
    const draft=()=>form?.querySelectorAll ? JSON.stringify(Array.from(form.querySelectorAll('input,select,textarea')).map(input=>[input.id,input.value])) : '';
    const values=draft();
    const current=()=>state.selectedItem===item && state.mode===mode && state.selectionRequestSerial===serial &&
      window.IGSSite?.getActiveId?.()===site && form?.isConnected!==false && draft()===values;
    if (state.serverOnline === false) {
      toast('Reconnect to save. Your entries are still here.', 'warning');
      return;
    }
    state.actionPending=true;
    form?.setAttribute?.('aria-busy', 'true');
    try {return await work(event,{current});}
    catch(err){
      if(err?.status===409){if(current())toast(err.message || 'Stock changed. Refresh before saving again.','warning');return;}
      if(!err.status || err.status>=500)err.message='Could not confirm the stock operation. Retry the same values or check Activity before starting again. '+err.message;
      throw err;
    } finally {
      state.actionPending = false;
      form?.removeAttribute?.('aria-busy');
    }
  }

  async function queueLabel() {
    const item = state.selectedItem;
    if (!item) return;
    await window.DB.addPrintQueueItem({
      itemId: item.id,
      labelData: {
        name: item.name,
        sku: item.sku,
        barcode: item.barcode || item.sku || item.id,
      },
      copies: 1,
      requestedBy: 'phone',
    });
    toast('Label queued.', 'success');
  }

  async function refreshSelected() {
    if (!state.selectedItem) return;
    const item=state.selectedItem,mode=state.mode,serial=++state.selectionRequestSerial,site=window.IGSSite?.getActiveId?.();
    clearLookupCache();
    const fresh = (await lookupItems(item.id, { exact: true }))[0];
    if(state.selectedItem!==item || state.mode!==mode || state.selectionRequestSerial!==serial || window.IGSSite?.getActiveId?.()!==site)return;
    if (fresh) await selectItem(fresh);
  }

  async function refreshAfterSync() {
    if (state.refreshingAfterSync) return;
    state.refreshingAfterSync = true;
    try {
      clearLookupCache();
      if (state.selectedItem && !isActionFormOpen()) {
        const selectedId = state.selectedItem.id;
        const fresh = (await lookupItems(selectedId, { exact: true }))[0];
        if (fresh) {
          const batches = await window.DB.getBatchesByItem(fresh.id);
          if (state.selectedItem?.id !== selectedId || isActionFormOpen()) return;
          state.selectedItem = fresh;
          state.batches = batches;
          state.batches.sort((a, b) => String(a.expiryDate || '9999').localeCompare(String(b.expiryDate || '9999')));
          renderItem();
        }
      }
    } finally {
      state.refreshingAfterSync = false;
    }
  }

  function cameraUnavailableReason() {
    if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return 'Live camera scanning needs HTTPS on this phone. You can still type or paste a barcode/SKU below.';
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return 'This browser does not expose camera access here. You can still type or paste a barcode/SKU below.';
    }
    return '';
  }

  function showCameraUnavailable(message) {
    const panel = $('phone-scanner');
    const button = $('phone-scan-toggle');
    if (state.scanner) {
      state.scanner.stop();
      state.scanner = null;
    }
    panel.hidden = false;
    panel.innerHTML = `
      <div class="phone-camera-message">
        <strong>Camera scanner unavailable</strong>
        <p>${esc(message)}</p>
      </div>
    `;
    button.classList.remove('is-active');
    button.textContent = 'Scan';
    button.setAttribute?.('aria-label', 'Start scanner');
  }

  function stopScannerPanel(clearMessage = false) {
    const panel = $('phone-scanner');
    const button = $('phone-scan-toggle');
    if (state.scanner) {
      state.scanner.stop();
      state.scanner = null;
    }
    // A decode can already be awaiting an item lookup when the user taps Stop.
    // Invalidate it so a late callback cannot replace the item being counted.
    state.scannerGeneration++;
    state.scannerBusy = false;
    panel.hidden = true;
    button.classList.remove('is-active');
    button.textContent = 'Scan';
    button.setAttribute?.('aria-label', 'Start scanner');
    document.body.classList.remove('is-scanning');
    if (clearMessage) scanFeedback('');
  }

  async function toggleScanner() {
    const panel = $('phone-scanner');
    const button = $('phone-scan-toggle');
    if (state.scanner) {
      stopScannerPanel(true);
      return;
    }
    const unavailable = cameraUnavailableReason();
    if (unavailable) {
      showCameraUnavailable(unavailable);
      return;
    }
    panel.hidden = false;
    panel.replaceChildren();
    scanFeedback('');
    button.classList.add('is-active');
    button.textContent = 'Stop';
    button.setAttribute?.('aria-label', 'Stop scanner');
    document.body.classList.add('is-scanning');
    const scannerGeneration = ++state.scannerGeneration;
    state.scanner = window.openInlineScanner(panel, async (raw) => {
      if (scannerGeneration !== state.scannerGeneration) return;
      const value = String(raw || '').trim();
      const now = Date.now();
      if (!value) return;
      if (state.scannerBusy) return;
      if (value === state.lastScanRaw && now - state.lastScanAt < 2500) return;
      state.scannerBusy = true;
      state.lastScanRaw = value;
      state.lastScanAt = now;
      $('phone-search').value = value;
      scanFeedback(`Read ${value}. Searching...`);
      try {
        const result = await selectByQuery(value, 'camera', () => scannerGeneration === state.scannerGeneration);
        if (scannerGeneration !== state.scannerGeneration) return;
        if (result.type === 'stale') return;
        if (result.type === 'found') {
          scanFeedback(`Found ${result.item.name || result.item.sku || result.item.barcode || 'item'}.`, 'ok');
          stopScannerPanel(false);
        } else if (result.type === 'multiple') {
          scanFeedback(`Read ${value}. Pick one of ${result.matches.length} matches below.`, 'ok');
          stopScannerPanel(false);
        } else {
          scanFeedback(`Read ${value}. No matching item found.`, 'error');
          stopScannerPanel(false);
        }
      } catch (err) {
        if (scannerGeneration !== state.scannerGeneration) return;
        scanFeedback(err.message || 'Search failed after scan.', 'error');
      } finally {
        if (scannerGeneration === state.scannerGeneration) {
          setTimeout(() => {
            if (scannerGeneration === state.scannerGeneration) state.scannerBusy = false;
          }, 700);
        }
      }
    }, { continuous: true, rawMode: true, cooldownMs: 1400 });
  }

  function bindEvents() {
    const siteSelect = $('phone-site-select');
    if (siteSelect) {
      siteSelect.addEventListener('change', () => window.IGSSite?.setActiveId(siteSelect.value).catch(err => window.showToast?.(err.message || 'Could not change site.', 'error')));
    }
    document.querySelectorAll('[data-mode]').forEach(button => {
      if(button.dataset.mode!=='search' && window.IGSAuth?.hasPermission)button.disabled=!window.IGSAuth.hasPermission('stock.count');
      button.addEventListener('click', () => applyMode(button.dataset.mode));
    });
    $('phone-back-button').addEventListener('click', showModeLauncher);
    $('phone-search-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      await selectByQuery($('phone-search').value, 'search');
    });
    $('phone-results').addEventListener('click', async (event) => {
      const addButton = event.target.closest('[data-add-new-item]');
      const cancelButton = event.target.closest('[data-cancel-new-item]');
      if (addButton && window.IGSStock) return window.IGSStock.addPhoneItem(addButton.dataset.addNewItem);
      if (addButton) await renderNewItemForm(addButton.dataset.addNewItem || $('phone-search').value);
      if (cancelButton) renderResults([], state.pendingBarcode || $('phone-search').value);
    });
    $('phone-results').addEventListener('submit', async (event) => {
      if (event.target.id !== 'phone-new-item-form') return;
      await window.IGSDiagnostics.action('phone:add-item', event.currentTarget, () => saveNewItem(event));
    });
    $('phone-search').addEventListener('input', () => {
      state.selectionRequestSerial++;
      state.pendingSelection = null;
      state.lookupSource = 'search';
      const query = $('phone-search').value;
      clearTimeout(state.lookupTimer);
      const requestSerial = ++state.lookupRequestSerial;
      if (!norm(query)) {
        clearResults();
        scanFeedback('');
        return;
      }
      state.lookupTimer = setTimeout(async () => {
        try {
          const matches = await lookupItems(query);
          if (requestSerial !== state.lookupRequestSerial || query !== $('phone-search').value) return;
          renderResults(matches, query);
        } catch (err) {
          if (requestSerial === state.lookupRequestSerial) {
            window.IGSDiagnostics.capture('phone:lookup', err, { toast: false });
            toast(err.message || 'Could not search inventory.', 'error');
          }
        }
      }, 250);
    });
    $('phone-scan-toggle').addEventListener('click', () => {
      toggleScanner().catch(err => toast(err.message || 'Scanner failed.', 'error'));
    });
    window.addEventListener('igs-site-change', () => {
      showModeLauncher();
      clearLookupCache();
      loadPhoneContext().catch(err => toast(err.message || 'Could not load phone options.', 'error'));
    });
    $('phone-item-panel').addEventListener('click', async (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      const batchId = event.target.closest('[data-batch-id]')?.dataset.batchId;
      if (batchId && state.mode === 'count') renderCountForm(batchId);
      if (batchId && state.mode === 'discard') renderDiscardForm(batchId);
      if (action === 'search') applyMode('search');
      if (action === 'count') applyMode('count');
      if (action === 'discard') applyMode('discard');
      if (action === 'label') await queueLabel();
      if (action === 'refresh') await refreshSelected();
    });
    $('phone-item-panel').addEventListener('submit', async (event) => {
      if (event.target.id === 'phone-count-form' || event.target.id === 'phone-discard-form') {
        event.preventDefault();
      }
    });
  }

  let healthRequest;
  function showConnection(online) {
    if (state.serverOnline === online) return;
    if (state.serverOnline !== null) {
      clearLookupCache();
      if (online) toast('Connection to the IGS server restored.', 'success');
      else toast('Connection to the IGS server was lost.', 'error');
    }
    state.serverOnline = online;
    const badge = $('phone-connection');
    badge.dataset.state = online ? 'online' : 'offline';
    badge.textContent = online ? 'Connected' : 'Offline · Reconnect to save changes';
  }

  async function updateSyncState() {
    healthRequest?.abort();
    const controller = healthRequest = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch('/api/health', { credentials: 'include', cache: 'no-store', signal: controller.signal });
      if (healthRequest === controller) showConnection(res.ok);
    } catch {
      if (healthRequest === controller) showConnection(false);
    } finally { clearTimeout(timer); }
  }

  async function boot() {
    if (!await window.IGSAuth.ready) return;
    await window.IGSSite?.ready;
    const siteSelect = $('phone-site-select');
    if (siteSelect) {
      siteSelect.innerHTML = (window.IGSSite?.getSites?.() || []).map(site =>
        `<option value="${esc(site.id)}"${site.id === window.IGSSite?.getActiveId?.() ? ' selected' : ''}>${esc(site.name || '')}</option>`
      ).join('');
    }
    bindEvents();
    document.body.classList.add('phone-mode');
    showModeLauncher();
    function pauseCamera() {
      if (state.scanner) stopScannerPanel(true);
    }
    window.addEventListener('pagehide', pauseCamera);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pauseCamera();
      else { clearLookupCache(); updateSyncState(); }
    });
    window.addEventListener('offline', () => { healthRequest?.abort(); showConnection(false); });
    window.addEventListener('online', updateSyncState);
    if (!window.IGSStock && window.EventSource && window.IGSAuth.hasPermission('inventory.read')) {
      const events = new EventSource(window.IGSApi.apiUrl('/api/inventory-events'), { withCredentials: true });
      events.onopen = clearLookupCache;
      events.onmessage = () => refreshAfterSync().catch(err =>
        window.IGSDiagnostics.capture('phone:refresh', err, { toast: false }));
    }
    await loadPhoneContext();
    await updateSyncState();
    setInterval(updateSyncState, 5000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => boot().catch(err => toast(err.message || 'Phone app failed.', 'error')));
  } else {
    boot().catch(err => toast(err.message || 'Phone app failed.', 'error'));
  }
}());
