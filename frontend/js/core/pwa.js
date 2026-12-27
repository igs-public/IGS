(() => {
  'use strict';
  if (!window.isSecureContext) return;

  // A phone sent to sign in must continue to install the counting interface.
  const phone = location.pathname === '/phone.html' || new URLSearchParams(location.search).has('phone');
  if (!document.querySelector('link[rel="manifest"]')) {
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = phone ? '/phone.webmanifest' : '/app.webmanifest';
    document.head.append(link);
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
      let checked = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && Date.now() - checked > 3600000) {
          checked = Date.now();
          registration.update().catch(() => {});
        }
      });
    }).catch(error => console.warn('IGS worker unavailable', error));
  }

  const button = document.getElementById('install-igs');
  if (!button || window.matchMedia('(display-mode: standalone)').matches) return;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    button.textContent = phone ? 'Install IGS Phone' : 'Install IGS Inventory';
    button.hidden = false;
    button.onclick = () => {
      button.hidden = true;
      button.onclick = null;
      event.prompt().catch(error => console.warn('Install prompt unavailable', error));
    };
  });
  window.addEventListener('appinstalled', () => { button.hidden = true; });
})();
