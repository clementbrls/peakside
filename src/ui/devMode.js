// Developer mode flag (tiny on purpose: the heavy panel in ./devPanel.js is only imported when the mode is on).
// Persisted in localStorage `peakside.dev` ('1' / '0'). The URL `?dev` turns it on (and remembers it), `?dev=0` turns it off.
export const DEV_KEY = 'peakside.dev';
/** hotkeys that show / hide the panel while the mode is on: F9, Ctrl+Shift+D */
export function isDevHotkey(e) {
  if (e.key === 'F9') return true;
  return !!(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'D' || e.key === 'd' || e.code === 'KeyD'));
}

let urlChecked = false;

export function isDevEnabled() {
  try {
    if (!urlChecked) {
      urlChecked = true;
      if (typeof location !== 'undefined') {
        const q = new URLSearchParams(location.search);
        if (q.has('dev')) {
          const v = q.get('dev');
          localStorage.setItem(DEV_KEY, v === '0' || v === 'false' || v === 'off' ? '0' : '1');
        }
      }
    }
    return localStorage.getItem(DEV_KEY) === '1';
  } catch (e) { return false; }
}

export function setDevEnabled(on) {
  try { localStorage.setItem(DEV_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
}
