// Update check of the installable web app (src/pwa/): serves one build, then another, like GitHub Pages does (gzip,
// ETag, max-age 600) on a slowed-down line, and times in headless Chrome how long the new version takes to show.
//   npx vite build --outDir /tmp/v1 ; (change package.json's version) npx vite build --outDir /tmp/v2
//   node tools/pwa-check.mjs /tmp/v1 /tmp/v2 [--mbps 20] [--rtt 50] [--time]     (--time: only the timing)
// Checks: the title screen switches by itself, a running game is never reloaded (even from another tab) and switches
// once back at the menu, its saves stay, the game starts offline.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { launchChrome, killAll, sleep } from './playtest/cdp.mjs';

const args = process.argv.slice(2);
const num = (k, d) => (args.includes(k) ? +args[args.indexOf(k) + 1] : d);
const [V1, V2] = args.filter((a, i) => !a.startsWith('--') && !['--mbps', '--rtt'].includes(args[i - 1]));
const MBPS = num('--mbps', 20), RTT = num('--rtt', 50);
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2', webmanifest: 'application/manifest+json' };

let t0 = 0; // when the page was opened
let root = V1, slow = false, offline = false, lineFree = 0, sent = 0;
const files = new Map();
function file(p) {
  if (!files.has(p)) {
    const raw = fs.readFileSync(p), ext = p.split('.').pop();
    const gz = /^(html|js|css|json|svg|webmanifest|txt)$/.test(ext);
    files.set(p, { body: gz ? gzipSync(raw) : raw, gz, type: TYPES[ext] || 'application/octet-stream', etag: `"${createHash('md5').update(raw).digest('hex')}"` });
  }
  return files.get(p);
}
const server = http.createServer(async (req, res) => {
  if (offline) { req.socket.destroy(); return; }
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/peakside\//, '');
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const p = path.join(root, rel);
  if (slow && args.includes('--trace')) console.log(`  ${Math.round(performance.now() - t0)} ms  ${rel}${req.headers['if-none-match'] ? ' (revalidation)' : ''}`);
  if (slow) await sleep(RTT);
  if (!fs.existsSync(p)) { res.writeHead(404); res.end(); return; }
  const f = file(p);
  const head = { 'content-type': f.type, etag: f.etag, 'cache-control': 'max-age=600', ...(f.gz ? { 'content-encoding': 'gzip' } : {}) };
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); res.end(); return; }
  sent += f.body.length;
  if (slow) { // one shared line: each body waits for the ones before it
    const now = performance.now();
    lineFree = Math.max(now, lineFree) + (f.body.length * 8) / (MBPS * 1000);
    await sleep(lineFree - now);
  }
  res.writeHead(200, head); res.end(f.body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL0 = `http://127.0.0.1:${server.address().port}/peakside/`;

const chrome = await launchChrome();
const shown = () => chrome.ev("document.querySelector('.menu-version')?.textContent || ''").catch(() => '');
const until = async (f, what, ms = 15000) => {
  const s0 = performance.now();
  for (;;) {
    const v = await f();
    if (v) return performance.now() - s0;
    if (performance.now() - s0 > ms) throw new Error(`timeout: ${what}`);
    await sleep(20);
  }
};
const BTN = "document.querySelector('.menu-banner.update button')";
const workerReady = () => chrome.ev("navigator.serviceWorker.getRegistration().then((r) => !!(r && r.active && !r.installing && navigator.serviceWorker.controller))").catch(() => false);
let bad = 0;
const check = (ok, text) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`); if (!ok) bad++; };
async function fresh() { // version 1 installed from scratch
  root = V1; slow = false; offline = false;
  await chrome.send('Storage.clearDataForOrigin', { origin: new URL(URL0).origin, storageTypes: 'all' });
  await chrome.navigate(URL0);
  await until(workerReady, 'first install');
  await chrome.ev('sessionStorage.clear()'); // the page's guard against reloading twice in a row
  await chrome.navigate('about:blank');
  await sleep(300);
}
async function open() { chrome.send('Page.navigate', { url: URL0 }); }

try {
  await fresh();
  await open(); await until(shown, 'menu');
  const v1 = await shown();
  await chrome.navigate('about:blank');
  root = V2; slow = true; sent = 0;
  t0 = performance.now();
  await open();
  await until(async () => (await shown()) !== '', 'menu');
  console.log(`title screen: ${Math.round(performance.now() - t0)} ms (${await shown()})`);
  let clicked = false;
  await until(async () => {
    const v = await shown();
    if (v && v !== v1) return true;
    if (!clicked && await chrome.ev(`!!${BTN} && +getComputedStyle(${BTN}.parentNode).opacity > 0.5`).catch(() => false)) { // builds without the automatic switch
      console.log(`"Update" button: ${Math.round(performance.now() - t0)} ms`);
      clicked = true;
      await chrome.ev(`${BTN}.click()`).catch(() => {});
    }
    return false;
  }, 'new version');
  console.log(`new version on screen: ${Math.round(performance.now() - t0)} ms${clicked ? ' (after a click)' : ', by itself'}, ${Math.round(sent / 1024)} KB downloaded (${MBPS} Mb/s, ${RTT} ms)`);
  if (!args.includes('--time')) {
    // a game is running when the new version comes, brought by another tab
    await fresh();
    slow = true;
    await open(); await until(shown, 'menu');
    await until(async () => { await chrome.ev(`(window.__peakside || [...document.querySelectorAll('.menu-card .btn-primary')].pop()?.click(), 1)`); await sleep(300); return chrome.ev('!!window.__peakside'); }, 'game started');
    await chrome.ev('window.__mark = 1; window.__peakside.state.money = 123456');
    root = V2;
    const { targetId } = await chrome.send('Target.createTarget', { url: URL0 });
    const title2 = async () => { const r = await chrome.ev(`caches.open('peakside-precache').then((c) => c.match('/peakside/__current')).then((r) => r && r.json()).then((l) => l && l.build)`); return r === JSON.parse(fs.readFileSync(path.join(V2, 'files.json'))).build; };
    await until(title2, 'new version stored by the other tab');
    await sleep(2500);
    check(await chrome.ev('window.__mark === 1 && !!window.__peakside'), 'running game not reloaded while another tab updates');
    const chunk = fs.readdirSync(path.join(V1, 'assets')).find((f) => /^start-.*js$/.test(f) && !fs.existsSync(path.join(V2, 'assets', f)));
    check(!!chunk && await chrome.ev(`import('${URL0}assets/${chunk}').then(() => true, () => false)`), 'running game still finds the chunks of its version');
    await chrome.send('Target.closeTarget', { targetId });
    await chrome.ev("window.__peakside.events.emit('game:quit')").catch(() => {});
    const ms = await until(async () => { const v = await shown(); await chrome.ev(`${BTN}?.click()`).catch(() => {}); return v && v !== v1; }, 'new version at the menu');
    check(true, `back at the menu: new version after ${Math.round(ms)} ms`);
    check(await chrome.ev(`Object.values(localStorage).some((v) => v.includes('123456'))`), 'the game left is saved');
    check(await chrome.ev("!!document.querySelector('.menu-continue')"), '"Continue" offered');
    offline = true;
    await chrome.navigate('about:blank'); await open();
    await until(shown, 'offline menu');
    await chrome.ev("document.querySelector('.menu-continue').click()");
    await until(() => chrome.ev('!!window.__peakside'), 'offline game');
    check(await chrome.ev('window.__peakside.state.money === 123456'), 'offline: starts and loads the save');
    check(chrome.errors.length === 0, `no page error ${chrome.errors.join(' | ')}`);
  }
} catch (e) { console.error(e); bad++; }
killAll();
server.close();
process.exit(bad ? 1 : 0);
