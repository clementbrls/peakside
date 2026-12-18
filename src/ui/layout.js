// Compact layout (phones): a narrow screen (portrait phone) OR a short one (landscape phone). style.css uses the same
// query (`@media (max-width: 760px), (max-height: 500px)`); JS uses it for the choices CSS cannot make (the toolbar's
// "More" sheet, panels collapsed by default, drawer placement).
export const COMPACT_MQ = '(max-width: 760px), (max-height: 500px)';

const mq = typeof matchMedia === 'function' ? matchMedia(COMPACT_MQ) : null;

/** phone-sized screen (either orientation) */
export function isCompact() { return !!mq?.matches; }

/** call fn(compact) when the screen switches between compact and wide (rotation, window resize); returns off() */
export function onCompactChange(fn) {
  if (!mq) return () => {};
  const h = () => fn(mq.matches);
  mq.addEventListener('change', h);
  return () => mq.removeEventListener('change', h);
}
