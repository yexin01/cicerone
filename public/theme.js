// Runs before first paint (external file so the CSP needs no 'unsafe-inline' for scripts).
// Mirrors src/components/ui/theme.ts: the `theme` key holds "light" or "dark"; absent means system.
(function () {
  var stored = null;
  try {
    stored = localStorage.getItem('theme');
  } catch (e) {
    // storage blocked: follow the system
  }
  var dark = stored === 'dark' || (stored !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#101318' : '#f6f4ef');
})();
