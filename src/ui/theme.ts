// ---------------------------------------------------------------------------
// Light/dark and sidebar state, applied before first paint.
//
// Loaded as a blocking classic script in <head>: a module would run after the
// first paint and flash the wrong theme, and extension pages may not carry
// inline scripts. localStorage rather than chrome.storage for the same reason:
// it is synchronous, and every extension page shares it.
// ---------------------------------------------------------------------------

(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');

  const apply = (): void => {
    // Until the user picks one, follow the system.
    const saved = localStorage.getItem('theme');
    const dark = saved ? saved === 'dark' : system.matches;
    root.dataset['theme'] = dark ? 'dark' : 'light';
    root.dataset['sidebar'] = localStorage.getItem('sidebar') === 'rail' ? 'rail' : 'full';
  };

  apply();
  system.addEventListener('change', apply);
  // Fires in the other open pages, so they switch together.
  addEventListener('storage', apply);
})();
