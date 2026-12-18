// Frame pacer check (node): how many frames per second the main loop runs (src/core/power.js FramePacer) on 60, 120
// and 144 Hz displays, playing / paused / paused behind a modal / window not focused.
//   node tools/pacer-check.mjs
import { FramePacer, setPower } from '../src/core/power.js';

function run(hz, { paused = false, hold = false, focus = true, input = false, seconds = 10 } = {}) {
  let t = 0;
  const doc = { hasFocus: () => focus };
  const pacer = new FramePacer({ win: null, doc, now: () => t });
  const game = { clock: { paused: paused || hold, hold }, camera: { position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } } };
  let ran = 0;
  const iv = 1000 / hz;
  for (let i = 0; i < hz * seconds; i++) {
    t = i * iv + (Math.random() - 0.5) * 0.6; // rAF timestamp jitter
    if (input) pacer.poke();
    if (pacer.shouldRun(t, game)) ran++;
  }
  return +(ran / seconds).toFixed(1);
}

const rows = [];
for (const hz of [60, 120, 144]) {
  rows.push({
    display: `${hz} Hz`,
    playing: run(hz),
    pausedInput: run(hz, { paused: true, input: true }),
    pausedIdle: run(hz, { paused: true }),
    modal: run(hz, { hold: true }),
    unfocused: run(hz, { focus: false }),
  });
}
console.table(rows);
let fail = 0;
for (const r of rows) {
  if (Math.abs(r.playing - 60) > 1.5) { fail++; console.log('FAIL playing', r); }
  if (Math.abs(r.pausedInput - 60) > 1.5) { fail++; console.log('FAIL paused with input', r); }
  if (r.pausedIdle > 21 || r.modal > 9 || r.unfocused > 31) { fail++; console.log('FAIL idle rates', r); }
}
// battery saver: 30 fps cap, half idle rates
setPower({ saver: 'on' });
const sv = { display: '120 Hz saver', playing: run(120), pausedInput: run(120, { paused: true, input: true }), pausedIdle: run(120, { paused: true }), modal: run(120, { hold: true }), unfocused: run(120, { focus: false }) };
console.table([sv]);
if (Math.abs(sv.playing - 30) > 1 || Math.abs(sv.pausedIdle - 10) > 1 || Math.abs(sv.modal - 4) > 1 || sv.unfocused > 31) { fail++; console.log('FAIL saver', sv); }
setPower({ saver: 'auto' });
console.log(fail ? `${fail} FAIL` : 'PASS');
process.exitCode = fail ? 1 : 0;
