// A fixed set of test singers and tunes, shared by the pitch and Clean up tests.
'use strict';
const V = require('./voice.js');
const P = V.parse;

const TUNES = {
  twinkle: { notes: P('C4 C4 G4 G4 A4 A4 G4 F4 F4 E4 E4 D4 D4 C4'), beats: [1, 1, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 1, 2] },
  ode: { notes: P('E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4 D4 D4'), beats: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5, 0.5, 2] },
  birthday: { notes: P('G3 G3 A3 G3 C4 B3 G3 G3 A3 G3 D4 C4'), beats: [0.75, 0.25, 1, 1, 1, 2, 0.75, 0.25, 1, 1, 1, 2] },
  leaps: { notes: P('D4 F#4 A4 D5 A4 F#4 E4 C#4 D4'), beats: [1, 1, 1, 2, 1, 1, 1, 1, 2] },
  octaves: { notes: P('C4 C5 B4 G4 A4 B4 C5 C4 A4 G4'), beats: [2, 2, 1, 0.5, 0.5, 1, 1, 2, 2, 2] }, // "Somewhere"-style leaps
  minor: { notes: P('A3 C4 E4 D4 C4 B3 C4 A3 G#3 A3'), beats: [1, 1, 1, 0.5, 0.5, 1, 1, 1, 1, 2] },
  run: { notes: P('C4 D4 E4 F4 G4 A4 B4 C5 B4 A4 G4 F4 E4 D4 C4'), beats: Array(15).fill(0.5) },
  repeats: { notes: P('E4 E4 E4 E4 E4 E4 E4 G4 C4 D4 E4'), beats: [1, 1, 2, 1, 1, 2, 1, 1, 1.5, 0.5, 4] }, // Jingle Bells
};

const tune = (name, shift = 0) => TUNES[name].notes.map((m, i) => ({ midi: m + shift, beats: TUNES[name].beats[i] }));

// [label, notes, singer options]
const SINGERS = [
  ['hum, man, quiet room', tune('twinkle', -12), { seed: 11, bpm: 92 }],
  ['hum, woman', tune('ode', 0), { seed: 12, formants: 1.17, bpm: 100 }],
  ['words, man, phone mic', tune('twinkle', -12), { seed: 13, vowels: 'aeiou', cons: 'tlsnkm', phone: 150, noise: 28, bpm: 96 }],
  ['words, woman, echoey room', tune('birthday', 5), { seed: 14, formants: 1.17, vowels: 'aiaeo', cons: 'hblt', reverb: 0.2, noise: 26, bpm: 90 }],
  ['deep bass hum, phone mic', tune('ode', -19), { seed: 15, phone: 200, noise: 30, bpm: 88 }],
  ['soprano, wide vibrato', tune('leaps', 7), { seed: 16, formants: 1.2, vowels: 'aaoe', cons: 'lm', vibrato: 0.6, bpm: 84 }],
  ['breathy and shaky', tune('minor', 0), { seed: 17, breath: 0.16, jitter: 0.012, shimmer: 0.09, noise: 22, intonation: 0.25, bpm: 96 }],
  ['fast run, joined notes', tune('run', -5), { seed: 18, legato: 0.7, bpm: 150, vowels: 'a', cons: 'l' }],
  ['octave leaps', tune('octaves', -7), { seed: 19, vowels: 'ou', cons: 'mws', bpm: 90 }],
  ['mains hum and noise', tune('repeats', -12), { seed: 20, hum50: 18, noise: 20, bpm: 120, vowels: 'e', cons: 'jlb' }],
  ['child', tune('twinkle', 12), { seed: 21, formants: 1.3, vowels: 'ia', cons: 'tl', bpm: 104 }],
  ['creaky ends and cracks', tune('minor', -12), { seed: 22, fryP: 0.8, crackP: 0.15, vowels: 'aoe', cons: 'mnl', bpm: 88 }],
  ['flat drifting singer', tune('ode', -5).concat(tune('ode', -5)), { seed: 23, drift: -0.7, intonation: 0.2, bpm: 110 }],
  ['sloppy scoops and sags', tune('birthday', 0), { seed: 24, scoop: 1.6, scoopP: 1, sag: 1.0, intonation: 0.3, bpm: 92, vowels: 'aou', cons: 'hm' }],
];

// Low voices: tunes at the very bottom of a man's range (a rock riff that walks down to B1, a
// bass line, the lowest notes of a choir bass) and a rough, creaky voice through a laptop mic,
// which is how a voice sounds when a tune sits low for it. Sung twice each, notes detached.
const twice = (base, steps, beats) => {
  const once = steps.map((s, i) => ({ midi: base + s, beats: beats[i] }));
  return once.concat(once);
};
const RIFF = [[0, 0, 3, 0, -2, -4, -5], [1.5, 0.5, 0.75, 0.75, 0.5, 2, 2]]; // E E G E D C B from E2
const LOW_SINGERS = [
  ['low riff, rough voice, laptop', twice(40, ...RIFF), { seed: 41, bpm: 120, vowels: 'o', cons: 'd', legato: 0, jitter: 0.02, shimmer: 0.15, breath: 0.1, fryP: 0.5, phone: 90, noise: 28 }],
  ['low riff, hummed, laptop', twice(40, ...RIFF), { seed: 42, bpm: 110, legato: 0, jitter: 0.012, shimmer: 0.1, breath: 0.08, phone: 100, noise: 28 }],
  ['low riff, "dun", echoey', twice(40, [0, 3, 5, 0, -2, -4, -5], [1, 1, 1, 1, 1, 1.5, 1.5]), { seed: 43, bpm: 130, vowels: 'u', cons: 'dn', legato: 0, jitter: 0.015, shimmer: 0.12, breath: 0.1, fryP: 0.3, phone: 80, noise: 25, reverb: 0.1 }],
  ['bass line from D2, "da"', twice(38, [0, 0, 5, 7, 5, 3, 0], [1, 1, 1, 1, 1, 1, 2]), { seed: 44, bpm: 100, vowels: 'a', cons: 'd', legato: 0, jitter: 0.01, phone: 70, noise: 30 }],
  ['lowest bass, G1 to C2', twice(31, [0, 2, 4, 5, 4, 2, 0], [1, 1, 1, 1, 1, 1, 2]), { seed: 45, bpm: 90, vowels: 'o', cons: 'h', legato: 0.3, jitter: 0.01, noise: 32 }],
];

// High voices: a soprano up to high C, a coloratura run up to F6, and the whistle register
// (C6 to G7: nearly a pure tone), with a leap up from the chest voice, breath and echo.
const HIGH_SINGERS = [
  ['soprano to high C, words', P('C5 E5 G5 C6 G5 E5 C5'), { seed: 51, formants: 1.25, vowels: 'aeo', cons: 'l', bpm: 100 }],
  ['coloratura run to F6', P('A5 C6 D6 E6 F6 E6 C6 A5').map((m) => ({ midi: m, beats: 0.75 })), { seed: 52, formants: 1.3, vowels: 'ai', cons: 'l', bpm: 110, vibrato: 0.4 }],
  ['whistle notes up to G7', P('C6 E6 G6 C7 E7 G7 E7 C7 G6 E6 C6'), { seed: 53, bpm: 130 }, 'whistle'],
  ['whistle, breathy, echoey', P('G6 C7 E7 G7 F#7 E7 C7'), { seed: 54, bpm: 120, breath: 0.12, noise: 30, reverb: 0.3, h2: 0.3 }, 'whistle'],
  ['leap from chest voice to G7', P('C4 G4 C5 G5 C6 G6 C7 G7 C4'), { seed: 55, bpm: 110, gap: 0, h2: 0.4, h3: 0.2 }, 'whistle'],
];

function take(i) {
  const [label, notes, o] = SINGERS[i];
  return { label, ...V.sing(notes, o) };
}
function takeLow(i) {
  const [label, notes, o] = LOW_SINGERS[i];
  return { label, ...V.sing(notes, o) };
}

function takeHigh(i) {
  const [label, notes, o, kind] = HIGH_SINGERS[i];
  return { label, ...(kind === 'whistle' ? V.whistle(notes, o) : V.sing(notes, o)) };
}

module.exports = { TUNES, tune, SINGERS, take, LOW_SINGERS, takeLow, HIGH_SINGERS, takeHigh };
