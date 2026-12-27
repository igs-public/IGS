/**
 * settings-system.js — Sync / diagnostics / phone access / theme section for Settings page
 * IGS Inventory App
 */

window.IGSSettingsSystem = (function () {
  function createApi({ container, showToast, isActive=()=>true, onCleanup=()=>{} }) {
    async function loadSyncStatus() {
      const el = container.querySelector('#sync-status');
      if (!el) return;
      try {
        const res = await fetch('/api/health', { credentials: 'include', cache: 'no-store' });
        if(!isActive())return;
        el.textContent = res.ok ? 'Connected' : 'Server unavailable';
        el.style.color = res.ok ? 'var(--color-success)' : 'var(--color-error)';
      } catch (err) {
        window.IGSDiagnostics.capture('settings-system:sync-status', err, { toast: false });
        el.textContent = 'Server unavailable';
        el.style.color = 'var(--color-error)';
      }
    }

    async function loadSecurityStatus() {
      const el = container.querySelector('#security-status');
      if (!el) return;
      try {
        const response = await fetch('/api/system/status', { credentials: 'include', cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load security status');
        const { data } = await response.json();
        if(!isActive())return;
        const security = data.security || {};
        const accounts = data.accounts || {};
        const tokens = data.apiTokens || {};
        const storage = data.database?.storage;
        const mb = bytes => (bytes / 1048576).toFixed(1) + ' MB';
        const backup = data.backup || null;
        const auto = data.automaticBackup;
        const last = auto?.createdAt ? new Date(auto.createdAt).toLocaleString() : '';
        const checks = [
          ...(storage ? [['SQLite storage', storage.free > 104857600,
            mb(storage.database) + ' database · ' + mb(storage.wal) + ' WAL · ' + mb(storage.free) + ' free']] : []),
          ['Automatic backups', !!last && !auto.failed,
            !auto?.enabled ? 'Disabled' : auto.failed ? 'Failed · retry scheduled' :
              auto.running ? 'Verifying restore…' : last ? 'Last verified ' + last : 'Waiting for first backup'],
          ['Session secret', security.sessionSecret?.configured, security.sessionSecret?.configured ? 'Configured' : 'Needs attention'],
          ['Bootstrap token', security.bootstrapToken?.configured, security.bootstrapToken?.configured ? 'Configured' : 'Local-only setup'],
          ['CSRF protection', security.csrfProtection, security.csrfProtection ? 'Enabled' : 'Disabled'],
          ['Volume backup', Boolean(backup?.createdAt), backup?.createdAt ? `Last backup ${new Date(backup.createdAt).toLocaleDateString()}` : 'No verified backup recorded'],
        ];
        el.innerHTML = checks.map(([label, okay, detail]) => `
          <div style="border:1px solid var(--color-border);border-radius:6px;padding:10px;background:var(--color-surface-2)">
            <div style="font-size:11px;font-weight:700;color:var(--color-text-muted)">${label}</div>
            <div style="font-size:13px;font-weight:700;color:${okay ? 'var(--color-success)' : 'var(--color-warning)'}">${detail}</div>
          </div>`).join('');
        const note = container.querySelector('#security-status-note');
        if (note) note.textContent = `${accounts.active || 0} active account(s), ${accounts.full_admins || 0} full administrator(s), ${tokens.active || 0} active API token(s).`;
      } catch (err) {
        window.IGSDiagnostics.capture('settings-system:security-status', err, { toast: false });
        el.textContent = 'Security status is unavailable.';
      }
    }

    async function request(path){const response=await fetch(path,{credentials:'include',cache:'no-store'});const json=await response.json();if(!response.ok)throw new Error(json.error||'Could not load system information');return json.data;}
    function bindDiagButtons(){
      container.querySelector('#btn-refresh-diag')?.addEventListener('click',e=>window.IGSDiagnostics.action('settings:diagnostics',e.currentTarget,renderDiagnostics));
      container.querySelector('#btn-run-archive')?.addEventListener('click',e=>window.IGSDiagnostics.action('settings:retention-review',e.currentTarget,runManualArchive));
    }
    async function renderDiagnostics(){const data=await request('/api/system/summary');if(!isActive())return;const el=container.querySelector('#diag-counts');if(el)el.innerHTML=Object.entries(data.records||{}).map(([label,count])=>`<div style="padding:10px;border:1px solid var(--color-border);border-radius:8px"><strong>${escHtml(count)}</strong><div>${escHtml(label)}</div></div>`).join('');}
    async function runManualArchive(){const data=await request('/api/system/retention');if(!isActive())return;const el=container.querySelector('#diag-archive-result');if(el)el.textContent=data.rows.map(row=>`${row.label}: ${row.days===null?'no age threshold':row.older+' older than '+row.days+' days'}`).join(' · ')+'. '+data.message;}
    let phoneBound=false,phoneSerial=0;
    onCleanup(()=>phoneSerial++);
    async function renderPhoneAccess() {
      const urlEl = container.querySelector('#settings-phone-url');
      const statusEl = container.querySelector('#settings-phone-status');
      const canvas = container.querySelector('#settings-phone-qr');
      const copyBtn = container.querySelector('#btn-copy-phone-url');
      const openBtn = container.querySelector('#btn-open-phone-url');
      const refreshBtn = container.querySelector('#btn-refresh-phone-qr');
      if (!urlEl || !canvas) return;

      const setStatus = (message, tone) => {
        if (!statusEl) return;
        statusEl.textContent = message || '';
        statusEl.style.color = tone === 'error' ? 'var(--color-error)' : 'var(--color-text-muted)';
      };

      const resolvePhoneUrl = async () => {
        if (window.location.protocol !== 'https:') {
          const err = new Error('Open the phone page over HTTPS to use camera scanning.');
          err.expected = true;
          throw err;
        }
        return `${window.location.origin}/phone.html`;
      };

      const draw = async () => {
        const serial=++phoneSerial;
        try {
          const phoneUrl = await resolvePhoneUrl();
          if(!isActive()||serial!==phoneSerial)return;
          urlEl.textContent = phoneUrl;
          copyBtn?.removeAttribute('disabled');
          openBtn?.removeAttribute('disabled');
          if (window.QRCode?.toCanvas) {
            await window.QRCode.toCanvas(canvas, phoneUrl, {
              width: 154,
              margin: 1,
              color: { dark: '#111827', light: '#ffffff' },
            });
            if(!isActive()||serial!==phoneSerial)return;
            setStatus('HTTPS phone access ready. Camera scanning may require trusting the local IP certificate on the phone first.');
          } else {
            setStatus('QR library is not available, but the URL can still be used.', 'error');
          }
        } catch (err) {
          if(!isActive()||serial!==phoneSerial)return;
          if (!err.expected) window.IGSDiagnostics.capture('settings-system:phone-access', err, { toast: false });
          urlEl.textContent = 'Phone URL unavailable';
          copyBtn?.setAttribute('disabled', 'disabled');
          openBtn?.setAttribute('disabled', 'disabled');
          setStatus(err.message || 'Could not load phone access info.', 'error');
        }
      };

      if(!phoneBound){
      phoneBound=true;
      copyBtn?.addEventListener('click', async () => {
        const value = urlEl.textContent || '';
        if (!value || value.includes('unavailable')) return;
        try {
          await navigator.clipboard.writeText(value);
          showToast('Phone URL copied.', 'success');
        } catch {
          showToast('Could not copy URL.', 'error');
        }
      });
      openBtn?.addEventListener('click', () => {
        const value = urlEl.textContent || '';
        if (!value || value.includes('unavailable')) return;
        window.open(value, '_blank', 'noopener');
      });
      refreshBtn?.addEventListener('click', event => {
        window.IGSDiagnostics.action('settings-system:phone-refresh', event.currentTarget, draw, { message: 'Could not refresh phone access info.' });
      });

      }
      await draw();
    }

    return {
      loadSyncStatus,
      loadSecurityStatus,
      bindDiagButtons,
      renderDiagnostics,
      runManualArchive,
      renderPhoneAccess,
    };
  }

  return { createApi };
})();
