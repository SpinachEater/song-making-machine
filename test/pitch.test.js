// Pitch tracking and note finding on 14 realistic test singers (men, women, a child, a deep
// bass through a phone mic, an echoey room, breathy and creaky voices, a singer drifting flat).
// Run: node test/pitch.test.js        Thresholds guard against regressions.
const E = require('../src/engine.js');
const V = require('./voice.js');
const SG = require('./singers.js');

let fail = 0;
const pct = (x) => (100 * x).toFixed(1) + '%';
const sum = { rpa: 0, octave: 0, vr: 0 };
let worst = 1, edits = 0, total = 0, fsum = 0;
console.log('singer'.padEnd(28), 'pitch right  octave slips  voice found   notes (F, edits)');
for (let i = 0; i < SG.SINGERS.length; i++) {
  const v = SG.take(i);
  const frames = E.trackPitch(v.samples, v.sr);
  const r = V.scoreFrames(v, frames);
  const notes = E.framesToNotes(frames, { cleanup: 'natural' }).notes;
  const nr = V.scoreNotes(v.notes, notes);
  for (const k of Object.keys(sum)) sum[k] += r[k] / SG.SINGERS.length;
  worst = Math.min(worst, r.rpa);
  edits += nr.edits; total += v.notes.length; fsum += nr.f / SG.SINGERS.length;
  console.log(v.label.padEnd(28), pct(r.rpa).padStart(11), pct(r.octave).padStart(13), pct(r.vr).padStart(12), `   ${(100 * nr.f).toFixed(0)}, ${nr.edits}`);
}
console.log('AVERAGE'.padEnd(28), pct(sum.rpa).padStart(11), pct(sum.octave).padStart(13), pct(sum.vr).padStart(12), `   ${(100 * fsum).toFixed(1)}, ${edits} of ${total} notes`);
const checks = [
  ['Pitch right on 95% of voiced frames on average', sum.rpa >= 0.95],
  ['Every singer above 85%', worst >= 0.85],
  ['Octave slips under 1%', sum.octave < 0.01],
  ['Voice found on 95% of voiced frames', sum.vr >= 0.95],
  ['Notes: F-measure at least 94 with Natural clean-up', fsum >= 0.94],
  ['Notes: at most 15 edits across all singers', edits <= 15],
];
for (const [label, ok] of checks) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); }
console.log(fail ? `\n${fail} failed` : '\nAll passed');
process.exit(fail ? 1 : 0);
