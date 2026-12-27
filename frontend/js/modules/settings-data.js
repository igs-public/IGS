/**
 * settings-data.js — Data / export / import / maintenance section for Settings page
 * IGS Inventory App
 */

window.IGSSettingsData = (function () {
  let dataOperation=false;
  function createApi({ container, showToast, confirmDialog, isActive=()=>true, onCleanup=()=>{} }) {
    let importing = false;
    let logSerial=0,closePicker=null;
    onCleanup(()=>{logSerial++;closePicker?.();});
    let exportingRecovery = false;
    let importOverlayActive = false;
    function ask(title, message) {
      if (window.confirmModalAsync) return window.confirmModalAsync(title, message);
      const text = `${title}\n\n${message}`;
      return confirmDialog ? confirmDialog(text) : Promise.resolve(confirm(text));
    }

    function importErrorMessage(err) {
      const detail = String(err?.message || '');
      if (err?.path === '/api/backup/restore' && /checksum mismatch/i.test(detail)) {
        return 'Recovery backup is invalid or corrupted. No data was changed.';
      }
      return detail.startsWith('Restore incomplete:') || detail.startsWith('Backup cannot be imported safely:')
        ? detail
        : 'Import failed.';
    }
    const SYSTEM_LOG_STORES = [
      { id: 'serverLogs', label: 'Server & Phone' },
      { id: 'errorLog', label: 'Errors' },
      { id: 'syncEventLog', label: 'Sync Events' },
      { id: 'perfLog', label: 'Performance' },
    ];

    const esc = escapeHtmlQuoted;

    function bindServerBackups() {
      const card = container.querySelector('#server-backups');
      if (!card || !window.IGSAuth?.hasPermission?.('*')) return;
      card.hidden = false;
      const result = card.querySelector('#maintenance-result');
      const list = card.querySelector('#backup-list');
      async function run(button, url, message) {
        button.disabled = true;
        result.textContent = 'Checking…';
        try {
          const response = await fetch(url, { method: 'POST' });
          const body = await response.json();
          result.textContent = response.ok ? message : body.error || 'Check failed.';
        } catch { result.textContent = 'Could not complete the check.'; }
        finally { button.disabled = false; }
      }
      async function refresh() {
        try {
          const response = await fetch('/api/backup/scheduled', { cache: 'no-store' });
          if (!response.ok) throw new Error();
          const { data } = await response.json();
          if (!isActive()) return;
          list.textContent = data.length ? '' : 'No scheduled archives yet.';
          for (const name of data) {
            const row = document.createElement('p');
            const link = document.createElement('a');
            const url = '/api/backup/scheduled/' + encodeURIComponent(name);
            link.href = window.IGSApi.apiUrl(url);
            link.textContent = name;
            link.download = name;
            const verify = document.createElement('button');
            verify.className = 'btn btn-secondary';
            verify.textContent = 'Verify';
            verify.onclick = () => run(verify, url + '/verify', 'Trial restore passed for ' + name);
            row.append(link, ' ', verify);
            list.append(row);
          }
        } catch { list.textContent = 'Could not load backups.'; }
      }
      card.querySelector('#check-db').onclick = event => run(event.currentTarget, '/api/backup/check', 'SQLite integrity and foreign keys passed. Optimization complete.');
      card.querySelector('#refresh-backups').onclick = refresh;
      refresh();
    }

    function bindExportImport() {
      bindServerBackups();
      const btnExport  = container.querySelector('#btn-export-data');
      const btnImport  = container.querySelector('#btn-import-data');
      const fileInput  = container.querySelector('#import-file-input');
      const btnSysLogs = container.querySelector('#btn-export-system-logs');
      const btnRefreshSysLogs = container.querySelector('#btn-refresh-system-logs');
      const sysLogSelect = container.querySelector('#system-log-store');
      if (btnExport)  btnExport.addEventListener('click', () => showExportFormatPicker());
      if (btnImport)  btnImport.addEventListener('click', () => fileInput && fileInput.click());
      if (fileInput)  fileInput.addEventListener('change', () => handleImportFile(fileInput));
      if (btnSysLogs) btnSysLogs.addEventListener('click', exportSystemLogs);
      if (btnRefreshSysLogs) btnRefreshSysLogs.addEventListener('click', e=>window.IGSDiagnostics.action('settings:logs-refresh',e.currentTarget,renderSystemLogs));
      if (sysLogSelect) sysLogSelect.addEventListener('change', ()=>renderSystemLogs().catch(err=>{const el=container.querySelector('#system-logs-status');if(isActive()&&el)el.textContent='Could not load logs: '+err.message;}));
    }

    function setImportProgress(message, percent) {
      const statusEl = container.querySelector('#import-status');
      const wrap = container.querySelector('#import-progress-wrap');
      const label = container.querySelector('#import-progress-label');
      const pct = container.querySelector('#import-progress-pct');
      const bar = container.querySelector('#import-progress-bar');
      const overlay = container.querySelector('#import-busy-overlay');
      const overlayMessage = container.querySelector('#import-busy-message');
      const safePercent = Math.max(0, Math.min(100, Number(percent) || 0));
      if (statusEl) statusEl.textContent = message;
      if (wrap) wrap.style.display = 'block';
      if (label) label.textContent = message;
      if (pct) pct.textContent = `${safePercent}%`;
      if (bar) bar.style.width = `${safePercent}%`;
      if (overlayMessage) overlayMessage.textContent = message;
      if (overlay && importOverlayActive) {
        overlay.hidden = false;
        overlay.style.display = 'flex';
      }
    }

    function setImportControlsBusy(active) {
      const btnExport = container.querySelector('#btn-export-data');
      const btnImport = container.querySelector('#btn-import-data');
      for (const button of [btnExport, btnImport]) {
        if (!button) continue;
        button.disabled = !!active;
        button.setAttribute('aria-busy', active ? 'true' : 'false');
      }
    }

    function setImportBusy(active, message = 'Preparing import...') {
      const overlay = container.querySelector('#import-busy-overlay');
      const wrap = container.querySelector('#import-progress-wrap');
      importOverlayActive = !!active;
      setImportControlsBusy(active);
      if (active) {
        setImportProgress(message, 2);
      } else {
        if (overlay) {
          overlay.hidden = true;
          overlay.style.display = 'none';
        }
        if (wrap) wrap.style.display = 'none';
      }
    }

    const apiJson = window.IGSRequest.apiJson;

    async function requiredCall(label, owner, method, ...args) {
      let verb = 'read';
      if (args.length && typeof args[args.length - 1] === 'object' && args[args.length - 1]?.__verb) {
        verb = args.pop().__verb;
      }
      const fn = owner?.[method];
      if (typeof fn !== 'function') throw new Error(`Backup incomplete: ${label} is not available.`);
      try {
        return await fn.apply(owner, args);
      } catch (err) {
        throw new Error(`Backup incomplete: ${label} could not be ${verb}. ${err.message || err}`);
      }
    }

    async function getAllInvoiceLines(headers = []) {
      const chunks = await Promise.all((headers || []).map(async (header) => {
        if (!header?.id) return [];
        try {
          const payload = await apiJson(`/api/invoices/${encodeURIComponent(header.id)}/lines`);
          return payload.lines || [];
        } catch (err) {
          throw new Error(`Backup incomplete: invoice ${header.id} could not be read. ${err.message}`);
        }
      }));
      return chunks.flat();
    }

    async function getFullPosSnapshots() {
      const payload = await apiJson('/api/pos/snapshots');
      const metadata = payload.snapshots || [];
      return Promise.all(metadata.map(async (snapshot) => {
        try {
          const full = await apiJson(`/api/pos/snapshots/${encodeURIComponent(snapshot.id)}`);
          return full.snapshot || snapshot;
        } catch (err) {
          throw new Error(`Backup incomplete: POS snapshot ${snapshot.id} could not be read. ${err.message}`);
        }
      }));
    }

    function formatLogValue(value) {
      if (value == null || value === '') return '—';
      if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
      if (typeof value === 'object') {
        try { return JSON.stringify(value); }
        catch { return String(value); }
      }
      return String(value);
    }

    function formatDateTime(value) {
      if (!value) return '—';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString();
    }

    function describeSystemLog(row, storeName) {
      if (storeName === 'errorLog') return row.msg || row.source || 'Error';
      if (storeName === 'serverLogs') return `${row.level || 'info'} · ${row.message || 'Server log'}`;
      if (storeName === 'syncEventLog') return `${row.direction || 'sync'} · ${row.status || 'unknown'} · ${row.recordCount || 0} records`;
      if (storeName === 'perfLog') return `${row.operation || 'operation'} · ${row.durationMs || 0}ms`;
      return JSON.stringify(row);
    }

    function errorPageLabel(value) {
      const page = String(value || '').replace(/^#/, '').replace(/^\//, '');
      return page ? page.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()) : '—';
    }

    async function renderSystemLogs() {
      const serial=++logSerial,storeName=container.querySelector('#system-log-store')?.value||'errorLog';
      const summaryEl = container.querySelector('#system-log-summary');
      const listEl = container.querySelector('#system-log-list');
      const statusEl = container.querySelector('#system-logs-status');
      const selectEl = container.querySelector('#system-log-store');
      if (!summaryEl || !listEl) return;

      if (!window.getSystemSummary || !window.getSystemLogEntries) {
        listEl.innerHTML = '<div style="padding:14px;color:var(--color-text-muted)">System log database is not available yet.</div>';
        return;
      }

      const [summary,rows]=await Promise.all([window.getSystemSummary(),window.getSystemLogEntries(storeName,75)]);
      if(!isActive()||serial!==logSerial)return;
      summaryEl.innerHTML = SYSTEM_LOG_STORES.map((store) => {
        const count = summary[store.id] || 0;
        const archived = summary[store.id + '_archive'] || 0;
        return `
          <div style="border:1px solid var(--color-border);border-radius:8px;padding:10px;background:var(--color-surface-2)">
            <div style="font-size:11px;color:var(--color-text-muted);font-weight:700">${esc(store.label)}</div>
            <div style="font-size:20px;font-weight:800">${count}</div>
            <div style="font-size:11px;color:var(--color-text-muted)">${archived} archived</div>
          </div>
        `;
      }).join('');


      if (statusEl) {
        const label = SYSTEM_LOG_STORES.find(s => s.id === storeName)?.label || storeName;
        statusEl.textContent = rows.length ? `Showing latest ${rows.length} ${label.toLowerCase()} entries.` : `No ${label.toLowerCase()} entries yet.`;
      }
      if (!rows.length) {
        listEl.innerHTML = '<div style="padding:18px;text-align:center;color:var(--color-text-muted)">No log entries yet.</div>';
        return;
      }
      const errorColumns = storeName === 'errorLog';
      listEl.innerHTML = `
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="text-align:left;background:var(--color-surface-2)">
              ${errorColumns ? '<th style="padding:8px 10px;border-bottom:1px solid var(--color-border);white-space:nowrap">Reference</th>' : ''}
              <th style="padding:8px 10px;border-bottom:1px solid var(--color-border);white-space:nowrap">Time</th>
              ${errorColumns ? '<th style="padding:8px 10px;border-bottom:1px solid var(--color-border)">User</th><th style="padding:8px 10px;border-bottom:1px solid var(--color-border)">Menu</th><th style="padding:8px 10px;border-bottom:1px solid var(--color-border)">Action</th>' : ''}
              <th style="padding:8px 10px;border-bottom:1px solid var(--color-border)">Entry</th>
              <th style="padding:8px 10px;border-bottom:1px solid var(--color-border)">Source</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(row => `
              <tr>
                ${errorColumns ? `<td style="padding:8px 10px;border-bottom:1px solid var(--color-border);font-family:monospace;font-weight:700;white-space:nowrap">${esc(row.errorCode || '—')}</td>` : ''}
                <td style="padding:8px 10px;border-bottom:1px solid var(--color-border);white-space:nowrap;color:var(--color-text-muted)">${esc(formatDateTime(row.loggedAt || row.archivedAt))}</td>
                ${errorColumns ? `<td style="padding:8px 10px;border-bottom:1px solid var(--color-border);max-width:130px;word-break:break-word">${esc(row.user || '—')}</td><td style="padding:8px 10px;border-bottom:1px solid var(--color-border);max-width:120px;word-break:break-word">${esc(errorPageLabel(row.page))}</td><td style="padding:8px 10px;border-bottom:1px solid var(--color-border);max-width:180px;word-break:break-word">${esc(row.action || '—')}</td>` : ''}
                <td style="padding:8px 10px;border-bottom:1px solid var(--color-border);max-width:520px;word-break:break-word">${esc(describeSystemLog(row, storeName))}</td>
                <td style="padding:8px 10px;border-bottom:1px solid var(--color-border);color:var(--color-text-muted);max-width:220px;word-break:break-word">${esc(formatLogValue(row.source || row.operation || row.peerId || row.type))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }

    async function exportSystemLogs(){
      const statusEl=container.querySelector('#system-logs-status');
      try{
        const stores=['errorLog','syncEventLog','perfLog','serverLogs'];
        const rows=await Promise.all(stores.map(s=>requiredCall('system logs',window,'getSystemLogEntries',s,500)));
        const summary=await window.getSystemSummary();if(!isActive())return;
        const payload={exportedAt:new Date().toISOString(),summary,limitPerType:500,logs:Object.fromEntries(stores.map((s,i)=>[s,rows[i]])),truncated:stores.some((s,i)=>Number(summary[s])>rows[i].length)};
        const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`igs-system-logs-${new Date().toISOString().slice(0,10)}.json`;a.click();URL.revokeObjectURL(url);
        const total=rows.reduce((n,r)=>n+r.length,0);if(statusEl)statusEl.textContent=`Exported ${total} entries across four log views${payload.truncated?' (latest 500 per type; older entries remain in SQLite)':''}.`;showToast('System logs exported.','success');
      }catch(err){if(statusEl)statusEl.textContent='Log export failed: '+err.message;showToast('Log export failed.','error');window.IGSDiagnostics.capture('settings:logs-export',err,{toast:false});}
    }

    function showExportFormatPicker() {
      if(closePicker||dataOperation||!isActive())return;
      return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:oklch(0 0 0/0.5);display:flex;align-items:center;justify-content:center;z-index:9999';
        overlay.innerHTML = `
          <div style="background:var(--color-surface);border-radius:var(--radius-lg);padding:28px 32px;max-width:380px;width:90%;box-shadow:var(--shadow-lg)">
            <h3 style="margin:0 0 8px;font-size:var(--text-lg)">Export Format</h3>
            <p style="margin:0 0 20px;font-size:var(--text-sm);color:var(--color-text-muted)">
              Choose how to save your backup.
            </p>
            <div style="display:flex;flex-direction:column;gap:10px">
              <button id="export-fmt-json" class="btn btn-primary" style="text-align:left;padding:12px 16px">
                <strong>JSON</strong> &nbsp;·&nbsp; <span style="font-size:var(--text-xs);opacity:.75">Readable, larger file</span>
              </button>
              <button id="export-fmt-archive" class="btn btn-secondary" style="text-align:left;padding:12px 16px">
                <strong>Encrypted Recovery Backup</strong> &nbsp;·&nbsp; <span style="font-size:var(--text-xs);opacity:.75">Password-protected .igsbackup file</span>
              </button>
            </div>
            <button id="export-fmt-cancel" style="margin-top:16px;font-size:var(--text-sm);color:var(--color-text-muted);background:none;border:none;cursor:pointer">Cancel</button>
          </div>`;
        document.body.appendChild(overlay);
        const has=permission=>window.IGSAuth?.hasPermission?.(permission)!==false;
        if(!['inventory.read','reports.view','print.manage'].every(has)){const json=overlay.querySelector('#export-fmt-json');json.disabled=true;json.title='Inventory, Reports and Print read permissions required';}
        if(window.IGSAuth?.hasPermission?.('*')===false){const archive=overlay.querySelector('#export-fmt-archive');archive.disabled=true;archive.title='Full administrator required';}
        closePicker=()=>{if(overlay.parentNode)overlay.remove();closePicker=null;resolve(null);};
        overlay.querySelector('#export-fmt-json').addEventListener('click', () => { document.body.removeChild(overlay);closePicker=null; resolve('json'); });
        overlay.querySelector('#export-fmt-archive').addEventListener('click', () => { document.body.removeChild(overlay);closePicker=null; resolve('archive'); });
        overlay.querySelector('#export-fmt-cancel').addEventListener('click', () => { document.body.removeChild(overlay);closePicker=null; resolve(null); });
        overlay.addEventListener('click', e => { if (e.target === overlay) { document.body.removeChild(overlay);closePicker=null; resolve(null); } });
      }).then(fmt => {
        if (!fmt||!isActive()) return;
        return fmt === 'archive' ? exportRecoveryArchive() : exportData();
      });
    }

    function askBackupPassword(confirm = false) {
      return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.style.cssText='position:fixed;inset:0;background:oklch(0 0 0/0.5);display:flex;align-items:center;justify-content:center;z-index:10000';
        overlay.innerHTML=`<div style="background:var(--color-surface);border-radius:var(--radius-lg);padding:24px 28px;max-width:380px;width:90%;box-shadow:var(--shadow-lg)">
          <h3 style="margin:0 0 8px;font-size:var(--text-lg)">${confirm?'Confirm backup password':'Enter backup password'}</h3>
          <p style="margin:0 0 14px;font-size:var(--text-sm);color:var(--color-text-muted)">Use at least 8 characters. This password cannot be recovered.</p>
          <input id="backup-password" type="password" autocomplete="new-password" class="settings-input" style="width:100%;box-sizing:border-box" />
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px"><button id="backup-password-cancel" class="btn btn-secondary">Cancel</button><button id="backup-password-ok" class="btn btn-primary">Continue</button></div>
        </div>`;
        document.body.appendChild(overlay);
        const input=overlay.querySelector('#backup-password');
        const finish=value=>{overlay.remove();resolve(value);};
        overlay.querySelector('#backup-password-ok').addEventListener('click',()=>finish(input.value));
        overlay.querySelector('#backup-password-cancel').addEventListener('click',()=>finish(null));
        overlay.addEventListener('click',event=>{if(event.target===overlay)finish(null);});
        input.addEventListener('keydown',event=>{if(event.key==='Enter')finish(input.value);if(event.key==='Escape')finish(null);});
        input.focus();
      });
    }

    async function exportRecovery() {
      if (exportingRecovery || importing || dataOperation || !isActive()) return;
      dataOperation=true;
      exportingRecovery = true;
      const statusEl = container.querySelector('#import-status');
      try {
        const approved = await ask('Private Recovery Backup', 'This file includes users, password hashes, permissions, inventory, history, and images. Keep it private.');
        if (!approved||!isActive()) return;
        if (statusEl) statusEl.textContent = 'Preparing recovery backup...';
        const payload = await apiJson('/api/backup');
        if(!isActive())return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `igs-recovery-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        if (statusEl) statusEl.textContent = 'Recovery export complete.';
        showToast('Recovery backup exported.', 'success');
      } catch (err) {
        window.IGSDiagnostics.capture('settings-data:recovery-export', err, { toast: false });
        if (statusEl) statusEl.textContent = 'Recovery export failed. Backup was not created.';
        showToast('Recovery export failed.', 'error');
      } finally {
        exportingRecovery = false;dataOperation=false;
      }
    }

    async function exportRecoveryArchive() {
      if (exportingRecovery || importing || dataOperation || !isActive()) return;
      dataOperation=true; exportingRecovery=true;
      const statusEl=container.querySelector('#import-status');
      try {
        const approved=await ask('Private Compressed Recovery', 'This file includes users, password hashes, permissions, inventory, history, settings, and images. Keep it private.');
        if(!approved||!isActive())return;
        if(statusEl)statusEl.textContent='Preparing compressed recovery backup...';
        const password=await askBackupPassword();
        if(password===null)return;
        const confirmation=await askBackupPassword(true);
        if(password!==confirmation||password.length<8){showToast('Backup passwords must match and be at least 8 characters.','error');return;}
        const response=await fetch('/api/backup/archive',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})});
        if(!response.ok)throw new Error('Recovery archive request failed');
        const blob=await response.blob(); const url=URL.createObjectURL(blob); const a=document.createElement('a');
        a.href=url;a.download=`igs-recovery-${new Date().toISOString().slice(0,10)}.igsbackup`;a.click();URL.revokeObjectURL(url);
        if(statusEl)statusEl.textContent='Compressed recovery export complete.';showToast('Compressed recovery backup exported.','success');
      } catch(err) { window.IGSDiagnostics.capture('settings-data:recovery-archive-export',err,{toast:false}); if(statusEl)statusEl.textContent='Compressed recovery export failed.'; showToast('Recovery export failed.','error'); }
      finally { exportingRecovery=false;dataOperation=false; }
    }

    async function exportData() {
      if(dataOperation||!isActive())return;dataOperation=true;
      const statusEl = container.querySelector('#import-status');
      try {
        if (statusEl) statusEl.textContent = 'Preparing export…';
        // Serialize each dataset before fetching the next one, so the renderer
        // does not retain every decoded dataset and one giant JSON string at once.
        const parts = ['{'];
        let first = true;
        function append(key, value) {
          if (value === undefined) return;
          parts.push(`${first ? '' : ','}${JSON.stringify(key)}:${JSON.stringify(value)}`);
          first = false;
        }
        append('version', 3);
        append('compression', 'none');
        for (const [key, label, owner, method, args] of [
          ['inventory', 'items', window.DB, 'getAllItems', [{ full: true }]],
          ['batches', 'batches', window.DB, 'getAllBatches'],
          ['suppliers', 'suppliers', window.DB, 'getAllSuppliers'],
          ['locations', 'locations', window.DB, 'getAllLocations'],
          ['itemLocations', 'item locations', window.DB, 'getAllItemLocations'],
          ['printQueue', 'print queue', window.DB, 'getPrintQueue'],
        ]) append(key, await requiredCall(label, owner, method, ...(args || [])));
        const invoiceHeaders = await requiredCall('invoice headers', window.DB, 'getAllInvoiceHeaders');
        append('invoices', invoiceHeaders);
        append('invoiceHeaders', invoiceHeaders);
        append('invoiceLines', await getAllInvoiceLines(invoiceHeaders));
        for (const [key, label, owner, method] of [
          ['orderHistory', 'order history', window.DB, 'getAllOrders'],
          ['reconciliations', 'reconciliations', window.DB, 'getAllReconciliations'],
          ['discards', 'discard history', window.LogsDB, 'getAllDiscards'],
          ['consumption', 'consumption history', window.LogsDB, 'getAllConsumption'],
          ['stockLog', 'stock log', window.LogsDB, 'getAllStockLog'],
          ['syncLog', 'sync log', window.LogsDB, 'getAllSyncLog'],
        ]) append(key, await requiredCall(label, owner, method));
        append('posSnapshots', await getFullPosSnapshots());
        append('salesLog', await requiredCall('sales log', window.PosDB, 'getAllSalesLog'));
        const settingEntries = await apiJson('/api/settings');
        if (!settingEntries || typeof settingEntries !== 'object' || Array.isArray(settingEntries)) {
          throw new Error('Backup incomplete: settings could not be read.');
        }
        append('settings', settingEntries);
        append('exportedAt', new Date().toISOString());
        parts.push('}');
        if(!isActive())return;
        const blob = new Blob(parts, { type: 'application/json' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href     = url;
        a.download = `igs-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        if (statusEl) statusEl.textContent = 'Export complete.';
        showToast('Data exported.', 'success');
      } catch (err) {
        window.IGSDiagnostics.capture('settings-data:export', err, { toast: false });
        if (statusEl) statusEl.textContent = 'Export failed. Backup was not created.';
        showToast('Export failed.', 'error');
      }finally{dataOperation=false;}
    }

    async function handleImportFile(input) {
      const file = input?.files?.[0];
      if (!file || importing || exportingRecovery || dataOperation || !isActive()) return;
      dataOperation=true;
      importing = true;
      const statusEl = container.querySelector('#import-status');
      setImportControlsBusy(true);
      try {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (String(file.name || '').toLowerCase().endsWith('.igsbackup')) {
          if(window.IGSAuth?.hasPermission?.('*')===false)throw new Error('Full recovery requires a full administrator.');
          setImportProgress('Waiting for confirmation...', 15);
          const approved=await ask('Replace All App Data?', 'Compressed recovery replaces inventory, history, settings, users, and permissions. Existing sessions will be signed out.');
          if(!approved||!isActive()){if(statusEl)statusEl.textContent='Import cancelled.';return;}
          setImportBusy(true,'Restoring compressed recovery...');setImportProgress('Restoring compressed recovery...',35);
          const password=await askBackupPassword();
          if(password===null)return;
          const response=await fetch('/api/backup/restore-archive',{method:'POST',credentials:'include',headers:{'Content-Type':'application/vnd.igs.recovery+gzip','X-IGS-Backup-Password':password},body:await file.arrayBuffer()});
          const body=await response.json().catch(()=>({})); if(!response.ok)throw new Error(body.error||'Recovery restore failed');
          setImportProgress('Recovery complete. Redirecting to sign in...',100);if(statusEl)statusEl.textContent=`Recovered ${body.data.records} records and ${body.data.images} images. Sign in again.`;showToast('Recovery complete. Sign in again.','success');window.location.assign('/login.html');return;
        }
        const text = await file.text();
        if(!isActive())return;
        setImportProgress('Parsing backup JSON...', 10);
        const data = JSON.parse(text);
        if (data?.format === 'igs-recovery') {
          if(window.IGSAuth?.hasPermission?.('*')===false)throw new Error('Full recovery requires a full administrator.');
          setImportProgress('Waiting for confirmation...', 15);
          const approved = await ask('Replace All App Data?', 'Full recovery replaces inventory, history, settings, users, and permissions. Existing sessions will be signed out. Export a recovery backup of current data first.');
          if (!approved||!isActive()) {
            if (statusEl) statusEl.textContent = 'Import cancelled.';
            return;
          }
          setImportBusy(true, 'Restoring recovery backup...');
          setImportProgress('Restoring recovery backup...', 35);
          const restored = await apiJson('/api/backup/restore', { method: 'POST', body: JSON.stringify(data) });
          setImportProgress('Recovery complete. Redirecting to sign in...', 100);
          if (statusEl) statusEl.textContent = `Recovered ${restored.records} records and ${restored.images} images. Sign in again.`;
          showToast('Recovery complete. Sign in again.', 'success');
          window.location.assign('/login.html');
          return;
        }
        setImportProgress('Checking backup format...', 20);
        validateBackup(data);
        setImportProgress('Waiting for confirmation...', 25);
        const ok = await ask('Import Backup?', 'This will merge the backup into this app and sync restored records to SQLite. Existing records with the same IDs will be overwritten by the backup.');
        if (!ok||!isActive()) {
          if (statusEl) statusEl.textContent = 'Import cancelled.';
          return;
        }
        setImportBusy(true, 'Checking backup links...');
        setImportProgress('Checking backup links...', 35);
        const result = await restoreBackup(data, statusEl);
        setImportProgress('Refreshing app data...', 90);
        showToast(`Imported ${result.total.toLocaleString()} record(s).`, 'success');
        setImportProgress(`Imported ${result.total.toLocaleString()} record(s) into SQLite.`, 100);
        if (statusEl) statusEl.textContent = `Imported ${result.total.toLocaleString()} record(s) into SQLite.`;
        window.ItemCache?.invalidate?.();
      } catch (err) {
        window.IGSDiagnostics.capture("settings-data:action", err, { toast: false });
        const message = importErrorMessage(err);
        if (statusEl) statusEl.textContent = message;
        showToast(message, 'error');
      } finally {
        importing = false;dataOperation=false;
        setImportBusy(false);
        if (input) input.value = '';
      }
    }

    function validateBackup(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid import file');
      if (data.version != null && ![1, 2, 3].includes(data.version)) throw new Error('Unsupported backup version');
      const stores = ['inventory', 'batches', 'suppliers', 'locations', 'itemLocations',
        'printQueue', 'invoices', 'invoiceHeaders', 'invoiceLines', 'orderHistory',
        'reconciliations', 'discards', 'consumption', 'stockLog', 'syncLog', 'posSnapshots', 'salesLog'];
      if (!stores.some(key => Object.prototype.hasOwnProperty.call(data, key)) && !data.settings) {
        throw new Error('No backup stores found');
      }
      for (const key of stores) {
        if (data[key] === undefined) continue;
        if (!Array.isArray(data[key]) || data[key].some(row => !row || typeof row !== 'object' || Array.isArray(row) || !row.id)) {
          throw new Error(`Invalid backup store: ${key}`);
        }
      }
      if (data.settings != null && (typeof data.settings !== 'object' || Array.isArray(data.settings))) {
        throw new Error('Invalid backup settings');
      }
    }

    async function restoreBackup(data, statusEl) {
      const counts = {};

      setImportProgress('Checking backup links...', 35);
      validateBackupReferences(data);

      setImportProgress('Importing records into SQLite...', 55);
      const syncCounts = await pushBackupToServer(data);
      Object.assign(counts, syncCounts);

      if (data.settings && typeof data.settings === 'object') {
        setImportProgress('Restoring settings...', 80);
        let settingCount = 0;
        const settingErrors = [];
        for (const [key, value] of Object.entries(data.settings)) {
          if (value === undefined) continue;
          try {
            await requiredCall(`setting ${key}`, window.DB, 'saveSetting', key, value, { __verb: 'restored' });
            settingCount++;
          } catch (err) {
            settingErrors.push({ key, error: err.message || String(err) });
          }
        }
        counts.settings = settingCount;
        if (settingErrors.length) {
          const err = new Error(`Restore incomplete: ${settingCount} settings restored, ${settingErrors.length} failed.`);
          err.errors = settingErrors;
          throw err;
        }
      }

      delete counts.__serverApplied;
      return {
        counts,
        total: Object.values(counts).reduce((sum, n) => sum + (Number(n) || 0), 0),
      };
    }

    const BACKUP_TABLES = {
      items: ['inventory'],
      inventory_lots: ['batches'],
      suppliers: ['suppliers'],
      locations: ['locations'],
      item_locations: ['itemLocations'],
      print_queue: ['printQueue'],
      inventory_documents: ['invoiceHeaders', 'invoices'],
      inventory_document_lines: ['invoiceLines'],
      order_history: ['orderHistory'],
      inventory_events: ['stockLog', 'discards', 'consumption'],
      pos_imports: ['posSnapshots'],
      pos_sales: ['salesLog'],
      reconciliations: ['reconciliations'],
    };

    const BACKUP_PARENT_REFS = [
      { table: 'inventory_lots', field: 'item_id', parent: 'items' },
      { table: 'inventory_events', field: 'item_id', parent: 'items' },
      { table: 'item_locations', field: 'item_id', parent: 'items' },
      { table: 'item_locations', field: 'location_id', parent: 'locations' },
      { table: 'inventory_documents', field: 'supplier_id', parent: 'suppliers', optional: true },
      { table: 'inventory_document_lines', field: 'invoice_id', parent: 'inventory_documents' },
      { table: 'order_history', field: 'supplier_id', parent: 'suppliers', optional: true },
      { table: 'print_queue', field: 'item_id', parent: 'items' },
      { table: 'pos_sales', field: 'snapshot_id', parent: 'pos_imports', optional: true },
    ];

    function backupRows(data, table) {
      for (const key of BACKUP_TABLES[table] || []) {
        if (Array.isArray(data[key])) return data[key];
      }
      return [];
    }

    function backupIds(data, table) {
      return new Set(backupRows(data, table).map(row => row?.id).filter(Boolean));
    }

    function validateBackupReferences(data) {
      const idCache = {};
      const missing = [];
      for (const ref of BACKUP_PARENT_REFS) {
        const rows = backupRows(data, ref.table);
        if (!rows.length) continue;
        idCache[ref.parent] ||= backupIds(data, ref.parent);
        for (const row of rows) {
          const parentId = row?.[ref.field];
          if (parentId == null || parentId === '') continue;
          if (ref.optional && !idCache[ref.parent].size) continue;
          if (!idCache[ref.parent].has(parentId)) {
            missing.push({ table: ref.table, id: row.id || '(missing id)', parent: ref.parent, parentId });
            if (missing.length >= 5) break;
          }
        }
      }
      if (missing.length) {
        const first = missing[0];
        const more = missing.length > 1 ? ` and ${missing.length - 1} more broken links` : '';
        throw new Error(`Backup cannot be imported safely: ${first.table} record ${first.id} references missing ${first.parent} ${first.parentId}${more}. No records were imported.`);
      }
    }

    async function pushBackupToServer(data) {
      const tableOps = [
        ['items', data.inventory],
        ['inventory_lots', data.batches],
        ['suppliers', data.suppliers],
        ['locations', data.locations],
        ['item_locations', data.itemLocations],
        ['print_queue', data.printQueue],
        ['inventory_documents', data.invoiceHeaders || data.invoices],
        ['inventory_document_lines', data.invoiceLines],
        ['order_history', data.orderHistory],
        ['reconciliations', data.reconciliations],
        ['inventory_events', [
          ...(Array.isArray(data.stockLog) ? data.stockLog : []),
          ...(Array.isArray(data.discards) ? data.discards.map(row => ({ ...row, type: 'discard', quantity: -Math.abs(Number(row.quantity ?? row.qty ?? 0)) })) : []),
          ...(Array.isArray(data.consumption) ? data.consumption.map(row => ({ ...row, type: 'consumption', quantity: -Math.abs(Number(row.quantity ?? row.qty ?? 0)) })) : []),
        ]],
        ['pos_imports', data.posSnapshots],
        ['pos_sales', data.salesLog],
      ];
      const ops = [];
      for (const [table, rows] of tableOps) {
        for (const record of Array.isArray(rows) ? rows : []) {
          if (!record?.id) continue;
          ops.push({
            operation: 'upsert',
            table,
            recordId: record.id,
            payload: record,
            updatedAt: record.updated_at || record.updatedAt || new Date().toISOString(),
          });
        }
      }
      if (!ops.length) return { __serverApplied: true };
      try {
        const result = await apiJson('/api/sync/push', {
          method: 'POST',
          body: JSON.stringify({
            clientId: `import-${Date.now()}`,
            ops,
          }),
        });
        if (result.errors?.length || result.deferred) throw new Error(`Restore incomplete: ${result.applied || 0} applied, ${result.errors?.length || 0} failed, ${result.deferred || 0} deferred. Some records may already be saved.`);
        return {
          __serverApplied: true,
          records: Number(result.applied || 0) + Number(result.skipped || 0),
          deferred: Number(result.deferred || 0),
          errors: Array.isArray(result.errors) ? result.errors.length : 0,
        };
      } catch (err) {
        window.IGSDiagnostics?.capture?.('settings-data:restore-push', err, {
          toast: false,
          extra: { opCount: ops.length },
        });
        throw err;
      }
    }

    return {
      bindExportImport,
      renderSystemLogs,
      exportSystemLogs,
      showExportFormatPicker,
      exportData,
      exportRecovery,
      handleImportFile,
    };
  }

  return { createApi };
})();
