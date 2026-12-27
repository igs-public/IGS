/**
 * scan.js — Unified Stock Operations (Receive, Count, Discard)
 * IGS Inventory App — igs2.0
 *
 * Consolidates receive, count, and discard-entry flows into one page.
 * User selects action (Receive Stock, Stock Count, Log Discard) → scan → form → confirm
 * Reduces code duplication by ~67%.
 *
 * Layout: split panel — left = form steps, right = inline camera + last-scanned list
 */

'use strict';

window.IGS_PAGES = window.IGS_PAGES || {};
window.IGS_PAGES['scan'] = {
  async init(container, options = {}) {
    const ACTION_CONFIG = {
      receive: {
        label: 'Receive Stock',
        emoji: '📥',
        color: 'var(--color-receive, #2563eb)',
        fields: ['qty', 'expiry', 'supplier', 'received-date', 'note'],
        batches: false, // go directly to form
        logType: 'batch_in',
      },
      count: {
        label: 'Stock Count',
        emoji: '📋',
        color: 'var(--color-count, #9333ea)',
        fields: ['qty', 'notes'],
        batches: true, // select batch first
        logType: 'count',
      },
      discard: {
        label: 'Log Discard',
        emoji: '🗑️',
        color: 'var(--color-discard, #dc2626)',
        fields: ['qty', 'reason', 'notes'],
        batches: true, // select batch first
        logType: 'discard',
      },
    };

    let currentAction = null;
    let selectedItem = null;
    let selectedBatch = null;
    let suppliers = [];
    let discardReasons = [];
    let wp = null;
    let disposed = false, revision = 0, pending = false;
    const can = permission => !window.IGSAuth?.hasPermission || window.IGSAuth.hasPermission(permission);
    const $id = id => container.querySelector('#' + id);
    const qtyOf = batch => Number(batch?.remaining ?? batch?.openQty ?? batch?.quantity ?? batch?.qty ?? 0);
    const localDate = () => { const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
    container._pageCleanup = () => {
      disposed = true;revision++;
      wp?.destroy();
    };

    renderShell();
    await loadConfig();
    if (disposed) return;
    bindActionSelector();

    // ── Deep-link from shelf map: #scan?action=count&item=42&shelf=7 ──────
    const _hashParams = new URLSearchParams(
      window.location.hash.includes('?') ? window.location.hash.split('?')[1] : ''
    );
    const route=window.location.hash.replace(/^#/, '').split('?')[0];
    const _deepAction = options.action || _hashParams.get('action') || ({receive:'receive',count:'count','discard-entry':'discard'})[route];   // 'count' | 'receive' | 'discard'
    const _deepItemId = _hashParams.get('item');     // item id as string
    const _deepShelf  = _hashParams.get('shelf');    // shelf/location id

    if (_deepAction && ACTION_CONFIG[_deepAction]) {
      const sel = $id('action-selector');
      if (sel) {
        sel.value = _deepAction;
        await selectAction({ target: sel });
      }

      if (_deepItemId && wp && !disposed) {
        const version=revision;
        const matches=await window.DB.lookupItems(_deepItemId,{exact:true});
        if(!disposed && revision===version){const match=matches.find(i=>String(i.id)===String(_deepItemId));if(match)await onItemSelected(match);}
      }
    }

    // ── Shell ─────────────────────────────────────────────────────────────
    function renderShell() {
      container.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
          <h2 class="page-title" id="page-title" style="margin:0">📦 Stock Operations</h2>
          <select id="action-selector" class="worker-select" style="width:200px;font-size:14px">
            <option value="">— Select operation —</option>
            <option value="receive">📥 Receive Stock</option>
            <option value="count">📋 Stock Count</option>
            <option value="discard">🗑️ Log Discard</option>
          </select>
        </div>

        <!-- Action-inactive placeholder -->
        <div id="action-placeholder" class="worker-card" style="text-align:center;padding:40px">
          <div style="font-size:48px;margin-bottom:16px">👇</div>
          <p>Select an operation above to begin.</p>
        </div>

        <!-- Main form (hidden until action selected) -->
        <div id="action-form" style="display:none">
          <div class="igs-split-layout">
            <!-- LEFT: form steps -->
            <div class="igs-split-layout__form">

              <!-- Step 1: Search -->
              <div class="worker-card" id="step-search">
                <div class="worker-card__header">Step 1 — Find Item</div>
                <div class="worker-search-wrap">
                  <input
                    id="search-input"
                    class="worker-search-input"
                    type="search"
                    placeholder="Search by name, SKU, or barcode…"
                    autocomplete="off" autocorrect="off" spellcheck="false"
                  />
                  <div id="search-dropdown" class="worker-dropdown" style="display:none"></div>
                </div>
                <button id="scan-btn" class="btn btn-secondary igs-scan-toggle-btn"
                  style="margin-top:10px;width:100%;font-size:13px">📷 Scan Shelf QR / Barcode</button>
              </div>

              <!-- Step 2: Item confirmed / Batch selector -->
              <div class="worker-card" id="step-item-or-batch" style="display:none">
                <div class="worker-card__header" id="step-item-or-batch-header"></div>
                <div id="item-badge" class="worker-item-badge"></div>
                <div id="batch-list" class="worker-batch-list" style="display:none"></div>
                <button id="change-item-btn" class="btn btn-secondary" style="margin-top:10px;font-size:12px;display:none">✕ Change Item</button>
              </div>

              <!-- Step 3: Form details -->
              <div class="worker-card" id="step-form" style="display:none">
                <div class="worker-card__header" id="step-form-header"></div>
                <div id="batch-info" class="worker-batch-info" style="display:none"></div>
                <div class="worker-form" id="form-fields"></div>
                <div class="worker-actions">
                  <button id="form-cancel" class="btn btn-secondary">Start Over</button>
                  <button id="form-confirm" class="btn btn-primary">✅ Confirm</button>
                </div>
              </div>

              <!-- Success state -->
              <div class="worker-card worker-success" id="step-success" style="display:none">
                <div style="font-size:48px;margin-bottom:12px">✅</div>
                <div id="success-msg" class="worker-success__msg"></div>
                <div class="worker-actions" style="justify-content:center;margin-top:20px">
                  <button id="btn-another" class="btn btn-primary">Do Another</button>
                  <a href="#dashboard" class="btn btn-secondary">Dashboard</a>
                </div>
              </div>

            </div><!-- /igs-split-layout__form -->

            <!-- RIGHT: inline camera panel -->
            <div class="igs-split-layout__scanner" id="scanner-col">
              <div class="worker-card" id="scanner-card">
                <div class="worker-card__header" style="display:flex;align-items:center;justify-content:space-between">
                  <span>📷 Scanner</span>
                  <button id="scanner-close" class="btn btn-secondary"
                    style="font-size:11px;padding:3px 10px;display:none">✕ Stop</button>
                </div>
                <div id="scanner-idle" class="igs-scanner-idle">
                  <div class="igs-scanner-idle__icon">📷</div>
                  <p>Click <strong>Scan</strong> to open the camera here.</p>
                </div>
                <div id="inline-panel"></div>
              </div>

              <!-- Last-scanned list -->
              <div class="worker-card" id="last-scanned-card" style="display:none">
                <div class="worker-card__header">🕐 Last Scanned</div>
                <ul class="igs-last-scanned-list" id="last-scanned-list"></ul>
              </div>
            </div>

          </div><!-- /igs-split-layout -->
        </div>
      `;
    }

    // ── Load config (suppliers, discard reasons) ────────────────────────
    async function loadConfig() {
      const [master, reasons] = await Promise.all([window.DB.getAllSuppliers(),window.DB.getSetting('discardReasons')]);
      suppliers = [...new Set(master.map(row=>row.name).filter(Boolean))].sort();
      discardReasons = Array.isArray(reasons)&&reasons.length ? reasons : ['Expired','Damaged','Recalled','Spoiled','Other'];
      if (options.reason && !discardReasons.includes(options.reason)) discardReasons = [...discardReasons, options.reason];
      for(const action of ['receive','count','discard']) {
        const option=$id('action-selector').querySelector?.(`option[value="${action}"]`);
        if(option) option.disabled=!can(action==='receive'?'stock.receive':'stock.count');
      }
    }

    // ── Action selector ──────────────────────────────────────────────────
    function bindActionSelector() {
      const selector = $id('action-selector');
      selector.addEventListener('change', selectAction);
    }

    async function selectAction(e) {
      if (disposed || pending) return;
      revision++;
      wp?.destroy();
      wp = null;
      const action = e.target.value;
      if (!action) {
        currentAction = null;
        $id('action-form').style.display = 'none';
        $id('action-placeholder').style.display = 'block';
        return;
      }

      if (!ACTION_CONFIG[action] || !can(action==='receive'?'stock.receive':'stock.count')) {window.showToast?.('This operation is not enabled for your account.','warning');return;}
      currentAction = action;
      const config = ACTION_CONFIG[action];

      // Update UI
      $id('page-title').textContent = `${config.emoji} ${config.label}`;
      $id('page-title').style.color = config.color;
      $id('form-confirm').style.background = config.color;
      $id('form-confirm').style.color = '#fff';

      // Show form, hide placeholder
      $id('action-form').style.display = 'block';
      $id('action-placeholder').style.display = 'none';

      // Reset form state
      resetForm();

      // Initialize WorkerPage helper
      wp = window.WorkerPage.create(container, {
        prefix: 'scan',
        remoteLookup: true,
        searchInputId: 'search-input',
        dropdownId: 'search-dropdown',
        inlinePanelId: 'inline-panel',
        scannerIdleId: 'scanner-idle',
        scannerCloseId: 'scanner-close',
        scanBtnId: 'scan-btn',
        lastScannedCardId: 'last-scanned-card',
        lastScannedListId: 'last-scanned-list',
      });

      const helper = wp;
      await helper.init();
      if (disposed || helper !== wp) return;
      wp.bindSearch(onItemSelected);
      wp.bindScanButton(onItemSelected);

      bindFormEvents();
    }

    function resetForm() {
      revision++;
      selectedItem = null;
      selectedBatch = null;
      $id('step-search').style.display = 'block';
      $id('step-item-or-batch').style.display = 'none';
      $id('step-form').style.display = 'none';
      $id('step-success').style.display = 'none';
      $id('search-input').value = '';
      $id('batch-list').style.display='none';
      $id('batch-info').style.display='none';
    }

    // ── Item selection ───────────────────────────────────────────────────
    async function onItemSelected(item) {
      if(disposed || pending || !currentAction)return;
      const version=++revision;
      const helper=wp;
      selectedItem = item;
      selectedBatch = null;

      const config = ACTION_CONFIG[currentAction];

      // Show item badge
      $id('item-badge').innerHTML = `
        <div><strong>${wp.esc(item.name)}</strong></div>
        <div style="font-size:12px;color:#666">SKU: ${wp.esc(item.sku || '—')} | Department: ${wp.esc([[item.departmentCode || item.department_code, item.departmentName || item.department_name].filter(Boolean).join(' '), [item.subdepartmentCode || item.subdepartment_code, item.subdepartmentName || item.subdepartment_name].filter(Boolean).join(' ')].filter(Boolean).join(' / ') || item.category || '—')}</div>
      `;
      $id('step-search').style.display = 'none';
      $id('step-item-or-batch').style.display = 'block';
      $id('step-item-or-batch-header').textContent = config.batches ? 'Step 2 — Select Batch' : 'Item Confirmed';
      $id('change-item-btn').style.display = 'block';

      $id('change-item-btn').onclick = () => {
        resetForm();
        $id('search-input').focus();
      };

      if (config.batches) {
        // Load batches for this item
        const batches = await window.DB.getBatchesByItem(item.id);
        if(disposed || revision!==version || helper!==wp)return;
        if (!batches.length) {
          // No batches found — allow batch-less discard/count and proceed directly to form
          wp.toast('No batches on record — proceeding without batch selection.', 'info');
          proceedToForm();
          return;
        }

        $id('batch-list').style.display = 'block';
        $id('batch-list').innerHTML = batches.map(b => {
          const displayQty = qtyOf(b);
          const displayRef = b.batchRef || b.ref || `Batch #${b.id}`;
          const displayExpiry = fmtDate(b.expiryDate);
          return `
          <div class="worker-batch-row" data-batch-id="${wp.esc(b.id)}" style="cursor:pointer;padding:10px;border:1px solid #ddd;border-radius:6px;margin-bottom:6px">
            <div><strong>Batch:</strong> ${displayRef.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}</div>
            <div style="font-size:12px;color:#666">
              Qty: ${wp.esc(displayQty)} | Expiry: ${wp.esc(displayExpiry)}
            </div>
          </div>`;
        }).join('');

        $id('batch-list').querySelectorAll('.worker-batch-row').forEach(el => {
          el.addEventListener('click', () => {
            const batchId = el.dataset.batchId;
            if(disposed || revision!==version)return;
            selectedBatch = batches.find(b => String(b.id) === String(batchId));
            proceedToForm();
          });
        });
      } else {
        // No batch selection needed, go straight to form
        proceedToForm();
      }
    }

    function proceedToForm() {
      const config = ACTION_CONFIG[currentAction];
      $id('step-item-or-batch').style.display = 'none';
      $id('step-form').style.display = 'block';
      $id('step-form-header').textContent = 'Step ' + (config.batches ? '3' : '2') + ' — Enter Details';

      if (selectedBatch) {
        $id('batch-info').style.display = 'block';
        $id('batch-info').innerHTML = `
          <div><strong>Batch:</strong> ${wp.esc(selectedBatch.batchRef || '—')}</div>
          <div style="font-size:12px;color:#666">Qty: ${wp.esc(qtyOf(selectedBatch))} | Expiry: ${wp.esc(fmtDate(selectedBatch.expiryDate))}</div>
        `;
      }

      renderFormFields();
    }

    // ── Dynamic form fields ──────────────────────────────────────────────
    function renderFormFields() {
      const config = ACTION_CONFIG[currentAction];
      const container = $id('form-fields');
      container.innerHTML = '';

      config.fields.forEach(field => {
        let html = '';
        switch (field) {
          case 'qty':
            const label = currentAction === 'discard' ? 'Quantity to Discard' : 'Quantity';
            const min = currentAction === 'count' ? '0' : '1';
            html = `
              <div class="form-group">
                <label for="field-qty">${label} *</label>
                <input id="field-qty" type="number" min="${min}" step="1" placeholder="0" class="worker-num-input" inputmode="numeric" />
              </div>
            `;
            break;
          case 'expiry':
            html = `
              <div class="form-group">
                <label for="field-expiry">Expiry Date *</label>
                <input id="field-expiry" type="date" class="worker-num-input" />
              </div>
            `;
            break;
          case 'supplier':
            html = `
              <div class="form-group">
                <label for="field-supplier">Supplier</label>
                <select id="field-supplier" class="worker-select">
                  <option value="">— Select supplier —</option>
                  ${suppliers.map(s => `<option value="${wp.esc(s)}">${wp.esc(s)}</option>`).join('')}
                </select>
              </div>
            `;
            break;
          case 'received-date':
            html = `
              <div class="form-group">
                <label for="field-received-date">Received Date</label>
                <input id="field-received-date" type="date" class="worker-num-input" />
              </div>
            `;
            break;
          case 'reason':
            html = `
              <div class="form-group">
                <label for="field-reason">Reason *</label>
                <select id="field-reason" class="worker-select">
                  <option value="">— Select reason —</option>
                  ${discardReasons.map(r => `<option value="${wp.esc(r)}">${wp.esc(r)}</option>`).join('')}
                </select>
              </div>
            `;
            break;
          case 'notes':
            const notesLabel = currentAction === 'count' ? 'Notes (optional)' : 'Notes (optional)';
            html = `
              <div class="form-group">
                <label for="field-notes">${notesLabel}</label>
                <textarea id="field-notes" rows="2" placeholder="Optional notes…" class="worker-textarea"></textarea>
              </div>
            `;
            break;
          case 'note':
            html = `
              <div class="form-group">
                <label for="field-note">Batch Note</label>
                <textarea id="field-note" rows="2" placeholder="Optional note (e.g. PO number, delivery ref)…" class="worker-textarea"></textarea>
              </div>
            `;
            break;
        }
        if (html) container.insertAdjacentHTML('beforeend', html);
      });
      if(currentAction==='count' && selectedBatch)$id('field-qty').value=String(qtyOf(selectedBatch));
      if(currentAction==='discard' && selectedBatch)$id('field-qty').max=String(qtyOf(selectedBatch));
      if(currentAction==='discard' && options.reason)$id('field-reason').value=options.reason;
      if(currentAction==='receive')$id('field-received-date').value=localDate();
    }

    // ── Form events ──────────────────────────────────────────────────────
    function bindFormEvents() {
      $id('form-cancel').onclick = resetForm;
      $id('form-confirm').onclick = confirmAction;
    }

    async function confirmAction() {
      if(disposed || pending || !selectedItem || !currentAction)return;
      const action=currentAction,item=selectedItem,batch=selectedBatch,version=revision;
      const config=ACTION_CONFIG[action];
      const raw=$id('field-qty')?.value?.trim() || '';
      const qty=Number(raw);
      if(!raw || !Number.isSafeInteger(qty) || qty<(action==='count'?0:1)) {
        window.showToast?.(action==='count'?'Enter a whole quantity of zero or more.':'Enter a whole quantity of at least 1.','error');return;
      }
      const reason=$id('field-reason')?.value || '';
      if(action==='discard' && !reason){window.showToast?.('Please select a discard reason.','error');return;}
      if(action==='discard' && batch && qty>qtyOf(batch)){window.showToast?.(`Only ${qtyOf(batch)} available in that batch.`,'error');return;}
      const expiry=$id('field-expiry')?.value || '';
      if(action==='receive'&&!expiry){window.showToast?.('Expiry date is required.','error');return;}
      const notes=$id('field-notes')?.value || '';
      const receivedDate=$id('field-received-date')?.value || localDate();
      const supplier=$id('field-supplier')?.value || '';
      const batchNote=$id('field-note')?.value || '';
      const button=$id('form-confirm');
      pending=true;button.disabled=true;
      try {
        if(action==='receive') {
          await window.DB.receiveStock({itemId:item.id,quantity:qty,expiryDate:expiry,receivedDate,supplier,batchNote,status:'open'});
        } else if(action==='count') {
          if(batch)await window.DB.countStock(batch.id,qty,qtyOf(batch),{notes});
          else await window.DB.countNewBatch(item.id,qty,{notes},{expectedNoActiveBatches:true,
            ...(Number.isFinite(Number(item.on_hand))?{expectedUnallocatedQuantity:Number(item.on_hand)}:{})});
        } else if(batch) {
          await window.DB.discardStock(batch.id,qty,reason,undefined,{expectedQuantity:qtyOf(batch),notes});
        } else {
          await window.DB.discardNewBatch(item.id,qty,reason,undefined,{notes});
        }
        if(disposed || revision!==version)return;
        $id('step-form').style.display='none';
        $id('step-success').style.display='block';
        $id('success-msg').textContent=`${item.name} — ${config.label} saved successfully!`;
        $id('btn-another').onclick=resetForm;
        if(_deepShelf){
          let backBtn=$id('btn-back-shelf');
          if(!backBtn){backBtn=document.createElement('a');backBtn.id='btn-back-shelf';backBtn.className='btn btn-secondary';backBtn.style.marginTop='8px';$id('step-success').querySelector('.worker-actions').appendChild(backBtn);}
          backBtn.href=`#map?shelf=${encodeURIComponent(_deepShelf)}`;backBtn.textContent='← Back to shelf';
        }
      } catch(err) {
        if(disposed || revision!==version)return;
        if(err.status===409)window.showToast?.(err.message,'warning');
        else window.IGSDiagnostics.capture('scan:save',err,{message:!err.status||err.status>=500?'Could not confirm the stock operation. Retry the same values or check Activity before starting again.':err.message});
      } finally {
        pending=false;
        if(!disposed)button.disabled=false;
      }
    }

  },
};
