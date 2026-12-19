// Installable web app, playable offline: registers the service worker (production builds only, see src/pwa/sw.js),
// and tells the menu what it can show: "available offline", an update waiting, the install prompt, online / offline.
const listeners = new Set();
const st = {
  offlineReady: false,  // an active worker holds every file: the game starts without a network
  updateReady: false,   // a newer version is downloaded and waits (applyUpdate() switches to it)
  canInstall: false,    // the browser offers its install prompt (Chromium; iOS: see iosInstallHint)
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
};
let reg = null;
let installEvt = null;
let reloading = false;

const emit = () => { for (const f of listeners) f(st); };
/** subscribe to state changes; returns the unsubscribe function */
export function onPwaChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function pwaState() { return st; }

/** running as an installed app (home screen / desktop window) */
export function isStandalone() {
  return (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
}
/** iPhone / iPad Safari: no install prompt, the player adds the game from the Share menu */
export function iosInstallHint() {
  if (isStandalone()) return false;
  const ua = navigator.userAgent || '';
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && 'serviceWorker' in navigator;
}

/**
 * iPhone / iPad outside the installed app: Safari erases a site's storage (saves included) after 7 days without a
 * visit. The game shows a one-time hint (ui/storageHint.js): install it, or export the game.
 */
export function iosStorageAtRisk() {
  if (typeof navigator === 'undefined' || isStandalone()) return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

let persistAsked = false;
/**
 * Asks the browser to keep our storage (saves + cached game) instead of evicting it under pressure. Called at the
 * first autosave of the page (main.js) and when the installed app starts; once per page. Chromium and Safari answer
 * silently, Firefox may ask the player.
 */
export function requestPersistence() {
  if (persistAsked) return;
  persistAsked = true;
  const s = typeof navigator !== 'undefined' ? navigator.storage : null;
  if (!s || typeof s.persist !== 'function') return;
  Promise.resolve(typeof s.persisted === 'function' ? s.persisted() : false)
    .then((already) => (already ? true : s.persist()))
    .catch(() => {});
}

export async function promptInstall() {
  if (!installEvt) return false;
  const e = installEvt;
  installEvt = null;
  st.canInstall = false;
  emit();
  await e.prompt();
  const choice = await e.userChoice.catch(() => null);
  return choice?.outcome === 'accepted';
}

/** switch to the waiting version now (reloads the page) */
export function applyUpdate() {
  const w = reg?.waiting;
  if (!w) return;
  w.postMessage('skipWaiting');
}

function watchWaiting(r) {
  const mark = () => { if (r.waiting && navigator.serviceWorker.controller) { st.updateReady = true; emit(); } };
  const track = (w) => w?.addEventListener('statechange', () => {
    if (w.state === 'installed') mark();
    if (w.state === 'activated' && !st.offlineReady) { st.offlineReady = true; emit(); }
  });
  mark();
  track(r.installing); // the first install may already be running when register() resolves
  r.addEventListener('updatefound', () => track(r.installing));
}

export function initPwa() {
  if (typeof window === 'undefined') return;
  window.addEventListener('online', () => { st.online = true; emit(); });
  window.addEventListener('offline', () => { st.online = false; emit(); });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; st.canInstall = true; emit(); });
  window.addEventListener('appinstalled', () => { installEvt = null; st.canInstall = false; emit(); });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // a waiting version took over (applyUpdate): reload once onto it. The first install also claims the page,
    // with no reload needed then (nothing changed under it).
    if (st.updateReady && !reloading) { reloading = true; location.reload(); }
  });
  navigator.serviceWorker.register('./sw.js').then((r) => {
    reg = r;
    watchWaiting(r);
    if (r.active) { st.offlineReady = true; emit(); }
    // installed app: ask the browser to keep our storage (saves + cached game) instead of evicting it
    if (isStandalone()) requestPersistence();
    // long sessions: look for a new version every hour
    setInterval(() => r.update().catch(() => {}), 3600e3);
  }).catch((e) => console.warn('service worker', e));
}
