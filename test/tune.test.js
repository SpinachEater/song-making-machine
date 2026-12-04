// Pitch correction and voice retuning. Run: node test/tune.test.js
// Uses the realistic test singer: corrects a take at each Clean up level, retunes the voice,
// then tracks the retuned voice again to check what a listener would hear.
const E = require('../src/engine.js');
const T = require('../src/tune.js');
const V = require('./voice.js');
const SG = require('./singers.js');

let fail = 0;
function check(label, ok, detail) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) * (x - m)))); };

function run(v, level, extra) {
  const frames = E.trackPitch(v.samples, v.sr);
  const found = E.framesToNotes(frames, { cleanup: level });
  const cor = T.correct(frames, found.notes, { ...T.settingsFor(level), ...(extra || {}) });
  const out = T.retune(v.samples, v.sr, frames, cor.shift);
  const heard = E.trackPitch(out, v.sr);
  // per note: how far the voice now sits from its target (median of the steady middle), and
  // how much it still moves around (vibrato and wobble), both in cents
  const notes = cor.notes.map((n) => {
    const len = n.i1 - n.i0 + 1, a = n.i0 + Math.floor(len * 0.25), b = n.i1 - Math.floor(len * 0.2);
    const before = [], after = [];
    for (let k = a; k <= b; k++) {
      if (frames[k].midi !== null) before.push(frames[k].midi);
      if (heard[k] && heard[k].midi !== null) after.push(heard[k].midi);
    }
    return {
      name: n.name, dur: n.dur, target: n.target,
      offBefore: Math.abs(median(before) - n.target) * 100, offAfter: Math.abs(median(after) - n.target) * 100,
      moveBefore: std(before) * 100, moveAfter: std(after) * 100,
    };
  });
  // how closely the retuned voice follows the corrected line
  const follow = [];
  for (let k = 0; k < frames.length && k < heard.length; k++) if (!isNaN(cor.pitch[k]) && heard[k].midi !== null) follow.push(Math.abs(heard[k].midi - cor.pitch[k]) * 100);
  return { frames, found, cor, out, heard, notes, follow: median(follow) };
}

// 1) Each level corrects more than the one before; Off leaves the voice untouched
const shaky = SG.take(6); // breathy, shaky, sung 25 cents off on average
const results = {};
for (const level of T.LEVELS) results[level] = run(shaky, level);
let same = true;
for (let i = 0; i < shaky.samples.length; i++) if (results.off.out[i] !== shaky.samples[i]) { same = false; break; }
check('Off: the voice is left exactly as sung', same);
const off = (lvl) => mean(results[lvl].notes.map((n) => n.offAfter));
const before = mean(results.off.notes.map((n) => n.offBefore));
check('Gentle brings notes closer to pitch', off('gentle') < before * 0.75, `${before.toFixed(1)} -> ${off('gentle').toFixed(1)} cents`);
check('Natural: notes within 5 cents on average', off('natural') < 5, `${off('natural').toFixed(1)} cents`);
check('Tight and Hard: notes within 3 cents', off('tight') < 3 && off('hard') < 3, `${off('tight').toFixed(1)}, ${off('hard').toFixed(1)} cents`);
check('Levels get stronger in order', off('gentle') > off('natural') && off('natural') >= off('tight') - 0.5, T.LEVELS.map((l) => `${l} ${off(l).toFixed(1)}`).join(', '));
for (const level of ['gentle', 'natural', 'tight', 'hard']) {
  check(`${level}: retuned voice follows the corrected line`, results[level].follow < 4, `median ${results[level].follow.toFixed(1)} cents`);
  const names = (notes) => notes.map((n) => n.name).join(' ');
  const again = E.framesToNotes(results[level].heard, { cleanup: level }).notes;
  check(`${level}: same notes heard after retuning`, names(again) === names(results[level].found.notes), names(again));
}

// 2) Vibrato: Natural keeps it, Hard irons it flat (the robotic effect)
const sop = SG.take(5); // soprano with wide vibrato
const nat = run(sop, 'natural'), hard = run(sop, 'hard');
const longNotes = (r) => r.notes.filter((n) => n.dur > 0.5);
const moveB = mean(longNotes(nat).map((n) => n.moveBefore)), moveN = mean(longNotes(nat).map((n) => n.moveAfter)), moveH = mean(longNotes(hard).map((n) => n.moveAfter));
check('Natural keeps the vibrato', moveN > moveB * 0.8, `movement ${moveB.toFixed(0)} -> ${moveN.toFixed(0)} cents`);
check('Hard irons the vibrato flat', moveH < moveB * 0.25, `movement ${moveB.toFixed(0)} -> ${moveH.toFixed(0)} cents`);

// 3) Retune speed: slow speeds leave the scoop into a note, instant speed removes it
const scoopy = V.sing(V.parse('C4 E4 G4 E4 C4').map((m) => ({ midi: m, beats: 2 })), { seed: 7, scoop: 1.5, scoopP: 1, vibrato: 0.1, intonation: 0.05, cons: 't', bpm: 90 });
const scoopAt = (r) => mean(r.cor.notes.map((n) => {
  const vals = [];
  for (let k = n.i0; k < n.i0 + 5; k++) if (r.heard[k] && r.heard[k].midi !== null) vals.push(r.heard[k].midi - n.target);
  return vals.length ? Math.min(...vals) * -100 : 0;
}));
const slow = run(scoopy, 'tight', { speed: 200, drift: 1 }), fast = run(scoopy, 'tight', { speed: 0, drift: 1 });
check('Slow retune speed keeps the scoop into each note', scoopAt(slow) > 40, `${scoopAt(slow).toFixed(0)} cents below at the start`);
check('Instant retune speed snaps straight onto the note', scoopAt(fast) < scoopAt(slow) * 0.5, `${scoopAt(fast).toFixed(0)} cents below at the start`);

// 4) Flex: small slips are left alone, big ones are fixed
const frames = [];
for (let k = 0; k < 200; k++) frames.push({ t: 0.015 + k * 0.01, midi: k < 100 ? 60.06 : 62.4, rms: 0.1 });
const notes = [
  { start: 0.01, dur: 1, midi: 60, tuning: 0, sung: 60.06, i0: 0, i1: 99, name: 'C4' },
  { start: 1.01, dur: 1, midi: 62, tuning: 0, sung: 62.4, i0: 100, i1: 199, name: 'D4' },
];
const flexed = T.correct(frames, notes, { ...T.settingsFor('natural'), flex: 15, drift: 0 });
check('Flex leaves a 6-cent slip mostly alone', Math.abs(flexed.notes[0].after) >= 4, `after ${flexed.notes[0].after} cents`);
check('Flex still fixes a 40-cent slip', Math.abs(flexed.notes[1].after) <= 6, `after ${flexed.notes[1].after} cents`);
const plain = T.correct(frames, notes, { ...T.settingsFor('natural'), flex: 0, drift: 0 });
check('Without flex both are fixed', Math.abs(plain.notes[0].after) <= 1 && Math.abs(plain.notes[1].after) <= 1);
const a440 = T.correct(frames, notes.map((n) => ({ ...n, tuning: -30 })), { ...T.settingsFor('natural'), reference: 'a440', flex: 0 });
check('A = 440 Hz reference tunes to concert pitch', Math.abs(a440.notes[0].target - 60) < 1e-9);

// 5) Big slides: a 7-semitone scoop is moved at most 2.5 semitones (big moves sound processed);
//    the hard tune steps it through the notes of the key instead, the robotic glide
const scoopFrames = [];
for (let k = 0; k < 120; k++) scoopFrames.push({ t: 0.015 + k * 0.01, midi: k < 15 ? 58 + (7 * k) / 15 : 65, rms: 0.1 });
const scoopNote = [{ start: 0.01, dur: 1.2, midi: 65, tuning: 0, sung: 65, i0: 0, i1: 119, name: 'F4' }];
const tightScoop = T.correct(scoopFrames, scoopNote, T.settingsFor('tight'));
const maxMove = Math.max(...Array.from(tightScoop.shift, Math.abs));
check('Tight moves a big scoop at most 2.5 semitones', maxMove <= 2.5 && maxMove > 1.5, `${maxMove.toFixed(2)} semitones`);
const hardScoop = T.correct(scoopFrames, scoopNote, { ...T.settingsFor('hard'), scale: [0, 2, 4, 5, 7, 9, 11] });
const steps = [];
for (let k = 0; k < 15; k++) if (Math.abs(scoopFrames[k].midi - 65) > 1.5) steps.push(hardScoop.pitch[k]);
const inC = steps.every((m) => Math.abs(m - Math.round(m)) < 1e-6 && [0, 2, 4, 5, 7, 9, 11].includes(Math.round(m) % 12));
check('Hard steps a big scoop through the notes of the key', steps.length >= 8 && inC && new Set(steps).size >= 3, [...new Set(steps)].join(' '));

// 6) WAV file
const w = T.wav(new Float32Array([0, 0.5, -0.5, 1]), 16000);
check('WAV header and samples', String.fromCharCode(...w.slice(0, 4)) === 'RIFF' && w.length === 44 + 8 && new DataView(w.buffer).getInt16(46, true) === 16384);

console.log(fail ? `\n${fail} failed` : '\nAll passed');
process.exit(fail ? 1 : 0);
