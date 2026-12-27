/**
 * ui.js — DOM rendering and UI helpers
 * IGS Inventory App
 */

/**
 * showConfirm({ title, message, onConfirm, okLabel, container })
 * Canonical confirm dialog. Works with any #confirm-overlay in scope.
 * Pass `container` for module-scoped overlays, or omit to use document.
 *
 * @param {string}   [title='Are you sure?']
 * @param {string}   [message='']
 * @param {function} onConfirm
 * @param {string}   [okLabel]          - overrides the OK button label
 * @param {Element}  [container=document] - scoped root for querySelector
 */
function showConfirm({ title = 'Are you sure?', message = '', onConfirm, okLabel, container: root } = {}) {
  const q    = (sel) => (root || document).querySelector(sel);
  const ov   = q('#confirm-overlay');
  if (!ov) return;
  const titleEl = q('#confirm-title');
  const msgEl   = q('#confirm-message') || q('#confirm-body');
  const okBtn   = q('#confirm-ok');
  if (titleEl) titleEl.textContent = title;
  if (msgEl)   msgEl.textContent   = message;
  if (okBtn && okLabel) okBtn.textContent = okLabel;
  ov.style.display = 'flex';
  if (okBtn) okBtn._handler = onConfirm;
  window.updateModalOpenState?.();
}
window.showConfirm = showConfirm;

/**
 * closeConfirm([container])
 * Hides the confirm overlay. Pass the same root as showConfirm if scoped.
 *
 * @param {Element} [container=document]
 */
function closeConfirm(root) {
  const q    = (sel) => (root || document).querySelector(sel);
  const ov   = q('#confirm-overlay');
  const okBtn = q('#confirm-ok');
  if (ov)    ov.style.display = 'none';
  if (okBtn) okBtn._handler   = null;
  window.updateModalOpenState?.();
}

/**
 * Shows a toast notification.
 */
function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent   = message;
  toast.className     = `toast ${type}`;
  toast.style.display = 'block';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

/**
 * Server status badge — injected into the navbar.
 */
function ensureSyncBadge() {
  if (document.getElementById('sync-status-badge')) return;
  const badge = document.createElement('div');
  badge.id        = 'sync-status-badge';
  badge.className = 'sync-badge sync-badge--offline';
  badge.title     = 'Local server status';
  badge.textContent = '\u25cf Ready';
  const nav = document.querySelector('.navbar-inner') ||
              document.querySelector('.navbar') ||
              document.querySelector('header');
  if (nav) nav.appendChild(badge);
}

/**
 * Escapes HTML to prevent XSS.
 */
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// For contexts that must preserve zero and escape both kinds of quotes.
function escapeHtmlQuoted(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/** Shorthand alias used across page modules. */
const esc = escHtml;

/**
 * fmtDate(iso, time)
 * Format an ISO date string for display.
 *   fmtDate('2026-04-17')        → '04/17/2026'
 *   fmtDate('2026-04-17T...', true) → '04/17/2026 8:06 AM'
 *
 * @param {string}  iso   - ISO date or datetime string
 * @param {boolean} [time=false] - include time component
 */
function fmtDate(iso, time = false) {
  if (!iso) return '\u2014';
  const d = time ? new Date(iso) : new Date(iso + (iso.includes('T') ? '' : 'T00:00:00'));
  const datePart = d.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' });
  if (!time) return datePart;
  return datePart + ' ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

/**
 * fmtDateShort(iso)
 * Format a date as a short US date string, e.g. 'Jun 6, 2026'.
 * Returns '—' for empty values and falls back to the original input if invalid.
 *
 * @param {string} iso
 * @returns {string}
 */
function fmtDateShort(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso + (iso.includes('T') ? '' : 'T00:00:00'));
  return isNaN(d) ? iso : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * fmtCurrency(value)
 * Format a numeric value as a USD currency string.
 * Returns '—' for null/undefined/NaN values.
 *
 * @param {number|string|null} value
 * @returns {string}  e.g. '$12.50'  or  '—'
 */
function fmtCurrency(value) {
  const n = parseFloat(value);
  return isNaN(n) ? '\u2014' : '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * buildPaginationBar(barEl, infoEl, list, page, perPage, onPageChange)
 * Renders a reusable pagination bar into the given element.
 * Used across reports, activity, dashboard, and any paginated table.
 *
 * @param {HTMLElement}  barEl        - The container element for the page buttons
 * @param {HTMLElement|null} infoEl   - Optional element to receive "Showing X–Y of Z" text
 * @param {Array}        list         - The full (filtered) array being paginated
 * @param {number}       page         - Current page (1-based)
 * @param {number}       perPage      - Items per page
 * @param {function}     onPageChange - Called with new page number when a button is clicked
 */
function buildPaginationBar(barEl, infoEl, list, page, perPage, onPageChange) {
  if (!barEl) return;
  const total      = list.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  if (infoEl) {
    const start = (page - 1) * perPage;
    const end   = Math.min(start + perPage, total);
    infoEl.textContent = total ? `Showing ${start + 1}\u2013${end} of ${total} record${total !== 1 ? 's' : ''}` : '';
  }
  if (totalPages <= 1) { barEl.style.display = 'none'; return; }
  barEl.style.display = 'flex';
  const delta = 2;
  const pages = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || (p >= page - delta && p <= page + delta)) pages.push(p);
    else if (pages[pages.length - 1] !== '\u2026') pages.push('\u2026');
  }
  barEl.innerHTML =
    `<button class="inv-page-btn" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>\u2039 Prev</button>` +
    pages.map(p => p === '\u2026'
      ? `<span class="inv-page-btn" style="cursor:default">\u2026</span>`
      : `<button class="inv-page-btn ${p === page ? 'active' : ''}" data-page="${p}">${p}</button>`
    ).join('') +
    `<button class="inv-page-btn" data-page="${page + 1}" ${page === totalPages ? 'disabled' : ''}>Next \u203a</button>`;
  barEl.querySelectorAll('.inv-page-btn[data-page]').forEach(btn =>
    btn.addEventListener('click', () => onPageChange(Number(btn.dataset.page)))
  );
}

/**
 * showConfirmModal(title, message, onConfirm, onCancel)
 * Self-contained confirm modal — builds its own DOM, appends to body.
 * No pre-existing overlay required. Use when there is no #confirm-overlay in scope
 * (e.g. settings page, standalone panels).
 *
 * @param {string}   title
 * @param {string}   message
 * @param {function} onConfirm
 * @param {function} [onCancel]
 */
function showConfirmModal(title, message, onConfirm, onCancel = null) {
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.innerHTML = `
    <div class="modal" style="max-width:480px;width:100%">
      <div class="modal-header">
        <h3 class="modal-title">${title}</h3>
        <button class="modal-close" aria-label="Close">&times;</button>
      </div>
      <div class="modal-body" style="padding:16px 20px;line-height:1.5;color:var(--color-text);white-space:pre-wrap;word-wrap:break-word">${message}</div>
      <div style="padding:12px 20px;border-top:1px solid var(--color-border);display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-secondary" style="font-size:13px;padding:7px 14px">Cancel</button>
        <button class="btn btn-primary" style="font-size:13px;padding:7px 14px">Confirm</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const cleanup    = () => modal.remove();
  const cancelAct  = () => { cleanup(); if (onCancel) onCancel(); };
  const confirmAct = () => { cleanup(); if (onConfirm) onConfirm(); };
  modal.querySelector('.modal-close').addEventListener('click', cancelAct);
  modal.querySelector('.btn.btn-secondary').addEventListener('click', cancelAct);
  modal.querySelector('.btn.btn-primary').addEventListener('click', confirmAct);
  modal.addEventListener('click', e => { if (e.target === modal) cancelAct(); });
}

/**
 * confirmModalAsync(title, message) → Promise<boolean>
 * Promise wrapper around showConfirmModal.
 * Resolves true on confirm, false on cancel/close.
 */
function confirmModalAsync(title, message) {
  return new Promise(resolve =>
    showConfirmModal(title, message, () => resolve(true), () => resolve(false))
  );
}

// Inject badge as soon as DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', ensureSyncBadge);
} else {
  ensureSyncBadge();
}
