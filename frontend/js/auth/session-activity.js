/* Keeps authenticated sessions alive only from real foreground user activity. */
(function () {
  'use strict';
  const WARNING_MS = 30000;
  const SEND_THROTTLE_MS = 10000;
  let timeoutMs = 5 * 60000;
  let lastActivityAt = Date.now();
  let lastSentAt = 0;
  let trailingTimer = null;
  let warningVisible = false;
  let signingOut = false;

  function loginUrl() {
    const phone = window.location.pathname === '/phone.html' || new URLSearchParams(window.location.search).has('phone');
    return phone ? '/login.html?phone=1' : '/login.html';
  }

  async function signOut(reason) {
    if (signingOut) return;
    signingOut = true;
    clearTimeout(trailingTimer);
    trailingTimer = null;
    try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'include', cache: 'no-store' }); } catch (_) {} finally { window.IGSApi?.clearCsrfToken?.(); }
    const url = new URL(loginUrl(), window.location.origin);
    if (reason) url.searchParams.set('reason', reason);
    window.location.replace(url.pathname + url.search);
  }

  function ensureWarning() {
    let overlay = document.getElementById('session-timeout-warning');
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'session-timeout-warning';
    overlay.className = 'session-warning';
    overlay.hidden = true;
    overlay.innerHTML = `<div class="session-warning__dialog" role="alertdialog" aria-modal="true" aria-labelledby="session-warning-title">
      <h2 id="session-warning-title">Still working?</h2>
      <p>You will be signed out after <strong id="session-warning-seconds">30</strong> seconds of inactivity.</p>
      <button id="session-stay-signed-in" type="button">Stay signed in</button>
    </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#session-stay-signed-in').addEventListener('click', () => recordActivity(true));
    return overlay;
  }

  function showWarning(remainingMs) {
    const overlay = ensureWarning();
    overlay.hidden = false;
    warningVisible = true;
    overlay.querySelector('#session-warning-seconds').textContent = String(Math.max(1, Math.ceil(remainingMs / 1000)));
  }

  function hideWarning() {
    const overlay = document.getElementById('session-timeout-warning');
    if (overlay) overlay.hidden = true;
    warningVisible = false;
  }

  async function sendActivity() {
    lastSentAt = Date.now();
    try {
      const res = await fetch('/api/auth/activity', { method: 'POST', credentials: 'include', cache: 'no-store' });
      if (res.status === 401) return signOut('expired');
      if (!res.ok) return;
      const json = await res.json();
      const minutes = Number(json.idleTimeoutMinutes);
      if (Number.isFinite(minutes)) timeoutMs = minutes * 60000;
    } catch (_) {}
  }

  function recordActivity(force = false) {
    if (signingOut || document.hidden) return;
    const forceSend = force === true;
    lastActivityAt = Date.now();
    if (warningVisible) hideWarning();
    const wait = SEND_THROTTLE_MS - (Date.now() - lastSentAt);
    if (forceSend || wait <= 0) {
      clearTimeout(trailingTimer);
      trailingTimer = null;
      sendActivity();
    } else if (!trailingTimer) {
      trailingTimer = setTimeout(() => { trailingTimer = null; sendActivity(); }, wait);
    }
  }

  function tick() {
    if (signingOut) return;
    const remaining = timeoutMs - (Date.now() - lastActivityAt);
    if (remaining <= 0) return signOut('idle');
    if (remaining <= WARNING_MS) showWarning(remaining);
    else if (warningVisible) hideWarning();
  }

  Promise.resolve(window.IGSAuth?.ready).then(authenticated => {
    if (!authenticated || window.IGSAuth?.disableAuth) return;
    const minutes = Number(window.IGSAuth.idleTimeoutMinutes);
    if (Number.isFinite(minutes)) timeoutMs = minutes * 60000;
    const serverLastActivity = Number(window.IGSAuth.lastActivityAt);
    if (Number.isFinite(serverLastActivity) && serverLastActivity > 0) lastActivityAt = serverLastActivity;
    ['pointerdown', 'keydown', 'touchstart', 'wheel', 'input'].forEach(type =>
      document.addEventListener(type, recordActivity, { capture: true, passive: true }));
    window.addEventListener('igs-user-activity', () => recordActivity());
    setInterval(tick, 1000);
    tick();
  });

  window.IGSSessionActivity = { record: () => recordActivity(true), signOut };
})();
