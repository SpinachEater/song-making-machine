// Auto Harmony: chord choice and voice writing on clean melodies.
//   node test/harmony.test.js
const H = require('../src/harmony.js');
const MX = require('../src/musicxml.js');
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };
const mod = (x) => ((x % 12) + 12) % 12;

// melody as [midi, beats] at a tempo → detected-note list
function tune(seq, bpm, shift = 0) {
  const q = 60 / bpm; let t = 0.3; const out = [];
  for (const [m, b] of seq) { if (m !== null) out.push({ start: t, dur: b * q * 0.9, midi: m + shift, cents: 0 }); t += b * q; }
  return out;
}
const chordsOf = (a) => a.spans.map((s) => s.name).join(' ');

// 1. A pop tune written over C G Am F
const POP = [[64, 1], [67, 1], [72, 1.5], [71, 0.5], [74, 1], [71, 1], [67, 2], [69, 1], [72, 1], [76, 1.5], [74, 0.5], [72, 1], [69, 1], [65, 2]];
let a = H.arrange(tune(POP, 104), { style: 'pop' });
console.log('  pop tune:', a.keyName, '|', chordsOf(a));
ok(chordsOf(a) === 'C G Am F', 'pop tune gets C G Am F (I–V–vi–IV)');

// 2. The same tune in another key
a = H.arrange(tune(POP, 104, -3), { style: 'pop' });
console.log('  in A:', a.keyName, '|', chordsOf(a));
ok(chordsOf(a) === 'A E F♯m D', 'transposed tune gets A E F♯m D');

// 3. Twinkle: should start and end on the home chord, with a V before the end
const TW = [[60, 1], [60, 1], [67, 1], [67, 1], [69, 1], [69, 1], [67, 2], [65, 1], [65, 1], [64, 1], [64, 1], [62, 1], [62, 1], [60, 2]];
a = H.arrange(tune(TW, 100), { style: 'pop' });
console.log('  twinkle:', chordsOf(a));
ok(a.spans[0].id === 'I' && a.spans[a.spans.length - 1].id === 'I', 'Twinkle starts and ends on C');
ok(a.spans.some((s) => s.id === 'V'), 'Twinkle uses G (V) somewhere');
a = H.arrange(tune(TW, 100), { style: 'simple' });
console.log('  twinkle three chords:', chordsOf(a));
ok(a.spans.every((s) => ['I', 'IV', 'V'].includes(s.id)), 'Three-chord style uses only I, IV and V');

// 4. Minor tune (A minor: A C E D C B A)
const MIN = [[69, 1], [72, 1], [76, 2], [74, 1], [72, 1], [71, 2], [69, 1], [67, 1], [65, 1], [64, 1], [69, 4]];
a = H.arrange(tune(MIN, 96), { style: 'pop' });
console.log('  minor:', a.keyName, '|', chordsOf(a));
ok(a.keyName === 'A minor', 'minor tune is called A minor');

// 5. Voice rules on both arrangements, several tunes
function checkPop(a, label) {
  const [lead, hi, lo, bass] = a.parts;
  let bad = 0, ct = 0, total = 0;
  hi.notes.forEach((n, i) => {
    const l = lo.notes[i];
    const m = lead.notes.find((x) => x.startU <= n.startU && x.startU + x.lenU > n.startU).midi;
    if (!(n.midi > m && l.midi < m)) bad++;
    if (n.midi - m > 9 || m - l.midi > 9) bad++;
    const sp = a.spans.find((s) => s.startU <= n.startU && s.endU > n.startU);
    total += 2; ct += sp.pcs.includes(mod(n.midi)) + sp.pcs.includes(mod(l.midi));
  });
  ok(bad === 0, `${label}: high harmony above, low harmony below, within a sixth`);
  ok(ct / total >= 0.8, `${label}: ${Math.round((100 * ct) / total)}% of harmony notes are chord notes`);
  ok(bass.notes.every((n) => a.spans.find((s) => s.startU <= n.startU && s.endU > n.startU).root === mod(n.midi)), `${label}: bass sings the chord roots`);
}
function checkChoir(a, label) {
  const byRole = {}; a.parts.forEach((p) => (byRole[p.voice] = p));
  const at = (r, u) => (byRole[r].notes.find((n) => n.startU <= u && n.startU + n.lenU > u) || {}).midi;
  let order = 0, par = 0, full = 0, events = 0, prev = null;
  const starts = [...new Set(a.parts.flatMap((p) => p.notes.map((n) => n.startU)))].sort((x, y) => x - y);
  for (const u of starts) {
    const v = ['S', 'A', 'T', 'B'].map((r) => at(r, u));
    if (v.some((x) => x === undefined)) { prev = null; continue; }
    events++;
    if (!(v[0] >= v[1] && v[1] >= v[2] && v[2] >= v[3])) order++;
    const sp = a.spans.find((s) => s.startU <= u && s.endU > u);
    if (sp.pcs.slice(0, 2).every((pc) => v.some((x) => mod(x) === pc))) full++;
    if (prev) for (let x = 0; x < 4; x++) for (let y = x + 1; y < 4; y++) {
      if (prev[x] !== v[x] && prev[y] !== v[y] && mod(prev[x] - prev[y]) === mod(v[x] - v[y]) && [0, 7].includes(mod(v[x] - v[y]))) par++;
    }
    prev = v;
  }
  ok(order === 0, `${label}: voices stay in order (S ≥ A ≥ T ≥ B)`);
  ok(par <= Math.ceil(events * 0.05), `${label}: parallel fifths/octaves ${par} of ${events} moves`);
  ok(full / events >= 0.9, `${label}: ${Math.round((100 * full) / events)}% of chords have root and third`);
}
for (const [name, seq, shift] of [['pop tune', POP, 0], ['twinkle', TW, 0], ['minor tune', MIN, 0], ['pop tune, low voice', POP, -15]]) {
  checkPop(H.arrange(tune(seq, 100, shift), { voicing: 'pop' }), name + ' (pop)');
  const c = H.arrange(tune(seq, 100, shift), { voicing: 'choir' });
  console.log(`  ${name} choir parts: ${c.parts.map((p) => p.name).join(', ')}`);
  checkChoir(c, name + ' (choir)');
}

// 6. Changing a chord by hand keeps it and re-voices around it
a = H.arrange(tune(POP, 104), { style: 'pop' });
const slot = a.slots.find((s) => s.startU === a.barUnits * 2).k;
const b = H.arrange(tune(POP, 104), { style: 'pop', locked: { [slot]: 'IV' } });
console.log('  locked:', chordsOf(b));
ok(b.slots[slot].id === 'IV', 'a chord picked by hand stays');

// 7. 3/4 time and a 2-minute song
a = H.arrange(tune([[67, 1], [64, 1], [64, 1], [65, 1], [62, 1], [62, 1], [60, 1], [62, 1], [64, 1], [65, 1], [67, 1], [67, 1], [67, 3]], 110), { timeSig: '3/4' });
console.log('  3/4:', chordsOf(a));
ok(a.slots.every((s) => s.startU % 6 === 0), '3/4: one chord per bar');
const long = []; for (let i = 0; i < 12; i++) long.push(...POP);
const t0 = Date.now();
a = H.arrange(tune(long, 104), { voicing: 'choir' });
ok(Date.now() - t0 < 1500 && a.spans.length >= 40, `2-minute song arranged in ${Date.now() - t0} ms`);

// 8. MusicXML: every part has the same number of full bars, chord symbols present
a = H.arrange(tune(POP, 104), { style: 'ballad' });
const xml = MX.toScoreXML(H.toScore(a, 'Test'));
const parts = xml.split('<part id=').slice(1);
ok(parts.length === 4, 'MusicXML has 4 parts');
const barSums = parts.map((p) => p.split('<measure').slice(1).map((m) => {
  let s = 0; const re = /<note>(?:(?!<\/note>)[\s\S])*?<duration>(\d+)<\/duration>/g; let x;
  while ((x = re.exec(m))) s += +x[1];
  return s;
}));
ok(barSums.every((bars) => bars.length === barSums[0].length && bars.every((s) => s === a.barUnits)), 'every bar of every part adds up to a full bar');
ok((xml.match(/<harmony>/g) || []).length === a.spans.length, 'one chord symbol per chord change');

// 9. A whistled melody (up to G7): its very high passages go under 8va lines, in treble parts only
const WHISTLE = [[79, 1], [84, 1], [88, 1], [91, 1], [96, 1], [100, 1], [103, 2], [100, 1], [96, 1], [91, 1], [84, 1], [79, 2]];
for (const voicing of ['pop', 'choir']) {
  const w = H.arrange(tune(WHISTLE, 120), { style: 'pop', voicing: voicing === 'choir' ? 'choir' : undefined });
  const sc = H.toScore(w, 'Whistle');
  const wx = MX.toScoreXML(sc).split('<part id=').slice(1);
  const lines = wx.map((p) => [(p.match(/octave-shift type="down" size="8"/g) || []).length, (p.match(/octave-shift type="stop"/g) || []).length]);
  const want = sc.parts.map((p) => (p.clef === 'treble' && [].concat(...p.measures).some((e) => !e.rest && +e.key.split('/')[1] >= 7) ? 1 : 0));
  ok(lines.every(([a, b], i) => a === want[i] && b === a) && want[0] === 1, `whistled melody (${voicing}): one 8va line in each very high treble part, none elsewhere ` + JSON.stringify(lines));
  const plain = MX.toScoreXML(sc, { ottava: false });
  ok(!/octave-shift/.test(plain), `whistled melody (${voicing}): 8va lines can be left out`);
}
ok(!/octave-shift/.test(xml), 'an ordinary tune has no 8va lines');
require('fs').mkdirSync(process.argv[2] || '/tmp/harmony-test', { recursive: true });
require('fs').writeFileSync((process.argv[2] || '/tmp/harmony-test') + '/ballad.musicxml', xml);

console.log(fails ? `\n${fails} failed` : '\nAll passed');
process.exit(fails ? 1 : 0);
