// Deterministic math for terrain generation (pure, Node-compatible).
// A saved procedural game regenerates its terrain from the seed, so the generation path must give bit-identical
// results in every browser. IEEE 754 specifies + - * / and sqrt exactly (correctly rounded), and floor / abs / min /
// max / integer ops are exact; Math.sin / cos / exp / pow / log / atan2 / hypot are NOT (each engine has its own
// approximations). This module rebuilds the few transcendental functions the generator needs from exact operations
// only (range reduction + fixed polynomials), so they return the same bits everywhere.
// Rule for the generation path (src/world/procgen.js, dem.js, roads.js, glaciers.js): use these, never Math.sin & co.

const PI = 3.141592653589793;
const TWO_PI = 6.283185307179586;
const HALF_PI = 1.5707963267948966;
const LN2 = 0.6931471805599453;

export const DPI = PI;

/** sqrt(x^2 + z^2) (Math.hypot is not correctly rounded everywhere) */
export function dhypot(x, z) { return Math.sqrt(x * x + z * z); }

/** sine: range reduction to [-pi/2, pi/2] + odd Taylor polynomial to x^15 (|err| < 1e-12) */
export function dsin(x) {
  let r = x - Math.floor(x / TWO_PI + 0.5) * TWO_PI; // [-pi, pi]
  if (r > HALF_PI) r = PI - r; else if (r < -HALF_PI) r = -PI - r;
  const r2 = r * r;
  // Horner: r (1 - r2/3! (1 - r2/(4*5) (1 - r2/(6*7) (...))))
  let p = 1 - r2 / 210;            // 14*15
  p = 1 - (r2 / 156) * p;          // 12*13
  p = 1 - (r2 / 110) * p;          // 10*11
  p = 1 - (r2 / 72) * p;           // 8*9
  p = 1 - (r2 / 42) * p;           // 6*7
  p = 1 - (r2 / 20) * p;           // 4*5
  p = 1 - (r2 / 6) * p;            // 2*3
  return r * p;
}
export function dcos(x) { return dsin(x + HALF_PI); }

/** e^x: x = k ln2 + r, |r| <= ln2/2, Taylor to r^13, times 2^k (exact powers of two) */
export function dexp(x) {
  if (x < -700) return 0;
  if (x > 700) return Infinity;
  const k = Math.floor(x / LN2 + 0.5);
  const r = x - k * LN2;
  let p = 1 + r / 13;
  for (let i = 12; i >= 1; i--) p = 1 + (r / i) * p;
  let s = 1;
  if (k > 0) for (let i = 0; i < k; i++) s *= 2;
  else for (let i = 0; i < -k; i++) s *= 0.5;
  return p * s;
}

/** natural log (x > 0): x = m 2^e with m in [0.75, 1.5), log m = 2 atanh((m-1)/(m+1)) series */
export function dlog(x) {
  if (!(x > 0)) return -Infinity;
  let e = 0, m = x;
  while (m >= 1.5) { m *= 0.5; e++; }
  while (m < 0.75) { m *= 2; e--; }
  const t = (m - 1) / (m + 1), t2 = t * t;
  let p = 1 / 31;
  for (let k = 29; k >= 1; k -= 2) p = 1 / k + t2 * p;
  return 2 * t * p + e * LN2;
}

/** a^b for a > 0 */
export function dpow(a, b) {
  if (a <= 0) return 0;
  return dexp(b * dlog(a));
}

export const dclamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const dlerp = (a, b, t) => a + (b - a) * t;
export const dsmooth = (e0, e1, x) => { const t = dclamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
