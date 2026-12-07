// Minimal GeoTIFF reader for the Copernicus DEM GLO-30 COG tiles (first IFD, tiled, float32, deflate / LZW,
// predictor 1 / 2 / 3). Node only, used by tools/dem/build.mjs (offline asset build).
import fs from 'node:fs';
import zlib from 'node:zlib';

export function readTiff(file, { info = false } = {}) {
  const b = fs.readFileSync(file);
  const le = b.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const magic = u16(2);
  let ifd, big = false;
  if (magic === 43) { big = true; ifd = Number(le ? b.readBigUInt64LE(8) : b.readBigUInt64BE(8)); } else ifd = u32(4);
  const tags = {};
  const n = big ? Number(b.readBigUInt64LE(ifd)) : u16(ifd);
  const esz = big ? 20 : 12, base = ifd + (big ? 8 : 2);
  const TS = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8, 17: 8 };
  for (let k = 0; k < n; k++) {
    const e = base + k * esz, tag = u16(e), type = u16(e + 2);
    const cnt = big ? Number(b.readBigUInt64LE(e + 4)) : u32(e + 4);
    const sz = TS[type] * cnt, inl = big ? 8 : 4;
    const off = sz <= inl ? e + (big ? 12 : 8) : (big ? Number(b.readBigUInt64LE(e + 12)) : u32(e + 8));
    const vals = [];
    for (let i = 0; i < Math.min(cnt, 1 << 20); i++) {
      const o = off + i * TS[type];
      vals.push(type === 3 ? u16(o) : type === 4 ? u32(o) : type === 16 ? Number(b.readBigUInt64LE(o)) : type === 12 ? b.readDoubleLE(o) : type === 11 ? b.readFloatLE(o) : b[o]);
    }
    tags[tag] = type === 2 ? b.toString('latin1', off, off + cnt - 1) : vals;
  }
  const W = tags[256][0], H = tags[257][0], comp = tags[259][0], pred = tags[317]?.[0] ?? 1, bps = tags[258][0];
  const tw = tags[322][0], th = tags[323][0], offs = tags[324], cnts = tags[325];
  if (info) return { W, H, comp, pred, bps, tw, th, tiles: offs.length, scale: tags[33550], tie: tags[33922], nodata: tags[42113] };
  const out = new Float32Array(W * H);
  const tx = Math.ceil(W / tw);
  for (let t = 0; t < offs.length; t++) {
    let raw = b.subarray(offs[t], offs[t] + cnts[t]);
    if (comp === 8 || comp === 32946) raw = zlib.inflateSync(raw);
    else if (comp === 5) raw = lzw(raw);
    else if (comp !== 1) throw new Error('compression ' + comp);
    const px = tw * th;
    let f;
    if (pred === 3) {
      // floating point predictor: bytes are byte-plane separated (MSB first) with horizontal differencing per row
      const bytes = Uint8Array.from(raw), row = tw * 4;
      for (let y = 0; y < th; y++) for (let i = 1; i < row; i++) bytes[y * row + i] = (bytes[y * row + i] + bytes[y * row + i - 1]) & 255;
      f = new Float32Array(px); const dv = new DataView(f.buffer);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        const o = y * row;
        for (let k = 0; k < 4; k++) dv.setUint8((y * tw + x) * 4 + (3 - k), bytes[o + k * tw + x]); // planes MSB..LSB -> little endian
      }
    } else {
      f = new Float32Array(Uint8Array.from(raw).buffer, 0, px);
      if (pred === 2) for (let y = 0; y < th; y++) for (let x = 1; x < tw; x++) f[y * tw + x] += f[y * tw + x - 1];
    }
    const ox = (t % tx) * tw, oy = Math.floor(t / tx) * th;
    for (let y = 0; y < th && oy + y < H; y++) for (let x = 0; x < tw && ox + x < W; x++) out[(oy + y) * W + ox + x] = f[y * tw + x];
  }
  return { W, H, data: out, scale: tags[33550], tie: tags[33922] };
}

function lzw(src) {
  const out = []; let dict = [], bits = 9, pos = 0, prev = null;
  const reset = () => { dict = []; for (let i = 0; i < 256; i++) dict.push([i]); dict.push(null, null); bits = 9; };
  const read = () => { let v = 0; for (let i = 0; i < bits; i++) { const bp = pos + i; v = (v << 1) | ((src[bp >> 3] >> (7 - (bp & 7))) & 1); } pos += bits; return v; };
  reset();
  while (pos + bits <= src.length * 8) {
    const c = read();
    if (c === 257) break;
    if (c === 256) { reset(); prev = null; continue; }
    let e;
    if (c < dict.length && dict[c]) e = dict[c]; else e = prev.concat([prev[0]]);
    out.push(...e);
    if (prev) dict.push(prev.concat([e[0]]));
    prev = e;
    if (dict.length + 1 >= (1 << bits) && bits < 12) bits++;
  }
  return Buffer.from(out);
}

