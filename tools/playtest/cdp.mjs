// Peakside playtest — real browser plumbing: Vite dev server + headless Chrome + a minimal Chrome DevTools Protocol
// client (tools/playtest). Node built-ins only (spawn, fetch, global WebSocket), no dependency.
//
//   import { startSession } from './cdp.mjs';
//   const s = await startSession();          // { base, chrome }
//   await s.chrome.navigate(s.base + '/');
//   const v = await s.chrome.ev('1 + 1');    // Runtime.evaluate (awaits promises, returns the value)
//   await s.close();                         // (also done on exit / error / Ctrl-C)
//
// Every process started here (vite, chrome and its children) is tracked and killed on exit, on an uncaught error and
// on SIGINT/SIGTERM (taskkill /T /F on Windows, so the whole tree goes). Env: CHROME_PATH.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ processes
const children = [];
const tmpDirs = [];
function track(p) { children.push(p); return p; }

/** kills every process started here (whole trees) and removes the temp profiles */
export function killAll() {
  for (const p of children) {
    if (!p.pid) continue;
    try {
      if (process.platform === 'win32') execSync(`taskkill /PID ${p.pid} /T /F`, { stdio: 'ignore' });
      else process.kill(-p.pid, 'SIGKILL');
    } catch { /* already gone */ }
    try { p.kill('SIGKILL'); } catch { /* already gone */ }
  }
  children.length = 0;
  for (const d of tmpDirs.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* locked: the OS temp cleanup gets it */ } }
}
process.on('exit', killAll);
process.on('SIGINT', () => { killAll(); process.exit(130); });
process.on('SIGTERM', () => { killAll(); process.exit(143); });
process.on('uncaughtException', (e) => { console.error(e); killAll(); process.exit(2); });
process.on('unhandledRejection', (e) => { console.error(e); killAll(); process.exit(2); });

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});

export function chromePath() {
  const c = [process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
  const p = c.find((x) => x && fs.existsSync(x));
  if (!p) throw new Error('no Chrome/Edge found: set CHROME_PATH');
  return p;
}

/** Vite dev server on a free port. @returns {Promise<{port:number, base:string}>} */
export async function startVite() {
  const port = await freePort();
  track(spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: ROOT, stdio: 'ignore' }));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/')).ok) return { port, base }; } catch { /* not yet */ }
    await sleep(300);
  }
  throw new Error('vite did not start');
}

/**
 * One headless Chrome (own temp profile, WebGL through SwiftShader) with one tab and a CDP client.
 * @returns {Promise<{ev:Function, send:Function, navigate:Function, errors:string[], logs:string[], close:Function}>}
 *   ev(expr): Runtime.evaluate (awaitPromise, returnByValue), throws on a page exception;
 *   errors: page exceptions and console.error lines (WebGL noise filtered); logs: every console line (capped).
 */
export async function launchChrome(opts = {}) {
  const port = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peakside-playtest-'));
  tmpDirs.push(dir);
  track(spawn(chromePath(), ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--window-size=1280,720',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--no-first-run',
    '--no-default-browser-check', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' }));
  let page;
  for (let i = 0; i < 80 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'); } catch { /* not yet */ }
    if (!page) await sleep(300);
  }
  if (!page) throw new Error('Chrome did not start');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const pend = new Map(), errors = [], logs = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); return; }
    if (d.method === 'Runtime.exceptionThrown') {
      errors.push('exception: ' + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).split('\n')[0].slice(0, 200));
    } else if (d.method === 'Runtime.consoleAPICalled') {
      const txt = d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200);
      if (logs.length < 500) logs.push(`[${d.params.type}] ${txt}`);
      if (d.params.type === 'error' && !/WebGL|GPU stall|ReadPixels|Failed to load resource/i.test(txt)) errors.push('console.error: ' + txt);
      if (opts.verbose) console.log(`  [page ${d.params.type}] ${txt}`);
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pend.set(i, (d) => (d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 600));
    return r.result.value;
  };
  const navigate = async (url) => { await send('Page.navigate', { url }); await sleep(800); };
  return { ev, send, navigate, errors, logs, close() { try { ws.close(); } catch { /* */ } } };
}

/** Vite + Chrome together. @returns {Promise<{base:string, chrome:object, close:Function}>} */
export async function startSession(opts = {}) {
  try {
    const { base } = await startVite();
    const chrome = await launchChrome(opts);
    return { base, chrome, async close() { chrome.close(); killAll(); } };
  } catch (e) { killAll(); throw e; }
}
