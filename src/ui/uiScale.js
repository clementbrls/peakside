// GUI scale (settings): the whole interface layer (#ui) is drawn with CSS `zoom: var(--ui-zoom)` (style.css), and its
// viewport units are divided by it so panels still fit the screen. Mouse / getBoundingClientRect coordinates are in
// screen px: code that places an element of #ui at such a position goes through uiPx() (screen px -> #ui CSS px).
// Stored in the settings (core/save.js getSettings().uiScale), applied at startup by main.js.

export const UI_SCALE_MIN = 0.7;
export const UI_SCALE_MAX = 1.3;
let zoom = 1;

/** clamps a GUI scale to the allowed range (1 when invalid) */
export function clampUiScale(v) {
  v = +v;
  return Number.isFinite(v) && v > 0 ? Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, Math.round(v * 100) / 100)) : 1;
}

/** applies the GUI scale to the page (live) */
export function applyUiScale(v) {
  zoom = clampUiScale(v);
  document.documentElement.style.setProperty('--ui-zoom', String(zoom));
}

/** current GUI scale */
export function uiZoom() { return zoom; }

/** screen px (clientX, getBoundingClientRect) -> CSS px inside #ui */
export function uiPx(v) { return v / zoom; }
