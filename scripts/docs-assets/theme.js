// Light/dark switch of the documentation site: the only script on it, served from the site itself
// (CSP script-src 'self'). Without it the site follows the system setting and the button stays hidden.
// Loaded in <head> without defer, so a saved choice applies before the first paint (no flash).
(function () {
  var KEY = 'mydevil-deploy-theme';
  var root = document.documentElement;
  var dark = window.matchMedia('(prefers-color-scheme: dark)');

  function saved() {
    try {
      var v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' ? v : null;
    } catch (e) {
      return null; // storage blocked: the choice lasts until the next page
    }
  }
  function current() {
    return root.getAttribute('data-theme') || (dark.matches ? 'dark' : 'light');
  }

  var theme = saved();
  if (theme) root.setAttribute('data-theme', theme);

  document.addEventListener('DOMContentLoaded', function () {
    var button = document.querySelector('.theme-toggle');
    if (!button) return;
    function sync() {
      button.setAttribute('aria-pressed', String(current() === 'dark'));
    }
    button.addEventListener('click', function () {
      var next = current() === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try {
        localStorage.setItem(KEY, next);
      } catch (e) {
        /* not saved, still applied */
      }
      sync();
    });
    // With no saved choice the page keeps following the system setting.
    dark.addEventListener('change', sync);
    sync();
    button.hidden = false;
  });
})();
