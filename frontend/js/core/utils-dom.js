/**
 * utils-dom.js — DOM utilities and helpers
 * IGS Inventory App
 *
 * Centralized DOM manipulation functions to reduce code duplication.
 * Used across pages: inventory, count, consumption, discard-entry, receive, etc.
 */

/**
 * Query selector wrapper for IDs.
 * Shorthand for querySelector('#id') with optional context.
 *
 * @param {string} id - The element ID (without #)
 * @param {HTMLElement} [ctx=document] - Context element (default: document)
 * @returns {HTMLElement|null} The found element or null
 */
function $q(id, ctx = document) {
  if (id instanceof HTMLElement) return id;
  const sel = id.startsWith('#') ? id : '#' + id;
  return ctx.querySelector(sel);
}

/**
 * Query selector all wrapper for IDs with class.
 * Shorthand for querySelectorAll with optional context.
 *
 * @param {string} selector - CSS selector
 * @param {HTMLElement} [ctx=document] - Context element (default: document)
 * @returns {NodeList} The found elements
 */
function $qa(selector, ctx = document) {
  return ctx.querySelectorAll(selector);
}

/**
 * Get element by ID.
 * Shorthand for getElementById.
 *
 * @param {string} id - The element ID (without #)
 * @param {HTMLElement} [ctx=document] - Context element (default: document)
 * @returns {HTMLElement|null} The found element or null
 */
function $id(id, ctx = document) {
  return ctx.getElementById(id);
}

/**
 * Show an element (set display to empty string).
 *
 * @param {string|HTMLElement} idOrEl - Element ID or HTMLElement
 * @param {HTMLElement} [ctx=document] - Context element (if passing ID)
 */
function showEl(idOrEl, ctx = document) {
  const el = typeof idOrEl === 'string' ? $q(idOrEl, ctx) : idOrEl;
  if (el) el.style.display = '';
}

/**
 * Hide an element (set display to none).
 *
 * @param {string|HTMLElement} idOrEl - Element ID or HTMLElement
 * @param {HTMLElement} [ctx=document] - Context element (if passing ID)
 */
function hideEl(idOrEl, ctx = document) {
  const el = typeof idOrEl === 'string' ? $q(idOrEl, ctx) : idOrEl;
  if (el) el.style.display = 'none';
}

/**
 * Toggle element visibility.
 *
 * @param {string|HTMLElement} idOrEl - Element ID or HTMLElement
 * @param {boolean} [show] - Show if true, hide if false; toggle if undefined
 * @param {HTMLElement} [ctx=document] - Context element (if passing ID)
 */
function toggleEl(idOrEl, show, ctx = document) {
  const el = typeof idOrEl === 'string' ? $q(idOrEl, ctx) : idOrEl;
  if (!el) return;
  if (show === undefined) {
    el.style.display = el.style.display === 'none' ? '' : 'none';
  } else {
    el.style.display = show ? '' : 'none';
  }
}

/**
 * Get form field value as string.
 *
 * @param {string} id - Field ID
 * @param {HTMLElement} [ctx=document] - Context element
 * @returns {string} The trimmed value, or empty string if not found
 */
function getFormString(id, ctx = document) {
  const el = $q(id, ctx);
  return el ? el.value.trim() : '';
}

/**
 * Set form field value.
 *
 * @param {string} id - Field ID
 * @param {*} value - Value to set
 * @param {HTMLElement} [ctx=document] - Context element
 */
function setFormValue(id, value, ctx = document) {
  const el = $q(id, ctx);
  if (el) el.value = value ?? '';
}

/**
 * Add class to element(s).
 *
 * @param {string|HTMLElement|NodeList} idOrElOrList - Element ID, HTMLElement, or NodeList
 * @param {string} className - Class name (single, no spaces)
 * @param {HTMLElement} [ctx=document] - Context element (if passing ID)
 */
function addClass(idOrElOrList, className, ctx = document) {
  if (typeof idOrElOrList === 'string') {
    const el = $q(idOrElOrList, ctx);
    if (el) el.classList.add(className);
  } else if (idOrElOrList instanceof HTMLElement) {
    idOrElOrList.classList.add(className);
  } else if (idOrElOrList instanceof NodeList) {
    idOrElOrList.forEach(el => el.classList.add(className));
  }
}

/**
 * Remove class from element(s).
 *
 * @param {string|HTMLElement|NodeList} idOrElOrList - Element ID, HTMLElement, or NodeList
 * @param {string} className - Class name (single, no spaces)
 * @param {HTMLElement} [ctx=document] - Context element (if passing ID)
 */
function removeClass(idOrElOrList, className, ctx = document) {
  if (typeof idOrElOrList === 'string') {
    const el = $q(idOrElOrList, ctx);
    if (el) el.classList.remove(className);
  } else if (idOrElOrList instanceof HTMLElement) {
    idOrElOrList.classList.remove(className);
  } else if (idOrElOrList instanceof NodeList) {
    idOrElOrList.forEach(el => el.classList.remove(className));
  }
}

/**
 * Set HTML content of an element.
 *
 * @param {string} id - Element ID
 * @param {string} html - HTML string to set
 * @param {HTMLElement} [ctx=document] - Context element
 */
function setHTML(id, html, ctx = document) {
  const el = $q(id, ctx);
  if (el) el.innerHTML = html;
}

/**
 * Set text content of an element.
 *
 * @param {string} id - Element ID
 * @param {string} text - Text to set
 * @param {HTMLElement} [ctx=document] - Context element
 */
function setText(id, text, ctx = document) {
  const el = $q(id, ctx);
  if (el) el.textContent = text;
}

/**
 * Add event listener to element by ID.
 *
 * @param {string} id - Element ID
 * @param {string} event - Event name (e.g., 'click', 'change')
 * @param {Function} handler - Event handler function
 * @param {HTMLElement} [ctx=document] - Context element
 */
function on(id, event, handler, ctx = document) {
  const el = (id instanceof HTMLElement || id instanceof EventTarget) ? id : $q(id, ctx);
  if (el) el.addEventListener(event, handler);
}

/**
 * Focus an element by ID.
 *
 * @param {string} id - Element ID
 * @param {HTMLElement} [ctx=document] - Context element
 */
function focusEl(id, ctx = document) {
  const el = $q(id, ctx);
  if (el) el.focus();
}

/**
 * Set attribute value.
 *
 * @param {string} id - Element ID
 * @param {string} attr - Attribute name
 * @param {string|null} value - Attribute value (or null to remove)
 * @param {HTMLElement} [ctx=document] - Context element
 */
function setAttr(id, attr, value, ctx = document) {
  const el = $q(id, ctx);
  if (!el) return;
  if (value === null) {
    el.removeAttribute(attr);
  } else {
    el.setAttribute(attr, value);
  }
}

/**
 * Set data attribute.
 *
 * @param {string} id - Element ID
 * @param {string} key - Data attribute key (without 'data-' prefix)
 * @param {*} value - Data value
 * @param {HTMLElement} [ctx=document] - Context element
 */
function setData(id, key, value, ctx = document) {
  const el = $q(id, ctx);
  if (el) el.dataset[key] = value;
}

/**
 * Open a modal by ID.
 * Shows element and adds 'visible' class if it exists.
 *
 * @param {string} id - Modal element ID
 * @param {HTMLElement} [ctx=document] - Context element
 */
function openModal(id, ctx = document) {
  const modal = $q(id, ctx);
  if (!modal) return;
  // Use flex for .modal-overlay so the inner box stays centered
  modal.style.display = modal.classList.contains('modal-overlay') ? 'flex' : 'block';
  if (modal.classList) modal.classList.add('visible');
  if (typeof window.updateModalOpenState === 'function') window.updateModalOpenState();
  else window._modalOpen = true;
}

window.updateModalOpenState = function updateModalOpenState() {
  window._modalOpen = Array.from(document.querySelectorAll('.modal-overlay, .map-modal-overlay'))
    .some((modal) => {
      const style = window.getComputedStyle(modal);
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
  return window._modalOpen;
};

/**
 * downloadCSV(filename, csvString)
 * Create and trigger a UTF-8 BOM CSV download.
 *
 * @param {string} filename  - e.g. 'IGS-inventory-2026-06-06.csv'
 * @param {string} csvString - Complete CSV text (headers + rows already joined)
 */
function downloadCSV(filename, csvString) {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob(['\uFEFF' + csvString], { type: 'text/csv;charset=utf-8;' })),
    download: filename
  });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * IGSBarcode — shared forgiving barcode/UPC matching helper.
 * Stored barcode values stay untouched; matching uses generated variants.
 */
window.IGSBarcode = window.IGSBarcode || (function () {
  function compact(value) {
    return String(value == null ? '' : value).trim().replace(/[\s-]+/g, '');
  }

  function digits(value) {
    return compact(value).replace(/\D/g, '');
  }

  function expandUpcE(raw) {
    const d = digits(raw);
    if (!/^[01]\d{6}\d$/.test(d)) return '';
    const N = d[0];
    const body = d.slice(1, 7);
    const C = d[7];
    const mode = Number(body[5]);
    let middle;
    if (mode <= 2) middle = body[0] + body[1] + mode + '0000' + body[2] + body[3] + body[4];
    else if (mode === 3) middle = body[0] + body[1] + body[2] + '00000' + body[3] + body[4];
    else if (mode === 4) middle = body[0] + body[1] + body[2] + body[3] + '00000' + body[4];
    else middle = body[0] + body[1] + body[2] + body[3] + body[4] + '0000' + body[5];
    return N + middle + C;
  }

  function variants(value) {
    const raw = compact(value);
    if (!raw) return [];
    const out = new Set([raw.toLowerCase()]);
    const d = digits(raw);
    if (d) {
      const noLeadingZeros = d.replace(/^0+/, '') || '0';
      out.add(d);
      out.add(noLeadingZeros);
      if (d.length > 8) out.add(d.slice(0, -1));
      if (noLeadingZeros.length > 8) out.add(noLeadingZeros.slice(0, -1));
      if (d.length === 8) {
        const upcA = expandUpcE(d);
        if (upcA) {
          out.add(upcA);
          out.add(upcA.replace(/^0+/, '') || '0');
          if (upcA.length === 12) out.add('0' + upcA);
        }
      }
      if (d.length === 12) out.add('0' + d);
      if (d.length === 13 && d.startsWith('0')) out.add(d.slice(1));
      if (d.length > 12) out.add(d.slice(-12));
      if (d.length > 13) out.add(d.slice(-13));
    }
    return Array.from(out).filter(Boolean);
  }

  function canonical(value) {
    const v = variants(value);
    const d = v.find(x => /^\d+$/.test(x) && x !== '0');
    return d || v[0] || '';
  }

  function matches(a, b) {
    const av = variants(a);
    if (!av.length) return false;
    const bv = new Set(variants(b));
    return av.some(v => bv.has(v));
  }

  function indexMap(items, fields = ['barcode', 'sku']) {
    const map = new Map();
    (items || []).forEach(item => {
      fields.forEach(field => {
        variants(item?.[field]).forEach(v => {
          if (!map.has(v)) map.set(v, item);
        });
      });
    });
    return map;
  }

  return { canonical, compact, digits, expandUpcE, indexMap, matches, variants };
})();

// Shared by desktop inventory and the phone item view.
function itemImageUrl(item) {
  const direct = item?.imageUrl || item?.image_url;
  if (direct) return direct;
  if (item?.imagePath || item?.image_path) {
    const version = item.imageUpdatedAt || item.image_updated_at || item.updatedAt || item.updated_at || '';
    return `/api/items/${encodeURIComponent(item.id)}/image?v=${encodeURIComponent(version)}`;
  }
  return '';
}
