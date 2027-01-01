// Vite plugin (build only): copies src/pwa/sw.js to dist/sw.js and writes dist/files.json, the list of every file in
// the output folder ([path, content hash]) with a build id. See src/pwa/sw.js and src/pwa/pwa.js.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const SW_SRC = new URL('../src/pwa/sw.js', import.meta.url);

function walk(dir, out = []) {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function pwaPlugin() {
  let outDir = '';
  return {
    name: 'peakside-pwa',
    apply: 'build',
    configResolved(cfg) { outDir = resolve(cfg.root, cfg.build.outDir); },
    closeBundle() {
      const files = walk(outDir)
        .map((f) => relative(outDir, f).split(sep).join('/'))
        // the worker itself, and the old .woff fonts (every browser with service workers reads the .woff2 ones)
        .filter((p) => p !== 'sw.js' && p !== 'files.json' && !p.endsWith('.woff'))
        .sort();
      const precache = files.map((p) => [p, createHash('sha256').update(readFileSync(join(outDir, p))).digest('hex').slice(0, 12)]);
      const build = createHash('sha256').update(JSON.stringify(precache)).digest('hex').slice(0, 12);
      writeFileSync(join(outDir, 'sw.js'), readFileSync(SW_SRC));
      writeFileSync(join(outDir, 'files.json'), JSON.stringify({ build, files: precache }));
      const kb = files.reduce((s, p) => s + readFileSync(join(outDir, p)).length, 0) / 1024;
      console.log(`[pwa] files.json: ${precache.length} files precached (${(kb / 1024).toFixed(1)} MB), build ${build}`);
    },
  };
}
