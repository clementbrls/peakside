// Developer mode flag (tiny on purpose: the heavy panel in ./devPanel.js is only imported when the mode is on).
// A cheat / test panel (money, time, snow...), so it is not a player setting: it is on only when the page URL has
// `?dev` (`?dev=0` / `false` / `off`: off), for this page load. A flag left in localStorage by older versions (when it
// was a Settings toggle) is cleared, so a player who once switched it on gets the normal game back.
export const DEV_KEY = 'peakside.dev';
/** hotkeys that show / hide the panel while the mode is on: F9, Ctrl+Shift+D */
export function isDevHotkey(e) {
  if (e.key === 'F9') return true;
  return !!(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'D' || e.key === 'd' || e.code === 'KeyD'));
}

let enabled = null; // null: the URL was not read yet

export function isDevEnabled() {
  if (enabled === null) {
    enabled = false;
    try {
      if (typeof location !== 'undefined') {
        const q = new URLSearchParams(location.search);
        if (q.has('dev')) { const v = q.get('dev'); enabled = !(v === '0' || v === 'false' || v === 'off'); }
      }
      if (typeof localStorage !== 'undefined') localStorage.removeItem(DEV_KEY); // old persisted toggle
    } catch (e) { /* ignore */ }
  }
  return enabled;
}

/** switches the mode for this page load only (the dev panel's own "off"; never persisted) */
export function setDevEnabled(on) {
  isDevEnabled();
  enabled = !!on;
}
