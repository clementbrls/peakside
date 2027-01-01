// Service worker (offline play). NOT bundled by Vite: tools/pwa-plugin.mjs copies it to dist/sw.js at build time
// and replaces the two placeholders below with the build id and the precache list ([path, revision] of every file
// in dist/: code, styles, fonts, icons and all the real-terrain files).
//   - install: downloads every file not already cached at its revision (an update only fetches what changed);
//     the new worker then WAITS, so a running game never loses its lazy chunks under it; it takes over on the next
//     launch, or at once when the menu's "Update" button posts 'skipWaiting'.
//   - fetch: same-origin GETs of precached files are served from the cache (network if missing); any navigation
//     in scope gets the cached index.html. Everything else (PeerJS server, WebRTC) goes straight to the network.
const BUILD = "3cfea83c7fa5";
const PRECACHE = /** @type {[string, string][]} */ ([["THIRD_PARTY_LICENSES.txt","b9aeaab880e1"],["assets/bundler-Bw8N6Eas.js","4033358c41e3"],["assets/devPanel-DYFPbfN8.js","bcb7114bd11a"],["assets/index-DZeQtnfk.js","c13d7ce8611c"],["assets/index-DfDWDLMg.css","94f867085de6"],["assets/nunito-cyrillic-400-normal-xAOo5cBP.woff2","e44e669faccf"],["assets/nunito-cyrillic-600-normal-DJGQ2h05.woff2","e61eb97bb541"],["assets/nunito-cyrillic-700-normal-DP36NgGt.woff2","8fcefcc97082"],["assets/nunito-cyrillic-800-normal-D3igD7Kl.woff2","d80292de3776"],["assets/nunito-cyrillic-900-normal-CWPcV0_V.woff2","50f32003ea66"],["assets/nunito-cyrillic-ext-400-normal-CuPM9foi.woff2","20d73ae7142f"],["assets/nunito-cyrillic-ext-600-normal-CWPPjBOD.woff2","d53e9851637c"],["assets/nunito-cyrillic-ext-700-normal-BuR0mlCG.woff2","5936f6acf42c"],["assets/nunito-cyrillic-ext-800-normal-B-cvGohL.woff2","796cf7bd0e64"],["assets/nunito-cyrillic-ext-900-normal-BLeVovcl.woff2","f5e6b53540d2"],["assets/nunito-latin-400-normal-r8SDr6Up.woff2","a5906e15ceb6"],["assets/nunito-latin-600-normal-Br8yIETf.woff2","45f437de32ff"],["assets/nunito-latin-700-normal-Dort48En.woff2","fa89300b9bbb"],["assets/nunito-latin-800-normal-Dz8SOQK_.woff2","2363d3ed0372"],["assets/nunito-latin-900-normal-BVB1fGs6.woff2","9ca32f5d8334"],["assets/nunito-latin-ext-400-normal-i-8OOpdj.woff2","67250a41de21"],["assets/nunito-latin-ext-600-normal-Dd9Zuxh1.woff2","a7ba5f4fa4cb"],["assets/nunito-latin-ext-700-normal-BWeMsAzO.woff2","0a4e4a02e13c"],["assets/nunito-latin-ext-800-normal-CtU8tJOV.woff2","39f54b55b835"],["assets/nunito-latin-ext-900-normal-Dllsvgjo.woff2","f7e97aafcd3a"],["assets/nunito-vietnamese-400-normal-BHkVbP3T.woff2","2a755616268a"],["assets/nunito-vietnamese-600-normal-BY8O6Cug.woff2","cf95b95d712b"],["assets/nunito-vietnamese-700-normal-Ch8EUCfz.woff2","0e29c28c9a44"],["assets/nunito-vietnamese-800-normal-D_CZYdm9.woff2","fac6740eb7a0"],["assets/nunito-vietnamese-900-normal-D6LWQAy_.woff2","97f0651f7260"],["assets/start-DtFrJoDz.js","0bc1cc43b355"],["domains/alpedhuez-2.json","3c6a3b986b8d"],["domains/ax3domaines-2.json","0029977c34be"],["domains/courchevel-2.json","ffba6e387fc9"],["domains/grandvalira-2.json","bddcfab02c9e"],["domains/laplagne-2.json","80b070dcbed7"],["domains/lesarcs-2.json","a2b231cab363"],["domains/meribel-2.json","59c253149350"],["domains/saintlary-2.json","3327830ee89a"],["domains/tignes-2.json","cebe98587950"],["domains/valdisere-2.json","95e941fa176a"],["domains/valthorens-2.json","0fdc3fe76fbe"],["domains/verbier-2.json","a6229b90965b"],["domains/zermatt-2.json","9fff7dfb1f36"],["favicon.svg","55e75b6dd8ef"],["icons/apple-touch-icon.png","4bd8ba757344"],["icons/icon-192.png","0f28d8aad87b"],["icons/icon-512.png","a833b6e497b5"],["icons/icon-maskable-512.png","ec123d60139c"],["index.html","650a4dd3e9df"],["logo.svg","55da7f359f8b"],["manifest.webmanifest","69904c6f2f39"],["terrain/r-alpedhuez-2.bin","e6df2002d757"],["terrain/r-alpedhuez.bin","4d2edaf3a1f2"],["terrain/r-ax3domaines-2.bin","335f89ad8813"],["terrain/r-ax3domaines.bin","f1f2b7c7d947"],["terrain/r-courchevel-2.bin","8491adfab44b"],["terrain/r-courchevel.bin","1a410cf03437"],["terrain/r-grandvalira-2.bin","1496676eb8e1"],["terrain/r-grandvalira.bin","0226a2de1016"],["terrain/r-laplagne-2.bin","a0ec5cc59c64"],["terrain/r-laplagne.bin","adf8b45bce9f"],["terrain/r-lesarcs-2.bin","f85b6ff48e89"],["terrain/r-lesarcs.bin","a9fe72bef312"],["terrain/r-meribel-2.bin","588c07b4933e"],["terrain/r-meribel.bin","8a2ed99cf477"],["terrain/r-saintlary-2.bin","b3c6a9211ae7"],["terrain/r-saintlary.bin","e88e5b62ff95"],["terrain/r-tignes-2.bin","4368b08d830e"],["terrain/r-tignes.bin","1664fab2c973"],["terrain/r-valdisere-2.bin","e0696fb637dc"],["terrain/r-valdisere.bin","d7a39b354c63"],["terrain/r-valthorens-2.bin","155cdc08ec8e"],["terrain/r-valthorens.bin","eba328c93582"],["terrain/r-verbier-2.bin","07f5d243ecb3"],["terrain/r-verbier.bin","eeff8c629034"],["terrain/r-zermatt-2.bin","757f1bb9ab8c"],["terrain/r-zermatt.bin","b0255c51c6fd"],["terrain/z01.bin","13528fbb4366"],["terrain/z02.bin","140335a67505"],["terrain/z03.bin","b3e3ce1404a1"],["terrain/z04.bin","3d9f177e03f1"],["terrain/z05.bin","78b62b48354f"],["terrain/z06.bin","78719aeea545"],["terrain/z07.bin","d86e433567ea"],["terrain/z08.bin","7d816d9821b9"],["terrain/z09.bin","140cc0c4f004"],["terrain/z10.bin","1c13ad8bf9ec"],["terrain/z11.bin","6900452ad0ee"],["terrain/z12.bin","1b123e1dcc90"],["terrain/z13.bin","72251adde0bf"],["terrain/z14.bin","fb4134c8a9c8"],["terrain/z15.bin","389babc1f147"],["terrain/z16.bin","305ec02d6cee"],["terrain/z17.bin","47f78b75436a"],["terrain/z18.bin","1ffc86ee8c12"],["terrain/z19.bin","67d818b13c6a"],["terrain/z20.bin","9d5fee1ef46b"],["terrain/z21.bin","fddf8e40fdec"],["terrain/z22.bin","f67aa0729646"],["terrain/z23.bin","d067dd89f7d0"],["terrain/z24.bin","60c2bf5e96b5"],["terrain/z25.bin","cc546a5098cb"],["terrain/z26.bin","17a6d3e1003f"],["terrain/z27.bin","d6283106af98"],["terrain/z28.bin","47472f2bd0d7"],["terrain/z29.bin","b3f28f287694"],["terrain/z30.bin","8f7b7c5fbc57"],["terrain/z31.bin","c17b26db96a7"],["terrain/z32.bin","bf2c3f7de217"],["terrain/z33.bin","dce9ca7bda74"],["terrain/z34.bin","1f6714ea70de"],["terrain/z35.bin","f882894f6e92"],["terrain/z36.bin","51ff6b35df5d"],["terrain/z37.bin","1c82b7e81e2a"],["terrain/z38.bin","0b6caaebb8a2"],["terrain/z39.bin","c6e80ed805fb"],["terrain/z40.bin","bf153f7168ed"],["terrain/z41.bin","c5a388961c24"],["terrain/z42.bin","364dd1c1aaa9"],["terrain/z43.bin","a85819929bea"],["terrain/z44.bin","eee23aa33343"],["terrain/z45.bin","38a39e8c01af"],["terrain/z46.bin","2bf0136ac605"],["terrain/z47.bin","570aa1e61b9d"],["terrain/z48.bin","fd1123dcff25"],["terrain/z49.bin","13aec3ab6626"],["terrain/z50.bin","e69ad3279aeb"]]);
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
