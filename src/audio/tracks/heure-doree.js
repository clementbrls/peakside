// Peakside score track: "Heure Doree" (golden hour): warm, bittersweet synthwave for late afternoon.
// 100 BPM, Bb major with a borrowed Ebm6 (the melancholy chord) in the chorus. Lush chorused pads, a singing
// lead with scoops and wide vibrato, a lead/bell call-and-response bridge, big gated snare.
// Original material. Engine: ./synthwave-core.js.
import { chords, line, rest, makeTrack, INSTRUMENTS as INST, BEATS } from './synthwave-core.js';

const CH = chords({
  'Ebmaj9': ['Eb2', 'G3', 'Bb3', 'D4', 'F4'],
  'F6': ['F2', 'F3', 'A3', 'C4', 'D4'],
  'Dm9': ['D2', 'F3', 'A3', 'C4', 'E4'],
  'Gm9': ['G1', 'F3', 'A3', 'Bb3', 'D4'],
  'Cm9': ['C2', 'Eb3', 'G3', 'Bb3', 'D4'],
  'F7sus': ['F2', 'Eb3', 'F3', 'Bb3', 'C4'],
  'Bbmaj9': ['Bb1', 'D3', 'F3', 'A3', 'C4'],
  'F/A': ['A1', 'F3', 'A3', 'C4', 'F4'],
  'Ebm6': ['Eb2', 'Gb3', 'Bb3', 'C4', 'Eb4'],
  'Fsus4': ['F2', 'F3', 'Bb3', 'C4', 'F4'],
  'F': ['F2', 'F3', 'A3', 'C4', 'F4'],
});
const PA = ['Ebmaj9', 'F6', 'Dm9', 'Gm9', 'Ebmaj9', 'F6', 'Gm9', ['Cm9', 'F7sus']];
const PB = ['Gm9', 'Ebmaj9', 'Bbmaj9', 'F/A', 'Gm9', 'Ebmaj9', 'Ebm6', ['Fsus4', 'F']];
const PC = ['Gm9', 'Ebmaj9', 'Bbmaj9', 'F/A', 'Gm9', 'Ebmaj9', 'Cm9', 'F7sus'];
const PBR = ['Ebmaj9', 'F6', 'Dm9', 'Gm9', 'Ebmaj9', 'F6', 'Ebm6', 'F7sus'];

// Hook: a descending sigh G-F-D-Bb, answered by C-D-F rising; second phrase reaches Bb5.
const HOOK = line(`
  G5:6 F5:2 D5:4 Bb4:4 | C5:6 D5:2 F5:8 | F5:4 A5:4 G5:2 F5:2 D5:4 | D5:10 C5:2 Bb4:2 C5:2 |
  G5:6 F5:2 D5:4 Bb4:4 | C5:6 D5:2 F5:4 A5:4 | Bb5:6 A5:2 G5:4 F5:4 | Eb5:6 D5:2 C5:8`);
const HOOK2 = [...HOOK.slice(0, 6), ...line(`Bb5:6 C6:2 D6:4 C6:4 | G5:4 F5:2 Eb5:2 F5:8`)];
// Chorus: the sigh inverted (D-F-Bb rising), climbing to D6, then the Gb of the borrowed Ebm6.
const CHORUS = line(`
  D5:2 F5:2 Bb5:8 A5:2 G5:2 | G5:8 F5:4 D5:4 | F5:2 G5:2 A5:4 C6:4 Bb5:4 | A5:8 G5:2 F5:2 C5:4 |
  D5:2 F5:2 Bb5:8 A5:2 G5:2 | G5:6 Bb5:2 D6:8 | C6:6 Bb5:2 Gb5:8 | Bb5:8 A5:8`);
// Bridge: lead calls, bells answer.
const CALL = line(`Bb5:4 A5:2 G5:2 F5:4 D5:4 | Eb5:2 F5:2 G5:4 Bb5:8 | r:16 | r:16 | Bb5:4 C6:2 D6:2 C6:4 A5:4 | G5:2 A5:2 Bb5:4 D6:8 | r:16 | r:16`);
const ANSWER = line(`r:16 | r:16 | F5:2 A5:2 C6:4 A5:4 F5:4 | C6:8 A5:8 | r:16 | r:16 | Eb5:2 G5:2 Bb5:4 D6:4 C6:4 | C6:8 Bb5:4 A5:4`);
const BREAK_BELL = line(`G5:8 D5:8 | C5:8 F5:8 | A5:8 F5:8 | D5:16 | G5:8 Bb5:8 | A5:8 C6:8 | Bb5:8 Gb5:8 | F5:16`);
const INST_BELL = line(`
  r:8 D5:2 F5:2 G5:4 | r:8 C5:2 D5:2 F5:4 | r:8 E5:2 F5:2 A5:4 | r:8 Bb4:2 D5:2 F5:4 |
  r:8 D5:2 F5:2 G5:4 | r:8 C5:2 D5:2 F5:4 | r:8 Bb4:2 D5:2 F5:4 | r:8 C5:2 Eb5:2 F5:4`);
const CHIME = line(`r:8 D6:4 Bb5:4 | r:8 Bb5:4 G5:4 | r:8 C6:4 A5:4 | r:8 C6:4 F5:4 | r:8 D6:4 Bb5:4 | r:8 Bb5:4 G5:4 | r:8 C6:4 Bb5:4 | r:8 C6:4 A5:4`);
const OUTRO = line(`G5:6 F5:2 D5:4 Bb4:4 | C5:6 D5:2 F5:8 | F5:4 A5:4 G5:2 F5:2 D5:4 | D5:16 | r:16 | r:16 | r:16 | r:16`);

const KITS = {
  intro: { kick: 'X.........x.....', hat: '..o...o...o...o.' },
  A: { kick: 'X.....x.X.......', snare: '....X.......X...', hat: 'x.o.x.o.x.o.x.o.', shaker: '..-...-...-...-.' },
  B: { kick: 'X.....x.X.x.....', snare: '....X.......X...', clap: '....o.......o...', hat: 'x-o-x-o-x-o-x-o-' },
  soft: { kick: 'X.........x.....', rim: '....o.......o...', hat: '..o...o...o...o.' },
};

const B = { bars: 8, chords: PB, lead: CHORUS, double: -12, pad: 1.05, arp: { pat: 'skip', open: [0.6, 0.8] }, bass: 'pulse', drums: 'B', pump: 0.35, crash: true, fill: 'snare', loud: true };
const SECTIONS = {
  intro: { bars: 8, chords: PA, pad: 1, arp: { pat: 'updown', rate: 8, open: [0.15, 0.5] }, bass: 'long', bassFrom: 4, drums: 'intro', drumsFrom: 4, counter: [...rest(4), ...HOOK.slice(0, 4)], lp: [0.5, 1] },
  A: { bars: 8, chords: PA, lead: HOOK, pad: 0.9, arp: { pat: 'updown', open: [0.45, 0.6], lvl: 0.8 }, bass: 'drive', drums: 'A', pump: 0.3, crash: true, fill: 'toms' },
  B,
  inst: { bars: 8, chords: PA, counter: INST_BELL, pad: 1, arp: { pat: 'cascade', open: [0.6, 0.85], lvl: 1.05 }, bass: 'pulse', drums: 'A', pump: 0.3, fill: 'toms' },
  A2: { bars: 8, chords: PA, lead: HOOK2, pad: 0.9, arp: { pat: 'skip', open: [0.5, 0.7] }, bass: 'drive', drums: 'B', pump: 0.3, crash: true },
  B2: { ...B, fill: 'toms' },
  break: { bars: 8, chords: PBR, counter: BREAK_BELL, pad: 1.25, arp: { pat: 'up', rate: 8, open: [0.3, 0.4] }, bass: 'long', build: 4, lp: [0.7, 1] },
  C: { bars: 8, chords: PC, lead: CALL, counter: ANSWER, pad: 1, arp: { pat: 'pendulum', open: [0.55, 0.75] }, bass: 'pulse', drums: 'B', pump: 0.35, crash: true, fill: 'snare', loud: true },
  B3: { ...B, counter: CHIME, fill: 'toms' },
  outro: { bars: 8, chords: ['Ebmaj9', 'F6', 'Dm9', 'Gm9', 'Ebmaj9', 'F6', 'Ebmaj9', 'Bbmaj9'], lead: OUTRO, pad: 1, arp: { pat: 'updown', open: [0.55, 0.15] }, bass: 'drive', bassTo: 6, drums: 'A', drumsTo: 4, crash: true, lp: [1, 0.45] },
  drift: { bars: 8, chords: PBR, counter: BREAK_BELL, pad: 1.15, arp: { pat: 'up', rate: 8, open: [0.35, 0.45] }, bass: 'half', drums: 'soft', pump: 0.15 },
};

export const DEF = {
  title: 'Heure Dorée', key: 'Bb major', bpm: 100, outLevel: 0.586,
  chords: CH, sections: SECTIONS, kits: KITS,
  form: ['intro', 'A', 'B', 'inst', 'A2', 'B2', 'break', 'C', 'B3', 'outro'],
  loop: ['A', 'B', 'inst', 'A2', 'break', 'C', 'B3', 'drift'],
  calm: 'drift',
  lead: { waves: [['sawtooth', -6, 0.65], ['pulse', 6, 0.45], ['triangle', 0, 0.35, 0.5]], cut: 1100, track: 1.2, env: 1.5, peak: 0.105, vib: 18, vibDelay: 0.2, vibRate: 5.0, porta: 0.045, scoop: 45, sus: 0.82, attack: 0.014, decay: 0.4, release: 0.16 },
  padCut: 2400, padAttack: 0.18, tomBase: 180, gate: 1.1,
  levels: {},
  stings: {
    star: { notes: [['D5', 0], ['F5', 2], ['Bb5', 4], ['D6', 6]], chord: 'Ebmaj9' },
    mission: { notes: [['C6', 0], ['Bb5', 2]] },
    report: { chords: ['Ebmaj9', 'Ebm6', 'Bbmaj9'], notes: ['G5', 'Gb5', 'F5'] },
  },
};
export const MusicGenerator = makeTrack(DEF);
export const INSTRUMENTS = INST;
export const SKETCH = { stopAt: 0.15 + (60 / DEF.bpm) * BEATS * 35 + 2.0 };
export default MusicGenerator;
