/**
 * bottom-nav.js — IGS Top Navbar (SPA version)
 *
 * Uses hash-based navigation. Active state driven by data-nav-key attribute
 * which the router updates on each route change.
 *
 * Mobile drawer:
 *  - Opens from the RIGHT (matches hamburger position)
 *  - Backdrop is appended INSIDE the navbar so it shares the same stacking
 *    context as the drawer. This ensures z-index ordering is reliable on
 *    mobile browsers and the backdrop never renders on top of the drawer.
 */

(function () {
  const MAIN_LINKS = [
    { hash: '',              key: 'dashboard',      icon: '\uD83C\uDFE0', label: 'Dashboard', permission: 'page.dashboard' },
    { hash: 'inventory',     key: 'inventory',      icon: '\uD83D\uDCE6', label: 'Inventory', permission: 'page.inventory' },
    { hash: 'reports',       key: 'reports',        icon: '\uD83D\uDCCA', label: 'Reports', permission: 'page.reports' },
    { hash: 'activity',      key: 'activity',       icon: '\uD83D\uDCCB', label: 'Activity', permission: 'page.activity' },
    { hash: 'print',         key: 'print',          icon: '\uD83D\uDDB8', label: 'Print', permission: 'page.print' },
    { hash: 'map',           key: 'map',            icon: '\uD83D\uDDFA', label: 'Map', permission: 'page.map' },
    { hash: 'invoices',      key: 'invoices',       icon: '\uD83E\uDDF3', label: 'Invoices', permission: 'page.invoices' },
    { hash: 'reconciliation', key: 'reconciliation', icon: '\u2696\uFE0F', label: 'Reconcile', permission: 'page.reconciliation' },
    { hash: 'orders',        key: 'orders',         icon: '📋', label: 'Orders', permission: 'page.orders' },
  ];
  if (window.IGSStock) {
    MAIN_LINKS.splice(MAIN_LINKS.findIndex(link => link.key === 'map'), 0,
      { hash: 'counts', key: 'counts', icon: '🔢', label: 'Counts', permission: 'stock.count' });
  }
  const SETTINGS_LINK = { hash: 'settings', key: 'settings', icon: '\u2699\uFE0F', label: 'Settings', permission: 'page.settings' };
  const ROUTE_PAGE_PERMISSIONS = {
    dashboard: 'page.dashboard',
    inventory: 'page.inventory',
    counts: 'stock.count',
    scan: 'page.scan',
    discards: 'page.inventory',
    consumption: 'page.inventory',
    reports: 'page.reports',
    activity: 'page.activity',
    print: 'page.print',
    map: 'page.map',
    invoices: 'page.invoices',
    reconciliation: 'page.reconciliation',
    orders: 'page.orders',
    settings: 'page.settings',
  };

  function canUseLink(link) {
    if (link.permission) return window.IGSAuth?.hasPermission?.(link.permission);
    if (link.permissions) return window.IGSAuth?.hasAnyPermission?.(link.permissions);
    return true;
  }

  function canAccessPage(pageKey) {
    const permission = ROUTE_PAGE_PERMISSIONS[pageKey];
    return !permission || window.IGSAuth?.hasPermission?.(permission);
  }

  function firstAllowedHash() {
    const link = [...MAIN_LINKS, { hash: 'scan', permission: 'page.scan' }, SETTINGS_LINK].find(canUseLink);
    return link ? `#${link.hash}` : '';
  }

  function currentBranding() {
    return window.IGSBranding?.get?.() || { displayName: 'IGS Inventory', logoUrl: null };
  }

  function applyNavBranding(branding = currentBranding()) {
    document.querySelectorAll('[data-navbar-brand-link]').forEach(brand => {
      brand.setAttribute('aria-label', `${branding.displayName} Home`);
    });
    document.querySelectorAll('[data-navbar-brand-logo]').forEach(logo => {
      logo.src = branding.logoUrl && window.IGSApi?.apiUrl ? window.IGSApi.apiUrl(branding.logoUrl) : (branding.logoUrl || '/icons/icon-192.png');
      logo.alt = branding.displayName;
    });
  }

  window.IGSPageAccess = {
    links: MAIN_LINKS,
    settingsLink: SETTINGS_LINK,
    routePermissions: ROUTE_PAGE_PERMISSIONS,
    canAccessPage,
    firstAllowedHash,
  };

  async function logout() {
    if (window.IGSSessionActivity?.signOut) {
      await window.IGSSessionActivity.signOut();
      return;
    }
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include', cache: 'no-store' });
    } catch (_) {} finally { window.IGSApi?.clearCsrfToken?.(); }
    window.location.href = '/login.html';
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  async function loadProfileInfo(profile) {
    const nameEl = profile.querySelector('#profile-menu-name');
    const roleEl = profile.querySelector('#profile-menu-role');
    const versionEl = profile.querySelector('#profile-menu-version');
    const serverEl = profile.querySelector('#profile-menu-server');
    const avatarEl = profile.querySelector('.navbar-profile__avatar');

    try {
      const res = await fetch('/api/auth/me', { credentials: 'include', cache: 'no-store' });
      const json = await res.json();
      const user = json.user || {};
      const name = user.displayName || user.username || json.username || 'Account';
      const role = user.role || '';
      if (nameEl) nameEl.textContent = name;
      if (roleEl) roleEl.textContent = role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Signed in';
      if (avatarEl) avatarEl.textContent = name.trim().charAt(0).toUpperCase() || 'U';
    } catch (_) {}

    try {
      const res = await fetch('/api/health', { credentials: 'include', cache: 'no-store' });
      const json = await res.json();
      if (versionEl) versionEl.textContent = `Version ${json.app_version || 'dev'}`;
      if (serverEl) serverEl.textContent = json.ok ? 'Server online' : 'Server unavailable';
    } catch (_) {
      if (versionEl) versionEl.textContent = 'Version dev';
      if (serverEl) serverEl.textContent = 'Server unavailable';
    }
  }

  async function buildNav() {
    if (!await window.IGSAuth.ready) return;
    await window.IGSBranding?.ready;
    await window.IGSSite?.ready;
    document.querySelectorAll('nav.navbar').forEach(n => n.remove());
    // Remove any stale backdrop that may have been left outside the navbar
    document.querySelectorAll('.navbar-backdrop').forEach(b => b.remove());

    const navbar = document.createElement('nav');
    navbar.className = 'navbar';
    navbar.setAttribute('role', 'navigation');
    navbar.setAttribute('aria-label', 'Main navigation');

    const brand = document.createElement('a');
    brand.href = '#';
    brand.className = 'navbar-brand';
    brand.dataset.navbarBrandLink = 'true';

    const logo = document.createElement('img');
    logo.dataset.navbarBrandLogo = 'true';
    logo.style.cssText = 'height:34px;width:34px;object-fit:contain;display:block;';
    brand.appendChild(logo);
    navbar.appendChild(brand);

    const ul = document.createElement('ul');
    ul.className = 'navbar-links';
    ul.setAttribute('role', 'list');
    MAIN_LINKS.filter(canUseLink).forEach(l => {
      const li = document.createElement('li');
      const a  = document.createElement('a');
      a.href          = '#' + l.hash;
      a.dataset.navKey = l.key;
      a.textContent   = l.icon + ' ' + l.label;
      li.appendChild(a);
      ul.appendChild(li);
    });
    navbar.appendChild(ul);

    const spacer = document.createElement('div');
    spacer.style.flex = '1';
    navbar.appendChild(spacer);

    const siteSelect = document.createElement('select');
    siteSelect.className = 'navbar-site-select';
    siteSelect.setAttribute('aria-label', 'Stock site');
    (window.IGSSite?.getSites?.() || []).forEach(site => {
      const option = document.createElement('option');
      option.value = site.id;
      option.textContent = site.name;
      option.selected = site.id === window.IGSSite?.getActiveId?.();
      siteSelect.appendChild(option);
    });
    siteSelect.addEventListener('change', () => window.IGSSite?.setActiveId(siteSelect.value).catch(err => window.showToast?.(err.message || 'Could not change site.', 'error')));
    navbar.appendChild(siteSelect);

    const profile = document.createElement('div');
    profile.className = 'navbar-profile';
    profile.innerHTML = `
      <button class="navbar-profile__button" type="button" aria-expanded="false" aria-haspopup="true" aria-label="Open profile menu">
        <span class="navbar-profile__avatar">U</span>
      </button>
      <div class="navbar-profile__menu" role="menu">
        <div class="navbar-profile__header">
          <strong id="profile-menu-name">Signed in</strong>
          <span id="profile-menu-role">Account</span>
        </div>
        <div class="navbar-profile__server" aria-label="Server information">
          <div><span>App</span><strong id="profile-menu-version">Version dev</strong></div>
          <div><span>Server</span><strong id="profile-menu-server">Checking...</strong></div>
        </div>
        ${canUseLink(SETTINGS_LINK) ? '<a href="#settings" class="navbar-profile__item" data-nav-key="settings" role="menuitem">\u2699\uFE0F Settings</a>' : ''}
        <label class="navbar-profile__item" for="profile-theme">Appearance
          <select id="profile-theme" aria-label="Appearance"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select>
        </label>
        <button class="navbar-profile__item navbar-profile__logout" type="button" role="menuitem">\u23FB Logout</button>
      </div>
    `;
    navbar.appendChild(profile);
    const themeSelect = profile.querySelector('#profile-theme');
    themeSelect.value = window.IGSTheme?.getMode() || 'system';
    themeSelect.addEventListener('change', () => window.IGSTheme?.setMode(themeSelect.value));
    window.addEventListener('igs-theme-change', () => { themeSelect.value = window.IGSTheme.getMode(); });

    const profileBtn = profile.querySelector('.navbar-profile__button');
    const profileMenu = profile.querySelector('.navbar-profile__menu');
    function closeProfileMenu() {
      profile.classList.remove('open');
      profileBtn.setAttribute('aria-expanded', 'false');
    }
    profileBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = profile.classList.toggle('open');
      profileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    profileMenu.addEventListener('click', event => event.stopPropagation());
    profile.querySelector('[href="#settings"]')?.addEventListener('click', closeProfileMenu);
    profile.querySelector('.navbar-profile__logout')?.addEventListener('click', logout);
    document.addEventListener('click', closeProfileMenu);
    loadProfileInfo(profile);

    const hamburger = document.createElement('button');
    hamburger.className = 'navbar-hamburger';
    hamburger.setAttribute('aria-label', 'Open menu');
    hamburger.setAttribute('aria-expanded', 'false');
    hamburger.innerHTML = '<span></span><span></span><span></span>';
    navbar.appendChild(hamburger);

    // Backdrop sits INSIDE the navbar so it shares the same stacking context
    // as the drawer. This guarantees the drawer (z-index:400) is always above
    // the backdrop (z-index:300) regardless of what other elements exist in
    // the page body.
    const backdrop = document.createElement('div');
    backdrop.className = 'navbar-backdrop';
    navbar.appendChild(backdrop);

    const drawer = document.createElement('div');
    drawer.className = 'navbar-drawer';
    drawer.setAttribute('aria-hidden', 'true');
    [...MAIN_LINKS, SETTINGS_LINK].filter(canUseLink).forEach(l => {
      const a = document.createElement('a');
      a.href           = '#' + l.hash;
      a.dataset.navKey = l.key;
      a.className      = 'navbar-drawer__item';
      a.innerHTML      = `<span class="navbar-drawer__icon">${escapeHtml(l.icon)}</span><span>${escapeHtml(l.label)}</span>`;
      drawer.appendChild(a);
    });
    navbar.appendChild(drawer);

    function openDrawer() {
      drawer.classList.add('open');
      backdrop.classList.add('show');
      hamburger.classList.add('open');
      hamburger.setAttribute('aria-expanded', 'true');
      drawer.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    }

    function closeDrawer() {
      // Blur any focused element inside the drawer BEFORE setting aria-hidden.
      // If a focused element is hidden from the a11y tree while still focused,
      // browsers log an aria-hidden warning. Blurring first prevents that.
      const focused = drawer.querySelector(':focus');
      if (focused) focused.blur();

      drawer.classList.remove('open');
      backdrop.classList.remove('show');
      hamburger.classList.remove('open');
      hamburger.setAttribute('aria-expanded', 'false');
      drawer.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
    }

    hamburger.addEventListener('click', () => {
      drawer.classList.contains('open') ? closeDrawer() : openDrawer();
    });
    backdrop.addEventListener('click', closeDrawer);
    drawer.addEventListener('click', e => { if (e.target.closest('a')) closeDrawer(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

    document.body.insertBefore(navbar, document.body.firstChild);
    applyNavBranding();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildNav);
  } else {
    buildNav();
  }
  window.addEventListener('igs-sites-change', () => buildNav());
  window.addEventListener('igs-branding-change', event => applyNavBranding(event.detail));
})();
