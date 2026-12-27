/* Apply the device preference before the first paint, including before login. */
(function () {
  const key = 'igs.appearance';
  const valid = value => ['light', 'dark', 'system'].includes(value);
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let mode = 'system';
  try {
    const saved = localStorage.getItem(key);
    if (valid(saved)) mode = saved;
  } catch (_) {}
  function apply() {
    const dark = mode === 'dark' || (mode === 'system' && media.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    window.dispatchEvent(new CustomEvent('igs-theme-change', { detail: { mode, dark } }));
  }
  window.IGSTheme = {
    getMode: () => mode,
    setMode(value) {
      if (!valid(value)) return;
      mode = value;
      try { localStorage.setItem(key, mode); } catch (_) {}
      apply();
    },
  };
  media.addEventListener('change', () => { if (mode === 'system') apply(); });
  window.addEventListener('storage', event => {
    if (event.key === key) { mode = valid(event.newValue) ? event.newValue : 'system'; apply(); }
  });
  apply();
})();
