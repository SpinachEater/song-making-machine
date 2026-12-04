// Microphone level and tips (src/level.js). Run: node test/level.test.js
const L = require('../src/level.js');
const V = require('./voice.js');
const SG = require('./singers.js');

let fail = 0;
function check(label, ok, detail) {
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}
// Live tips from feeding a take in 1024-sample blocks, like a microphone: which zones gave a tip
function live(x, sr) {
  const m = L.meter(sr), zones = new Set();
  let firstTip = null;
  for (let i = 0; i < x.length; i += 1024) {
    m.feed(x.subarray(i, i + 1024));
    const r = m.read();
    if (r.tip) { zones.add(r.zone); if (firstTip === null) firstTip = i / sr; }
  }
  return { zones: [...zones].join(','), firstTip, last: m.read() };
}
const v = SG.take(1); // a woman humming, a quiet room
const scaled = (k, clip) => v.samples.map((s) => { const y = s * k; return clip ? Math.max(-1, Math.min(1, y)) : y; });
const noisy = (() => { const r = V.rng(5); return v.samples.map((s) => s + 0.1 * (r() * 2 - 1)); })(); // hiss about 10 dB under the voice

// 1) Good takes give no tips: every realistic test singer (all ranges, noisy rooms, phone mics)
const all = [...SG.SINGERS.map((_, i) => SG.take(i)), ...SG.LOW_SINGERS.map((_, i) => SG.takeLow(i)), ...SG.HIGH_SINGERS.map((_, i) => SG.takeHigh(i))];
const tipped = all.filter((t) => L.check(t.samples, t.sr) || live(t.samples, t.sr).zones);
check('no tips for any of the 24 test singers', tipped.length === 0, tipped.map((t) => t.label).join(', '));
const good = live(v.samples, v.sr);
check('the meter sits in the middle for a normal voice', good.last.zone === 'good' && !good.last.tip, JSON.stringify(good.last));

// 2) Too quiet: the same take 40 dB down
const q = scaled(0.01);
check('a very quiet take is called quiet', (L.check(q, v.sr) || {}).kind === 'quiet', JSON.stringify(L.check(q, v.sr)));
const ql = live(q, v.sr);
check('while singing: a quiet voice gets the "closer to the microphone" tip, after 3 s', ql.zones === 'quiet' && ql.firstTip >= 2.9, `${ql.zones} at ${ql.firstTip && ql.firstTip.toFixed(2)} s`);

// 3) Too loud: 12 dB up, clipped at full scale
const c = scaled(4, true);
check('a clipped take is called too loud', (L.check(c, v.sr) || {}).kind === 'loud', JSON.stringify(L.check(c, v.sr)));
const cl = live(c, v.sr);
check('while singing: clipping is flagged straight away', cl.zones.includes('loud') && cl.firstTip < 1.5, `${cl.zones} at ${cl.firstTip && cl.firstTip.toFixed(2)} s`);
const click = v.samples.slice(); click[16000] = 1; click[16001] = -1; // one stray click
check('one stray click is not "too loud"', !L.check(click, v.sr), JSON.stringify(L.check(click, v.sr)));

// 4) Background noise: hiss only a few dB under the voice
check('a take buried in noise is called noisy', (L.check(noisy, v.sr) || {}).kind === 'noisy', JSON.stringify(L.check(noisy, v.sr)));
const nl = live(noisy, v.sr);
check('while singing: noise gets the "quieter spot" tip', nl.zones === 'quiet' && nl.last.tip === L.TIPS.noisy, `${nl.zones}: ${nl.last.tip}`);

// 5) The meter's scale: -60 dB is empty, 0 dB is full
const m = L.meter(16000);
m.feed(new Float32Array(800).fill(0.001)); // -60 dB
const lo = m.read().fill;
m.feed(new Float32Array(800).map((_, i) => (i % 2 ? 1 : -1) * 0.5)); // -6 dB
check('the meter reads on a decibel scale', lo < 0.02 && Math.abs(m.read().fill - 0.9) < 0.02, `${lo.toFixed(2)}, ${m.read().fill.toFixed(2)}`);

console.log(fail ? `\n${fail} failed` : '\nAll level checks passed');
process.exit(fail ? 1 : 0);
