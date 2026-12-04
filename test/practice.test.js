// Choir practice: live pitch detection and scoring, with synthetic singing.
//   node test/practice.test.js
const P = require('../src/practice.js');
const E = require('../src/engine.js');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------- Live detector: voice-like tones, read like the page's analyser ----------
// The page's buffer is the smallest power of two that holds what the detector needs.
const bufFor = (det) => new Float32Array(Math.pow(2, Math.ceil(Math.log2(det.need))));
const TIMBRES = { 'voice-like': [1, 0.5, 0.3], bright: [1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.25, 0.2] };
for (const sr of [44100, 48000, 96000]) {
  const det = P.detector(sr);
  for (const [name, amps] of Object.entries(TIMBRES)) {
    det.reset();
    let worst = 0;
    const wrong = [];
    for (let m = 30; m <= 103; m++) { // F#1 .. G7: the lowest basses to the whistle notes of the highest voices
      const f = 440 * Math.pow(2, (m + 0.13 - 69) / 12);
      const rand = rng(m);
      const buf = bufFor(det);
      for (let i = 0; i < buf.length; i++) {
        const ph = (2 * Math.PI * f * i) / sr;
        let x = 0;
        amps.forEach((a, k) => { if (f * (k + 1) < sr / 2.2) x += a * Math.sin((k + 1) * ph + k); });
        buf[i] = 0.15 * x + 0.003 * (rand() * 2 - 1);
      }
      const r = det.detect(buf);
      const err = r.midi == null ? 9999 : Math.abs(r.midi - (m + 0.13)) * 100;
      if (err > 50) wrong.push(E.midiToName(m));
      else worst = Math.max(worst, err);
    }
    const limit = name === 'bright' ? 10 : 3;
    check(`detector at ${sr} Hz, ${name} tone: every note from F#1 to G7 within ${limit} cents`, !wrong.length && worst < limit,
      wrong.length ? `wrong or missed: ${wrong.join(' ')}` : `worst ${worst.toFixed(2)} cents`);
  }
  const quiet = det.detect(bufFor(det).map(() => 0.00005 * (Math.random() * 2 - 1)));
  check(`detector at ${sr} Hz: silence is not a note`, quiet.midi == null);
}
{
  // Speed: 50 detections a second must take well under a second
  const det = P.detector(48000);
  const buf = bufFor(det).map((_, i) => Math.sin((2 * Math.PI * 110 * i) / 48000));
  const t = Date.now();
  for (let i = 0; i < 500; i++) det.detect(buf);
  const ms = (Date.now() - t) / 500;
  check('detector is fast enough for live use', ms < 4 && det.detect(buf).midi != null, `${ms.toFixed(2)} ms per detection`);
}

// ---------- Live pitch on the realistic test singers, run like the page ----------
// 48 kHz microphone, a detection every 12 ms, the page's rule for what counts as singing. Checked
// frame by frame against each singer's true pitch, and by what Choir Practice would mark (each
// singer singing their tune as the written part) against the marks a perfect detector gives.
const V = require('./voice.js');
const SG = require('./singers.js');
function liveFrames(v) {
  const det = P.detector(48000);
  const x = V.resample(v.samples, v.sr, 48000);
  const n = Math.pow(2, Math.ceil(Math.log2(det.need)));
  const out = [];
  for (let end = n; end <= x.length; end += 576) { // 12 ms
    const r = det.detect(x.subarray(end - n, end), end / 48000);
    const voiced = r.midi != null && r.rms > 0.001 && r.midi > 29 && r.midi < 106; // as app/practice.html
    out.push({ t: (end - det.need / 2) / 48000, midi: voiced ? r.midi : null });
  }
  return out;
}
function marksFor(v, frames) {
  const ns = v.notes.map((x, i) => ({ midi: x.midi, alts: [], start: x.start, dur: x.end - x.start, beat: i, beats: 1, measure: 1 }));
  const res = ns.map((x, i) => P.scoreNote(x, frames, { prev: ns[i - 1] }));
  return P.summarize(ns, res);
}
const liveGroups = {};
let marksOff = 0, marksN = 0, lost = 0;
for (const [group, list, take] of [['regular', SG.SINGERS, SG.take], ['low', SG.LOW_SINGERS, SG.takeLow], ['high', SG.HIGH_SINGERS, SG.takeHigh]]) {
  const g = (liveGroups[group] = { sum: 0, worst: 1, rough: null });
  for (let i = 0; i < list.length; i++) {
    const v = take(i);
    const frames = liveFrames(v);
    let ref = 0, hit = 0;
    for (const fr of frames) {
      if (!v.careAt(fr.t)) continue;
      const p = v.pitchAt(fr.t);
      if (isNaN(p)) continue;
      ref++;
      if (fr.midi != null && Math.abs(fr.midi - p) <= 0.5) hit++;
    }
    const right = hit / Math.max(1, ref);
    g.sum += right / list.length; g.worst = Math.min(g.worst, right);
    if (/rough voice/.test(v.label)) g.rough = right;
    const truth = [];
    for (let t = 0; t < v.samples.length / v.sr; t += 0.012) { const p = v.pitchAt(t); truth.push({ t, midi: isNaN(p) ? null : p }); }
    const mLive = marksFor(v, frames), mTrue = marksFor(v, truth);
    marksOff += Math.abs(mLive.overall - mTrue.overall); marksN++;
    lost += Math.max(0, mTrue.sung - mLive.sung);
  }
}
const pc = (x) => `${(100 * x).toFixed(1)}%`;
check('live pitch: right on 93% of sung moments on average (14 singers)', liveGroups.regular.sum >= 0.93, `${pc(liveGroups.regular.sum)}, worst ${pc(liveGroups.regular.worst)}`);
check('live pitch: low voices right on 85% on average, a rough low voice on 60%', liveGroups.low.sum >= 0.85 && liveGroups.low.rough >= 0.6, `${pc(liveGroups.low.sum)}, rough voice ${pc(liveGroups.low.rough)}`);
check('live pitch: high voices up to G7 right on 95% on average', liveGroups.high.sum >= 0.95, `${pc(liveGroups.high.sum)}, worst ${pc(liveGroups.high.worst)}`);
check('Choir Practice marks: within 3 points of a perfect detector, on average', marksOff / marksN <= 3, `${(marksOff / marksN).toFixed(1)} points off`);
check('Choir Practice marks: no sung note is marked missed', lost === 0, `${lost} points of notes sung lost`);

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
