/**
 * footer.js — Shows the local app version in the footer.
 */

(async function () {
  if (!await window.IGSAuth.ready) return;
  const el = document.getElementById('app-footer');
  if (!el) return;

  await window.IGSBranding?.ready;
  let version = '';
  const render = () => {
    const brandName = window.IGSBranding?.get?.().displayName || 'IGS Inventory';
    el.textContent = version ? `${brandName} - Version ${version}` : brandName;
  };

  try {
    const res = await fetch('/api/health', { credentials: 'include', cache: 'no-store' });
    const json = await res.json();
    version = json.app_version || '';
    render();
  } catch {
    render();
  }
  window.addEventListener('igs-branding-change', render);
})();
