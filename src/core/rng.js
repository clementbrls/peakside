// Seeded randomness: mulberry32 PRNG, helpers and 2D simplex noise.

/** mulberry32 -> function returning floats in [0,1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** uniform float in [a,b) */
export function range(rng, a, b) {
  return a + (b - a) * rng();
}
/** integer in [a,b] inclusive */
export function int(rng, a, b) {
  return a + Math.floor(rng() * (b - a + 1));
}
export function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}
/** standard normal (Box-Muller) */
export function gaussian(rng, mean = 0, sd = 1) {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
/** lognormal with underlying normal(mu, sigma) */
export function lognormal(rng, mu = 0, sigma = 1) {
  return Math.exp(gaussian(rng, mu, sigma));
}

/**
 * Callable seeded RNG with helper methods:
 *   rng() -> [0,1);  rng.range(a,b); rng.int(a,b); rng.pick(arr); rng.gaussian(m,sd);
 *   rng.lognormal(mu,sigma); rng.chance(p)
 * It is a plain function, so it can be passed anywhere a `() => number` is expected.
 */
export function createRng(seed = 1) {
  const f = mulberry32(seed);
  const rng = () => f();
  rng.range = (a, b) => range(f, a, b);
  rng.int = (a, b) => int(f, a, b);
  rng.pick = (arr) => pick(f, arr);
  rng.gaussian = (m, sd) => gaussian(f, m, sd);
  rng.lognormal = (mu, s) => lognormal(f, mu, s);
  rng.chance = (p) => f() < p;
  return rng;
}

// ---------------------------------------------------------------- simplex 2D
const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;
const GRAD = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [0, 1], [0, -1],
];

/** Seeded 2D simplex noise. Returns function (x,y) -> [-1,1]. */
export function createSimplex(seed = 1) {
  const rnd = mulberry32(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  const permG = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
    permG[i] = perm[i] & 7;
  }
  return function noise2D(xin, yin) {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    const i1 = x0 > y0 ? 1 : 0;
    const j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n0 = 0, n1 = 0, n2 = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = GRAD[permG[ii + perm[jj]]];
      t0 *= t0;
      n0 = t0 * t0 * (g[0] * x0 + g[1] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = GRAD[permG[ii + i1 + perm[jj + j1]]];
      t1 *= t1;
      n1 = t1 * t1 * (g[0] * x1 + g[1] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = GRAD[permG[ii + 1 + perm[jj + 1]]];
      t2 *= t2;
      n2 = t2 * t2 * (g[0] * x2 + g[1] * y2);
    }
    return 70 * (n0 + n1 + n2);
  };
}

/** fractal Brownian motion over a simplex noise function. Output roughly [-1,1]. */
export function fbm(noise, x, y, octaves = 4, lacunarity = 2, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(x * freq, y * freq);
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

/** ridged multifractal, output [0,1] (ridges = 1). */
export function ridged(noise, x, y, octaves = 4, lacunarity = 2, gain = 0.5) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(noise(x * freq, y * freq));
    sum += amp * n * n;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return sum / norm;
}

// small math helpers shared by world code
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
