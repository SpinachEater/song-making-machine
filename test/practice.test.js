// Choir practice: live pitch detection and scoring, with synthetic singing.
//   node test/practice.test.js
const P = require('../src/practice.js');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------- Live detector: a voice-like tone, 2048 samples like the page's analyser ----------
for (const sr of [44100, 48000]) {
  const det = P.detector(sr);
  let worst = 0;
  for (let m = 40; m <= 84; m += 3) { // E2 .. C6: bass to soprano
    const f = 440 * Math.pow(2, (m + 0.13 - 69) / 12);
    const rand = rng(m);
    const buf = new Float32Array(2048);
    for (let i = 0; i < buf.length; i++) {
      const ph = (2 * Math.PI * f * i) / sr;
      buf[i] = 0.2 * (Math.sin(ph) + 0.5 * Math.sin(2 * ph) + 0.3 * Math.sin(3 * ph)) + 0.003 * (rand() * 2 - 1);
    }
    const r = det.detect(buf);
    const err = r.midi == null ? 99 : Math.abs(r.midi - (m + 0.13)) * 100;
    worst = Math.max(worst, err);
  }
  check(`detector at ${sr} Hz: within 3 cents from E2 to C6`, worst < 3, `worst ${worst.toFixed(2)} cents`);
  const quiet = det.detect(new Float32Array(2048).map(() => 0.00005 * (Math.random() * 2 - 1)));
  check(`detector at ${sr} Hz: silence is not a note`, quiet.midi == null);
}
{
  // Speed: 50 detections a second must take well under a second
  const det = P.detector(48000);
  const buf = new Float32Array(2048).map((_, i) => Math.sin((2 * Math.PI * 110 * i) / 48000));
  const t = Date.now();
  for (let i = 0; i < 500; i++) det.detect(buf);
  const ms = (Date.now() - t) / 500;
  check('detector is fast enough for live use', ms < 4, `${ms.toFixed(2)} ms per detection`);
}

// ---------- Scoring ----------
// A line of notes at 90 bpm; frames every 10 ms
const notes = [];
const pitches = [60, 62, 64, 65, 67, 67, 65, 64, 62, 60, 62, 64];
let t = 0;
pitches.forEach((m, i) => {
  const beats = i % 4 === 3 ? 2 : 1;
  notes.push({ midi: m, alts: [], start: t, dur: (beats * 60) / 90, beat: t * 1.5, beats, measure: Math.floor(i / 4) + 1 });
  t += (beats * 60) / 90;
});
function sing(o) {
  const rand = rng(o.seed || 3);
  const frames = [];
  for (let ft = 0; ft < t + 0.5; ft += 0.01) {
    let midi = null;
    notes.forEach((n, i) => {
      const s = n.start + (o.lateMs || 0) / 1000;
      const e = n.start + n.dur + (o.lateMs || 0) / 1000 - 0.04; // a small breath between notes
      if (ft >= s && ft < e) {
        if (o.skip && o.skip.includes(i)) return;
        const prog = ft / t;
        let m = n.midi + (o.cents || 0) / 100 + (o.drift || 0) * prog / 100 + (o.octave || 0);
        if (o.badBar && n.measure === o.badBar) m += 0.8;
        if (ft - s < 0.05) m -= 0.3; // scoop
        m += 0.15 * Math.sin(2 * Math.PI * 5.5 * ft) + 0.03 * (rand() * 2 - 1); // vibrato
        midi = m;
      }
    });
    frames.push({ t: ft, midi });
  }
  return frames;
}
function run(o) {
  const frames = sing(o);
  const res = notes.map((n, i) => P.scoreNote(n, frames, { k: 1, prev: notes[i - 1] }));
  return { res, sum: P.summarize(notes, res, { k: 1 }) };
}

{
  const { sum } = run({});
  check('good singing scores high', sum.overall >= 90 && sum.inTune >= 90 && sum.sung === 100, JSON.stringify({ o: sum.overall, p: sum.inTune, t: sum.onTime }));
  check('good singing: no hard bars', sum.hardest.length === 0);
}
{
  const { sum } = run({ octave: -12 });
  check('an octave lower still counts as in tune', sum.inTune >= 90, `${sum.inTune}%`);
}
{
  const { sum } = run({ cents: -40 });
  check('40 cents flat: in tune drops, tip says flat', sum.inTune < 75 && sum.tips.some((x) => x.kind === 'flat'), `${sum.inTune}%`);
}
{
  const { sum } = run({ lateMs: 200 });
  check('200 ms late: on time drops, tip says late', sum.onTime < 60 && sum.tips.some((x) => x.kind === 'late'), `${sum.onTime}%`);
}
{
  const { sum } = run({ lateMs: 40 });
  check('40 ms late is still on time', sum.onTime >= 90, `${sum.onTime}%`);
}
{
  const { sum } = run({ drift: -60 });
  check('sinking pitch over the song is spotted', sum.tips.some((x) => x.kind === 'drift-flat'), sum.tips.map((x) => x.kind).join(','));
}
{
  const { res, sum } = run({ skip: [2, 3] });
  check('skipped notes count as missed', res[2].grade === 'missed' && res[3].grade === 'missed' && sum.missed === 2);
}
{
  const { sum } = run({ badBar: 2 });
  check('a wrong bar is named as the hardest', sum.hardest.length >= 1 && sum.hardest[0].from === 2, JSON.stringify(sum.hardest));
}
{
  // Repeated same pitch (notes 4 and 5 are both G): timed thanks to the breath between them
  const { res } = run({});
  check('repeated note with a breath is timed', res[5].timing != null && res[5].timing > 0.8);
}
{
  // Slower speed: a 150 ms real-time delay at half speed is 75 ms of score time
  const frames = sing({ lateMs: 75 });
  const r = notes.map((n, i) => P.scoreNote(n, frames, { k: 0.5, prev: notes[i - 1] }));
  const ms = P.median(r.filter((x) => x.timingMs != null).map((x) => x.timingMs));
  check('timing is reported in real time at half speed', Math.abs(ms - 150) < 25, `${ms} ms`);
}
{
  // Chord notes: singing the other note of the chord also counts
  const n = { midi: 64, alts: [60], start: 0, dur: 1, measure: 1 };
  const frames = []; for (let ft = 0; ft < 1.2; ft += 0.01) frames.push({ t: ft, midi: ft < 1 ? 60.05 : null });
  check('the other note of a chord is accepted', P.scoreNote(n, frames, {}).grade === 'good');
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll practice checks passed');
process.exit(failed ? 1 : 0);
