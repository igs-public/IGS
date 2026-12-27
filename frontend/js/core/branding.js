(function () {
  'use strict';

  const DEFAULT = Object.freeze({ displayName: 'IGS Inventory', logoUrl: null, logoUpdatedAt: null });
  const CACHE_KEY = 'igs.branding';
  const DEFAULT_LOGO = '/icons/icon-192.png';

  function normalize(input) {
    const displayName = typeof input?.displayName === 'string' && input.displayName.trim()
      ? input.displayName.replace(/\s+/g, ' ').trim()
      : DEFAULT.displayName;
    const logoUrl = typeof input?.logoUrl === 'string' && input.logoUrl.startsWith('/api/branding/logo')
      ? input.logoUrl
      : null;
    const logoUpdatedAt = typeof input?.logoUpdatedAt === 'string' ? input.logoUpdatedAt : null;
    return { displayName, logoUrl, logoUpdatedAt };
  }

  function readCache() {
    try { return normalize(JSON.parse(window.localStorage?.getItem(CACHE_KEY) || 'null')); } catch (_) { return { ...DEFAULT }; }
  }

  function writeCache(branding) {
    try { window.localStorage?.setItem(CACHE_KEY, JSON.stringify(branding)); } catch (_) {}
  }

  function apiUrl(resource) {
    return window.IGSApi?.apiUrl ? window.IGSApi.apiUrl(resource) : resource;
  }

  function logoUrl(branding) {
    return branding.logoUrl ? apiUrl(branding.logoUrl) : DEFAULT_LOGO;
  }

  function titleFor(template, displayName) {
    if (template.startsWith('IGS Phone Inventory')) {
      return `${displayName} - Phone${template.slice('IGS Phone Inventory'.length)}`;
    }
    return template.replace(/^IGS Inventory/, displayName);
  }

  let current = readCache();

  function apply(branding = current) {
    const root = document.documentElement;
    if (root?.dataset) {
      if (!root.dataset.brandTitleTemplate) root.dataset.brandTitleTemplate = document.title || DEFAULT.displayName;
      document.title = titleFor(root.dataset.brandTitleTemplate, branding.displayName);
    }

    document.querySelectorAll?.('[data-brand-name]').forEach(element => {
      element.textContent = branding.displayName;
    });
    document.querySelectorAll?.('[data-brand-logo]').forEach(image => {
      if (!image.dataset.brandDefaultLogo) image.dataset.brandDefaultLogo = image.getAttribute('src') || DEFAULT_LOGO;
      image.src = branding.logoUrl ? logoUrl(branding) : image.dataset.brandDefaultLogo;
      image.alt = branding.displayName;
    });

    const favicon = document.querySelector?.('[data-brand-favicon], link[rel~="icon"]');
    if (favicon) {
      if (!favicon.dataset.brandDefaultIcon) favicon.dataset.brandDefaultIcon = favicon.getAttribute('href') || '/favicon.ico';
      favicon.href = branding.logoUrl ? logoUrl(branding) : favicon.dataset.brandDefaultIcon;
    }

    if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('igs-branding-change', { detail: { ...branding } }));
    }
  }

  function set(branding) {
    current = normalize(branding);
    writeCache(current);
    apply(current);
    return { ...current };
  }

  async function refresh() {
    try {
      const response = await window.fetch('/api/branding', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Branding request failed');
      const payload = await response.json();
      return set(payload?.data || payload);
    } catch (_) {
      return { ...current };
    }
  }

  window.IGSBranding = {
    DEFAULT,
    get: () => ({ ...current }),
    set,
    refresh,
    ready: null,
  };

  apply(current);
  window.IGSBranding.ready = refresh();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => apply(current), { once: true });
})();
