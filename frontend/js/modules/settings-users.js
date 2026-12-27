/**
 * settings-users.js — User and permission management for Settings.
 */

window.IGSSettingsUsers = (function () {
  const PERMISSIONS = [
    ['page.dashboard', 'Page: Dashboard'],
    ['page.inventory', 'Page: Inventory'],
    ['page.scan', 'Page: Scanner'],
    ['page.reports', 'Page: Reports'],
    ['page.activity', 'Page: Activity'],
    ['page.print', 'Page: Print'],
    ['page.map', 'Page: Map'],
    ['page.invoices', 'Page: Invoices'],
    ['page.reconciliation', 'Page: Reconciliation'],
    ['page.orders', 'Page: Orders'],
    ['page.settings', 'Page: Settings'],
    ['inventory.read', 'View inventory'],
    ['inventory.write', 'General inventory write'],
    ['items.create', 'Create items'],
    ['items.edit', 'Edit items/images'],
    ['items.delete', 'Delete items'],
    ['stock.receive', 'Receive stock'],
    ['stock.count', 'Count stock'],
    ['invoices.import', 'Import invoices'],
    ['orders.manage', 'Manage orders'],
    ['pos.manage', 'Manage PLU imports/reconciliation'],
    ['reports.view', 'View reports'],
    ['print.manage', 'Print labels'],
    ['phone.use', 'Use phone scanner'],
    ['settings.manage', 'Manage settings'],
    ['users.manage', 'Manage users'],
  ];

  const ROLE_LABELS = {
    admin: 'Admin',
    manager: 'Manager',
    worker: 'Worker',
    viewer: 'Viewer',
  };
  const PERMISSION_KEYS = PERMISSIONS.map(([key]) => key);
  const PAGE_PERMISSIONS = PERMISSIONS.filter(([key]) => key.startsWith('page.'));
  const ACTION_PERMISSIONS = PERMISSIONS.filter(([key]) => !key.startsWith('page.'));
  const isPermissionDenied = err => err?.status === 401 || err?.status === 403 || /missing permission/i.test(err?.message || '');

  function createApi({ container, showToast, esc, isActive=()=>true }) {
    let users = [];
    let roles = {};
    let mutation=false,formGeneration=0,readSerial=0;
    const holds=permission=>window.IGSAuth?.hasPermission?.(permission)!==false;
    const manageable=user=>(user?.permissions||[]).every(holds);

    async function api(path, options = {}) {
      const method = (options.method || 'GET').toUpperCase();
      const res = await fetch(path, {
        credentials: 'include',
        cache: 'no-store',
        headers: options.body instanceof FormData
          ? { ...(options.headers || {}) }
          : { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
      });
      const requestId = res.headers?.get?.('X-Request-ID') || '';
      let json;
      try { json = await res.json(); }
      catch {
        const err = new Error(`Invalid server response (${res.status})`);
        err.status = res.status;
        err.method = method;
        err.path = path;
        err.requestId = requestId;
        throw err;
      }
      if (!res.ok || json.ok === false) {
        const err = new Error(json.error || `HTTP ${res.status}`);
        err.status = res.status;
        err.method = method;
        err.path = path;
        err.requestId = json.requestId || requestId;
        err.errorCode = json.errorCode || '';
        err.errors = json.errors;
        throw err;
      }
      return json;
    }

    async function loadUsers() {
      if(!isActive())return;
      const serial=++readSerial;
      const tbody = container.querySelector('#users-tbody');
      const count = container.querySelector('#count-users');
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="padding:14px;color:var(--color-text-muted)">Loading users...</td></tr>';
      try {
        const json = await api('/api/users');
        if(!isActive()||serial!==readSerial)return;
        users = json.data || [];
        roles = json.roles || {};
        if (count) count.textContent = users.length;
        renderUsers();

      } catch (err) {
        if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="padding:14px;color:var(--color-error)">Could not load users: ${esc(err.message)}</td></tr>`;
        if (!isPermissionDenied(err)) window.IGSDiagnostics.capture('settings:users-load', err, { toast: false });
      }
    }

    function renderUsers() {
      const tbody = container.querySelector('#users-tbody');
      const empty = container.querySelector('#users-empty');
      if (!tbody) return;
      if (!users.length) {
        tbody.innerHTML = '';
        if (empty) empty.style.display = '';
        return;
      }
      if (empty) empty.style.display = 'none';
      tbody.innerHTML = users.map(user => `
        <tr data-user-id="${esc(user.id)}">
          <td style="padding:8px 10px"><strong>${esc(user.username)}</strong><div style="font-size:11px;color:var(--color-text-muted)">${esc(user.displayName || '')}</div></td>
          <td style="padding:8px 10px">${esc(ROLE_LABELS[user.role] || user.role)}</td>
          <td style="padding:8px 10px">${user.active ? '<span class="badge badge-ok">Active</span>' : '<span class="badge badge-warning">Inactive</span>'}</td>
          <td style="padding:8px 10px;font-size:12px;color:var(--color-text-muted)">${esc((user.permissions || []).includes('*') ? 'All permissions' : (user.permissions || []).join(', ') || 'No permissions')}</td>
          <td style="padding:8px 10px;font-size:12px;color:var(--color-text-muted)">${esc(user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : 'Never')}</td>
          <td style="padding:8px 10px;white-space:nowrap">
            <button class="btn btn-secondary btn-sm" data-user-edit="${esc(user.id)}" ${manageable(user)?'':'disabled title="Permissions exceed your own"'}>Edit</button>
            <button class="btn btn-secondary btn-sm" data-user-password="${esc(user.id)}" ${manageable(user)?'':'disabled title="Permissions exceed your own"'}>Password</button>
            <button class="btn btn-danger btn-sm" data-user-delete="${esc(user.id)}" ${manageable(user)?'':'disabled title="Permissions exceed your own"'}>Remove</button>
          </td>
        </tr>
      `).join('');
    }

    function renderPermissionOptions(selected = []) {
      const wrap = container.querySelector('#user-form-permissions');
      if (!wrap) return;
      const set = new Set((selected || []).filter(holds));
      const allSelected = set.has('*');
      const renderGroup = (title, items, help) => `
        <section style="border:1px solid var(--color-border);border-radius:8px;background:var(--color-bg);padding:10px 12px">
          <div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px">
            <strong style="font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--color-text)">${esc(title)}</strong>
            <span style="font-size:11px;color:var(--color-text-muted);text-align:right">${esc(help)}</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px">
            ${items.map(([key, label]) => `
              <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:7px">
                <input type="checkbox" value="${esc(key)}" ${(allSelected || set.has(key))&&holds(key) ? 'checked' : ''} ${holds(key)?'':'disabled'}>
                <span style="font-size:12px">${esc(label.replace(/^Page:\s*/, ''))}</span>
              </label>
            `).join('')}
          </div>
        </section>
      `;
      wrap.innerHTML = `
        ${renderGroup('Pages', PAGE_PERMISSIONS, 'Controls what appears in navigation')}
        ${renderGroup('Actions', ACTION_PERMISSIONS, 'Controls what the user can do')}
      `;
    }

    function openForm(user = null) {
      if(mutation||!isActive()||(user&&!manageable(user)))return;formGeneration++;
      const panel = container.querySelector('#user-form-panel');
      if (!panel) return;
      closePasswordPanel();
      panel.style.display = '';
      container.querySelector('#user-form-id').value = user?.id || '';
      container.querySelector('#user-form-title').textContent = user ? `Edit ${user.username}` : 'Add User';
      container.querySelector('#user-form-username').value = user?.username || '';
      container.querySelector('#user-form-username').disabled = !!user;
      container.querySelector('#user-form-display').value = user?.displayName || '';
      container.querySelector('#user-form-role').value = user?.role || 'worker';
      container.querySelector('#user-form-active').checked = user ? !!user.active : true;
      container.querySelector('#user-form-password').value = '';
      container.querySelector('#user-form-password-wrap').style.display = user ? 'none' : '';
      const defaults = roles[user?.role || 'worker'] || [];
      renderPermissionOptions(user ? (user.permissions || []) : defaults);
    }

    function closeForm() {
      const panel = container.querySelector('#user-form-panel');
      if (panel) panel.style.display = 'none';
    }

    function openPasswordPanel(id) {
      if(mutation||!isActive())return;formGeneration++;
      const user = users.find(row => String(row.id) === String(id));
      const panel = container.querySelector('#user-password-panel');
      if (!panel) return;
      closeForm();
      container.querySelector('#user-password-id').value = id;
      container.querySelector('#user-password-title').textContent = `Reset Password: ${user?.username || 'User'}`;
      container.querySelector('#user-password-new').value = '';
      container.querySelector('#user-password-confirm').value = '';
      panel.style.display = '';
      container.querySelector('#user-password-new')?.focus();
    }

    function closePasswordPanel() {
      const panel = container.querySelector('#user-password-panel');
      if (panel) panel.style.display = 'none';
    }

    function formPayload() {
      const checked = [...container.querySelectorAll('#user-form-permissions input:checked')].map(input => input.value);
      const role = container.querySelector('#user-form-role').value;
      return {
        username: container.querySelector('#user-form-username').value.trim(),
        displayName: container.querySelector('#user-form-display').value.trim(),
        role,
        permissions: holds('*') && role === 'admin' && checked.length === PERMISSION_KEYS.length ? ['*'] : checked.filter(holds),
        active: container.querySelector('#user-form-active').checked,
      };
    }

    async function saveUser() {
      if(mutation||!isActive())return;const generation=formGeneration;mutation=true;
      const id = container.querySelector('#user-form-id').value;
      const payload = formPayload();
      if (!id) payload.password = container.querySelector('#user-form-password').value;
      try {
        await api(id ? `/api/users/${encodeURIComponent(id)}` : '/api/users', {
          method: id ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        });
        if(!isActive()||generation!==formGeneration)return;
        showToast(id ? 'User updated.' : 'User created.', 'success');
        closeForm();
        await loadUsers();
      } catch (err) {
        showToast(err.message || 'Could not save user.', 'error');
        window.IGSDiagnostics.capture('settings:users-save', err, { toast: false, extra: { userId: id || 'new' } });
      }finally{mutation=false;}
    }

    async function resetPassword() {
      if(mutation||!isActive())return;
      const id = container.querySelector('#user-password-id').value;
      const password = container.querySelector('#user-password-new').value;
      const confirmPassword = container.querySelector('#user-password-confirm').value;
      if (password.length < 4) {
        showToast('Password must be at least 4 characters.', 'error');
        return;
      }
      if (password !== confirmPassword) {
        showToast('Passwords do not match.', 'error');
        return;
      }
      mutation=true;const generation=formGeneration;
      try {
        await api(`/api/users/${encodeURIComponent(id)}/password`, {
          method: 'PUT',
          body: JSON.stringify({ password }),
        });
        if(!isActive()||generation!==formGeneration)return;
        showToast('Password updated.', 'success');
        closePasswordPanel();
      } catch (err) {
        showToast(err.message || 'Could not update password.', 'error');
        window.IGSDiagnostics.capture('settings:password-reset', err, { toast: false, extra: { userId: id } });
      }finally{mutation=false;}
    }

    async function removeUser(id) {
      if(mutation||!isActive())return;
      const user = users.find(row => String(row.id) === String(id));
      if (!confirm(`Remove ${user?.username || 'this user'}? They will be deactivated, not erased.`)) return;
      try {
        await api(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
        showToast('User removed.', 'warning');
        await loadUsers();
      } catch (err) {
        showToast(err.message || 'Could not remove user.', 'error');
        window.IGSDiagnostics.capture('settings:users-remove', err, { toast: false, extra: { userId: id } });
      }
    }

    function bindUsersCard() {
      container.querySelector('#btn-add-user')?.addEventListener('click', () => openForm());
      container.querySelector('#user-form-save')?.addEventListener('click', event => {
        window.IGSDiagnostics.action('settings:users-save', event.currentTarget, saveUser, { message: 'Could not save user.' });
      });
      container.querySelector('#user-form-cancel')?.addEventListener('click', closeForm);
      container.querySelector('#user-password-save')?.addEventListener('click', event => {
        window.IGSDiagnostics.action('settings:password-reset', event.currentTarget, resetPassword, { message: 'Could not update password.' });
      });
      container.querySelector('#user-password-cancel')?.addEventListener('click', closePasswordPanel);
      container.querySelector('#users-table-wrap')?.addEventListener('click', e => {
        const edit = e.target.closest('[data-user-edit]')?.dataset.userEdit;
        const pass = e.target.closest('[data-user-password]')?.dataset.userPassword;
        const del = e.target.closest('[data-user-delete]')?.dataset.userDelete;
        if (edit) openForm(users.find(row => String(row.id) === String(edit)));
        if (pass) openPasswordPanel(pass);
        if (del) window.IGSDiagnostics.action('settings:users-remove', e.target.closest('[data-user-delete]'), () => removeUser(del), { message: 'Could not remove user.' });
      });
      container.querySelector('#user-form-role')?.addEventListener('change', e => {
        const defaults = roles[e.target.value] || [];
        renderPermissionOptions(defaults);
      });
    }

    return { loadUsers, bindUsersCard };
  }

  return { createApi };
})();
