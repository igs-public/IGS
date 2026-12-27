/**
 * item-cache.js — Shared in-memory item cache
 * IGS Inventory App — igs2.0
 *
 * Prevents every worker page from independently calling getAllItems() on load.
 * Cache is invalidated whenever addItem / updateItem / deleteItem are called
 * (those functions call ItemCache.invalidate() after their DB write).
 *
 * Usage:
 *   const items = await ItemCache.get();   // returns cached array or fetches fresh
 *   ItemCache.invalidate();                // call after any write to inventory store
 */

'use strict';

window.ItemCache = (() => {
  let _cache    = null;   // null = stale, Array = valid
  let _promise  = null;   // in-flight fetch promise (prevents stampede)
  let _generation = 0;
  let _siteId = null;

  function checkSite() {
    const siteId = window.IGSSite?.getActiveId() || 'local-main-site';
    if (_siteId !== siteId) {
      _siteId = siteId;
      _generation++;
      _cache = null;
      _promise = null;
    }
  }

  return {
    /**
     * Returns the item list, fetching from the server only when stale.
     * @returns {Promise<Array>}
     */
    async get() {
      if (window.IGSSite?.ready) await window.IGSSite.ready;
      checkSite();
      if (_cache)   return _cache;
      if (_promise) return _promise;

      const generation = _generation;
      _promise = getAllItems().then(items => {
        checkSite();
        // A write may have invalidated this request while it was in flight.
        if (generation !== _generation) return this.get();
        _cache = items;
        return items;
      }).finally(() => {
        if (generation === _generation) _promise = null;
      });

      return _promise;
    },

    /**
     * Mark the cache as stale. Call this after any inventory write.
     */
    invalidate() {
      _generation++;
      _cache   = null;
      _promise = null;
    },

    /**
     * Peek at the current cache without triggering a fetch.
     * Returns null if the cache is stale.
     * @returns {Array|null}
     */
    peek() {
      checkSite();
      return _cache;
    },
  };
})();
