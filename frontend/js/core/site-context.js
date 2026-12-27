/* Keeps a stock-site choice local to each browser or desktop profile. */
(() => {
  'use strict';

  const STORAGE_KEY = 'igs.activeSiteId';
  let sites = [];
  // A new login has its own server session; storage from another user is not authority.
  let activeId = '';
  let pending = Promise.resolve();

  function enqueue(work) {
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }

  function refresh() { return enqueue(async () => {
    const [nextSites, context] = await Promise.all([window.DB.getAllSites(), window.DB.getSiteContext()]);
    sites = nextSites;
    if (context?.id && sites.some(site => site.id === context.id)) activeId = context.id;
    const active = sites.find(site => site.id === activeId);
    if (!active) activeId = sites.find(site => site.is_default)?.id || sites[0]?.id || 'local-main-site';
    localStorage.setItem(STORAGE_KEY, activeId);
    window.dispatchEvent(new CustomEvent('igs-sites-change', { detail: { siteId: activeId } }));
    return [...sites];
  }); }

  function setActiveId(siteId) { return enqueue(async () => {
    if (!sites.some(site => site.id === siteId)) throw new Error('Unknown stock site');
    if (siteId === activeId) return;
    const context = await window.DB.setSiteContext(siteId);
    activeId = context.id;
    localStorage.setItem(STORAGE_KEY, activeId);
    window.dispatchEvent(new CustomEvent('igs-site-change', { detail: { siteId: activeId } }));
  }); }

  window.IGSSite = {
    ready: refresh(),
    refresh,
    getActiveId: () => activeId || 'local-main-site',
    getActive: () => sites.find(site => site.id === activeId) || null,
    getSites: () => [...sites],
    setActiveId,
  };
})();
