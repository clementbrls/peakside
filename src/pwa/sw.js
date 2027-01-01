// Service worker (offline play). NOT bundled by Vite: tools/pwa-plugin.mjs copies it to dist/sw.js at build time, next
// to files.json: the list ([path, revision]) of every file of the build (code, styles, fonts, icons, real terrains).
//
// This script is the same from one version of the game to the next: a new version is only a new files.json. Updating
// through the browser's own worker replacement cost about 3 seconds (Chrome waits before fetching the script, then
// before activating it); reading a list and the few files that changed takes a fraction of that.
//   - refresh(): reads files.json, downloads what is missing (content checked against its revision), and only then
//     makes the new list the current one: a cut in the middle leaves the previous version whole. Runs when a page
//     opens and when a page asks ('check', src/pwa/pwa.js), which then decides when to reload.
//   - fetch: same-origin GETs of listed files come from the cache (network if missing); any navigation in scope gets
//     the cached index.html. Everything else (PeerJS server, WebRTC) goes straight to the network.
//   - files of replaced versions stay one day: a game still running keeps its lazy chunks.
const CACHE = 'peakside-precache';
const SCOPE = new URL(self.registration.scope).pathname; // e.g. '/peakside/'
const CURRENT = `${SCOPE}__current`; // cache entry: the files.json being served
const STALE = `${SCOPE}__stale`;     // cache entry: {key: time it was replaced}
const KEEP_MS = 24 * 3600e3;
const key = (path, rev) => `${SCOPE}${path}?__rev=${rev}`;
const keyOf = (req) => { const u = new URL(req.url); return u.pathname + u.search; };

const readJson = async (cache, k) => { const r = await cache.match(k); return r ? r.json() : null; };
const writeJson = (cache, k, v) => cache.put(k, new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } }));

let revs = null; // promise of the current Map(path -> revision); empty before the first install
function current() {
  if (!revs) revs = caches.open(CACHE).then((c) => readJson(c, CURRENT)).then((l) => new Map(l ? l.files : []));
  revs.catch(() => { revs = null; });
  return revs;
}

async function download(cache, path, rev) {
  const res = await fetch(`${SCOPE}${path}`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const body = await res.arrayBuffer();
  const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  const hex = Array.from(sha.subarray(0, 6), (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== rev) throw new Error(`${path}: not the announced version`); // deployment in progress: next time
  await cache.put(key(path, rev), new Response(body, { headers: { 'content-type': res.headers.get('content-type') || '' } }));
}

async function doRefresh() {
  const res = await fetch(`${SCOPE}files.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`files.json: HTTP ${res.status}`);
  const list = await res.json();
  const cache = await caches.open(CACHE);
  const keys = (await cache.keys()).map(keyOf);
  const have = new Set(keys);
  const queue = list.files.filter(([p, r]) => !have.has(key(p, r)));
  // a few downloads at a time; any failure stops here (retried at the next check, keeping what was stored)
  let next = 0;
  const worker = async () => { while (next < queue.length) await download(cache, ...queue[next++]); };
  await Promise.all(Array.from({ length: 6 }, worker));
  const cur = await readJson(cache, CURRENT);
  if (cur?.build === list.build) return;
  await writeJson(cache, CURRENT, list);
  revs = Promise.resolve(new Map(list.files));
  // replaced files: dated now, deleted by the first update after their day is over
  const keep = new Set([CURRENT, STALE, ...list.files.map(([p, r]) => key(p, r))]);
  const before = (await readJson(cache, STALE)) || {}, stale = {}, now = Date.now();
  for (const k of keys) {
    if (keep.has(k)) continue;
    const since = before[k] ?? now;
    if (now - since > KEEP_MS) await cache.delete(k); else stale[k] = since;
  }
  await writeJson(cache, STALE, stale);
}
let running = null; // one refresh at a time, shared by the pages that ask
function refresh() {
  if (!running) running = doRefresh().finally(() => { running = null; });
  return running;
}

self.addEventListener('install', (e) => e.waitUntil(refresh()));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
  else if (e.data === 'check' && e.ports[0]) {
    // answers the paths of the version now served, updated or not (offline)
    e.waitUntil(refresh().catch(() => {}).then(current).then((m) => e.ports[0].postMessage([...m.keys()])));
  }
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  let path = decodeURIComponent(url.pathname.slice(SCOPE.length));
  if (path === 'files.json' || path === 'sw.js') return;
  const nav = req.mode === 'navigate';
  if (nav) path = 'index.html';
  const answer = (async () => {
    const rev = (await current()).get(path);
    // not listed: maybe a chunk of a replaced version, asked by a game started before the update
    const hit = rev ? await caches.match(key(path, rev), { cacheName: CACHE })
      : path.startsWith('assets/') ? await caches.match(`${SCOPE}${path}`, { cacheName: CACHE, ignoreSearch: true }) : null;
    return hit || fetch(req);
  })();
  e.respondWith(answer);
  // the page being opened is served first; the look for a new version starts without waiting for its code
  if (nav) e.waitUntil(answer.then(refresh).catch(() => {}));
});
