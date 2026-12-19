// Audio cost profile. 'lite' (phones, low-core CPUs, battery saver) keeps the same notes and timing but
// builds a cheaper graph: no waveshaper oversampling, a shorter reverb tail. Desktop keeps the full graph.
import { getPower } from '../core/power.js';

let cached = null;
export function isLiteAudio() {
  if (cached == null) {
    let lite = false;
    try {
      const nav = globalThis.navigator || {};
      const coarse = globalThis.matchMedia?.('(pointer: coarse)')?.matches;
      lite = !!coarse || /Android|iPhone|iPad|Mobile/i.test(nav.userAgent || '')
        || (nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory || 8) <= 4;
    } catch (e) { /* ignore */ }
    cached = lite;
  }
  if (cached) return true;
  try { return !!getPower().saverOn; } catch (e) { return false; }
}
