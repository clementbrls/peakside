// Service worker (offline play). NOT bundled by Vite: tools/pwa-plugin.mjs copies it to dist/sw.js at build time
// and replaces the two placeholders below with the build id and the precache list ([path, revision] of every file
// in dist/: code, styles, fonts, icons and all the real-terrain files).
//   - install: downloads every file not already cached at its revision (an update only fetches what changed);
//     the new worker then WAITS, so a running game never loses its lazy chunks under it; it takes over on the next
//     launch, or at once when the menu's "Update" button posts 'skipWaiting'.
//   - fetch: same-origin GETs of precached files are served from the cache (network if missing); any navigation
//     in scope gets the cached index.html. Everything else (PeerJS server, WebRTC) goes straight to the network.
const BUILD = '__PEAKSIDE_BUILD__';
const PRECACHE = /** @type {[string, string][]} */ (__PEAKSIDE_PRECACHE__);
const CACHE = 'peakside-precache';
const REV = new Map(PRECACHE);
const SCOPE = new URL(self.registration.scope).pathname; // e.g. '/peakside/'
const key = (path) => `${SCOPE}${path}?__rev=${REV.get(path)}`;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const queue = [];
    for (const [path] of PRECACHE) if (!(await cache.match(key(path)))) queue.push(path);
    // a few downloads at a time; any failure fails the install (retried on the next visit, keeping what was stored)
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const path = queue[next++];
        const res = await fetch(`${SCOPE}${path}`, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
        await cache.put(key(path), res);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keep = new Set(PRECACHE.map(([p]) => key(p)));
    const cache = await caches.open(CACHE);
    for (const req of await cache.keys()) {
      const u = new URL(req.url);
      if (!keep.has(u.pathname + u.search)) await cache.delete(req);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
  else if (e.data === 'build' && e.source) e.source.postMessage({ build: BUILD });
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  let path = decodeURIComponent(url.pathname.slice(SCOPE.length));
  if (req.mode === 'navigate') path = 'index.html';
  if (!REV.has(path)) return;
  e.respondWith((async () => {
    const hit = await caches.match(key(path), { cacheName: CACHE });
    return hit || fetch(req);
  })());
});
