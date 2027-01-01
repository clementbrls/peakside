// Installable web app, playable offline: registers the service worker (production builds only, see src/pwa/sw.js),
// and tells the menu what it can show: "available offline", an update waiting, the install prompt, online / offline.
const listeners = new Set();
const st = {
  offlineReady: false,  // an active worker holds every file: the game starts without a network
  updateReady: false,   // a newer version is downloaded: reloading the page shows it
  canInstall: false,    // the browser offers its install prompt (Chromium; iOS: see iosInstallHint)
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
};
let installEvt = null;
const RELOAD_KEY = 'peakside.updateReload';
let reloading = false;
let idle = () => false;   // may the page reload now? (see setIdleCheck)
let fromWorker = false;   // this page came from the worker (not from the network: first visit, forced reload)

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

/** main.js tells when the page may reload: on the title screen, never during a game, a form or a dialog */
export function setIdleCheck(fn) { idle = fn; }

/** switch to the new version now */
export function applyUpdate() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

/**
 * The player is on the title screen: switch to the new version if it is there, else look for one.
 * Called when the title screen opens and when a dialog over it closes.
 */
export function updateIfIdle() {
  if (!idle()) return;
  if (!st.updateReady) { check(); return; }
  // never twice in a row: if a reload did not bring the new version, the menu's "Update" button stays
  try {
    if (Date.now() - (+sessionStorage.getItem(RELOAD_KEY) || 0) < 20e3) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch (e) { return; }
  applyUpdate();
}

let checking = false;
let lastCheck = -Infinity;
/**
 * Asks the worker to fetch the new version if there is one (src/pwa/sw.js refresh). This page is outdated when the
 * files it was built from are not the ones served any more. Not during a game: nothing would be done with the answer.
 */
function check() {
  const w = navigator.serviceWorker?.controller;
  if (!import.meta.env.PROD || !fromWorker || !w || checking || !idle() || performance.now() - lastCheck < 2e3) return;
  checking = true;
  lastCheck = performance.now();
  const ch = new MessageChannel();
  ch.port1.onmessage = (e) => {
    checking = false;
    const served = new Set(e.data);
    if (!served.size) return;
    const base = new URL('./', location.href).href;
    const mine = [...document.querySelectorAll('script[src], link[rel="stylesheet"][href]')]
      .map((n) => n.src || n.href).filter((u) => u.startsWith(`${base}assets/`)).map((u) => u.slice(base.length));
    if (mine.every((p) => served.has(p))) return;
    st.updateReady = true;
    emit();
    updateIfIdle();
  };
  w.postMessage('check', [ch.port2]);
  setTimeout(() => { checking = false; }, 60e3); // the browser may stop the worker without an answer
}

/** first install: "playable offline" once the worker holds every file */
function watchInstall(r) {
  const track = (w) => w?.addEventListener('statechange', () => {
    if (w.state === 'activated' && !st.offlineReady) { st.offlineReady = true; emit(); }
    takeOver(r);
  });
  track(r.installing); // the first install may already be running when register() resolves
  r.addEventListener('updatefound', () => track(r.installing));
  takeOver(r);
}
/** the worker's own code changed (rare): it replaces the old one under the running pages, which need no reload */
function takeOver(r) { if (r.waiting && fromWorker) r.waiting.postMessage('skipWaiting'); }

export function initPwa() {
  if (typeof window === 'undefined') return;
  window.addEventListener('online', () => { st.online = true; emit(); });
  window.addEventListener('offline', () => { st.online = false; emit(); });
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; st.canInstall = true; emit(); });
  window.addEventListener('appinstalled', () => { installEvt = null; st.canInstall = false; emit(); });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  fromWorker = !!navigator.serviceWorker.controller; // first check: when the title screen opens (main.js)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); }); // back to the tab or the app
  setInterval(check, 3600e3);
  navigator.serviceWorker.register('./sw.js').then((r) => {
    watchInstall(r);
    if (r.active) { st.offlineReady = true; emit(); }
    // installed app: ask the browser to keep our storage (saves + cached game) instead of evicting it
    if (isStandalone()) requestPersistence();
  }).catch((e) => console.warn('service worker', e));
}
