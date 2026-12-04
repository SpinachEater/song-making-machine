// MIDI export (src/midi.js): reads the .mid files back byte by byte, and writes them for music21.
// Run: node test/midi.test.js [outDir]   (then: python3 test/check_midi.py outDir)
const fs = require('fs');
const path = require('path');
const N = require('../src/notation.js');
const H = require('../src/harmony.js');
const M = require('../src/midi.js');

const out = process.argv[2] || path.join(__dirname, '..', 'tmp-midi');
fs.mkdirSync(out, { recursive: true });
let fails = 0;
const ok = (cond, msg, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg + (extra !== undefined ? '  ' + extra : '')); if (!cond) fails++; };

// A small Standard MIDI File reader: tracks with names, programs, notes (ticks) and the tempo map
function readMidi(bytes) {
  let p = 0;
  const str = (n) => { const s = String.fromCharCode(...bytes.slice(p, p + n)); p += n; return s; };
  const u32 = () => { const v = (bytes[p] << 24 | bytes[p + 1] << 16 | bytes[p + 2] << 8 | bytes[p + 3]) >>> 0; p += 4; return v; };
  const u16 = () => { const v = bytes[p] << 8 | bytes[p + 1]; p += 2; return v; };
  const vlq = () => { let v = 0, b; do { b = bytes[p++]; v = v * 128 + (b & 0x7f); } while (b & 0x80); return v; };
  if (str(4) !== 'MThd' || u32() !== 6) throw new Error('not a MIDI file');
  const format = u16(), ntrks = u16(), ppq = u16();
  const tracks = [];
  for (let t = 0; t < ntrks; t++) {
    if (str(4) !== 'MTrk') throw new Error('bad track ' + t);
    const len = u32(), end = p + len;
    const tr = { name: null, program: null, channels: new Set(), notes: [], tempo: null, timeSig: null, keySig: null, endTick: null, ends: 0 };
    let tick = 0, status = 0;
    const on = {};
    while (p < end) {
      tick += vlq();
      let b = bytes[p];
      if (b & 0x80) { status = b; p++; } // running status is allowed when reading
      if (status === 0xff) {
        const type = bytes[p++], l = vlq(), d = bytes.slice(p, p + l); p += l;
        if (type === 0x03) tr.name = Buffer.from(d).toString('utf8');
        if (type === 0x51) tr.tempo = (d[0] << 16) | (d[1] << 8) | d[2];
        if (type === 0x58) tr.timeSig = [...d];
        if (type === 0x59) tr.keySig = [d[0] > 127 ? d[0] - 256 : d[0], d[1]];
        if (type === 0x2f) { tr.endTick = tick; tr.ends++; }
      } else if (status === 0xf0 || status === 0xf7) { const l = vlq(); p += l; }
      else {
        const kind = status & 0xf0, ch = status & 0x0f;
        tr.channels.add(ch);
        if (kind === 0xc0 || kind === 0xd0) { const v = bytes[p++]; if (kind === 0xc0) tr.program = v; }
        else {
          const k = bytes[p++], v = bytes[p++];
          if (kind === 0x90 && v > 0) { if (on[k] !== undefined) throw new Error('key held twice: ' + k); on[k] = { tick, vel: v }; }
          else if (kind === 0x80 || kind === 0x90) {
            if (on[k] === undefined) throw new Error('note-off without note-on: ' + k);
            tr.notes.push({ on: on[k].tick, off: tick, midi: k, vel: on[k].vel });
            delete on[k];
          }
        }
      }
    }
    if (p !== end) throw new Error('track length is off');
    if (Object.keys(on).length) throw new Error('notes left hanging');
    tr.notes.sort((a, b) => a.on - b.on || a.midi - b.midi);
    tracks.push(tr);
  }
  if (p !== bytes.length) throw new Error('bytes after the last track');
  return { format, ppq, tracks };
}

function perform(seq, bpm) {
  const q = 60 / bpm;
  let t = 0.3;
  return seq.map(([midi, beats]) => { const n = { midi, start: t, dur: beats * q * 0.9 }; t += beats * q; return n; });
}
const tunes = {
  twinkle: { seq: [[60, 1], [60, 1], [67, 1], [67, 1], [69, 1], [69, 1], [67, 2], [65, 1], [65, 1], [64, 1], [64, 1], [62, 1], [62, 1], [60, 2]], bpm: 100 },
  gmajor_bass: { seq: [[43, 1], [45, 1], [47, 1], [48, 1], [50, 2], [54, 1], [55, 1]], bpm: 90 },
  // the 3-beat G at the end crosses the barline: one long note in the file, not two
  accidentals_ties: { seq: [[60, 1], [61, 1], [60, 1], [62, 2], [63, 1.5], [65, 0.5], [67, 3]], bpm: 100 },
  waltz: { seq: [[67, 2], [64, 1], [64, 2], [65, 1], [67, 3]], bpm: 120, timeSig: '3/4' },
  jig: { seq: [[67, 0.5], [69, 0.5], [71, 0.5], [72, 1.5], [71, 0.5], [69, 0.5], [67, 0.5], [64, 1.5]], bpm: 100, timeSig: '6/8' },
  flats: { seq: [[65, 1], [67, 1], [69, 1], [70, 1], [72, 2], [70, 1], [69, 1], [65, 2]], bpm: 100 },
  whistle: { seq: [[79, 1], [84, 1], [88, 1], [91, 1], [96, 1], [100, 1], [103, 2], [100, 1], [96, 1], [91, 1], [84, 1], [79, 2]], bpm: 120 },
};
const expected = {};

// 1. Hummed tunes: one melody track, in written time at the tempo found, as the page writes it
for (const [name, t] of Object.entries(tunes)) {
  const music = N.transcribe(perform(t.seq, t.bpm), { timeSig: t.timeSig || '4/4' });
  const notes = M.notesFromBars(music.measures);
  const bytes = M.write({ title: name, bpm: music.bpm, timeSig: music.timeSig, key: { acc: music.key.acc }, tracks: [{ name: 'Melody', program: 0, notes }] });
  fs.writeFileSync(path.join(out, name + '.mid'), bytes);
  const f = readMidi(bytes);
  const [cond, mel] = f.tracks;
  const [num, den] = music.timeSig.split('/').map(Number);
  const barTicks = num * 4 / den * f.ppq;
  // where the written notes start and end, in ticks (tied pieces joined)
  const want = [];
  let u = 0;
  for (const m of music.measures) for (const el of m) {
    if (!el.rest) {
      if (el.tiedFromPrev) want[want.length - 1].off += el.units * 240;
      else want.push({ on: u * 240, off: (u + el.units) * 240, midi: el.midi });
    }
    u += el.units;
  }
  const same = mel.notes.length === want.length && mel.notes.every((n, i) => n.on === want[i].on && n.off === want[i].off && n.midi === want[i].midi);
  ok(f.format === 1 && f.ppq === 480 && f.tracks.length === 2, `${name}: a type 1 file with a tempo track and a melody track`);
  ok(same && mel.notes.map((n) => n.midi).join() === t.seq.map(([m]) => m).join(), `${name}: every note at its written place and length, tied notes joined`, mel.notes.length + ' notes');
  ok(cond.tempo === Math.round(60e6 / music.bpm) && cond.timeSig[0] === num && 2 ** cond.timeSig[1] === den && cond.keySig[0] === music.key.acc && cond.name === name,
    `${name}: tempo ${music.bpm} BPM, ${music.timeSig}, key signature ${music.key.acc >= 0 ? '+' : ''}${music.key.acc}`);
  ok(f.tracks.every((tr) => tr.ends === 1 && tr.endTick === music.measures.length * barTicks), `${name}: tracks end on the last barline (${music.measures.length} bars)`);
  ok(mel.name === 'Melody' && mel.program === 0 && [...mel.channels].join() === '0', `${name}: the melody is a piano track`);
  expected[name] = { parts: [t.seq.map(([m]) => m)], bpm: music.bpm, timeSig: music.timeSig, key: music.key.acc, quarters: music.measures.length * barTicks / 480 };
}
ok(readMidi(fs.readFileSync(path.join(out, 'jig.mid'))).tracks[0].timeSig[2] === 36, '6/8: the metronome clicks on dotted quarters');

// 2. Auto Harmony: every part on its own track, then the piano chords, as the page writes them
function tune(seq, bpm) {
  const q = 60 / bpm; let t = 0.3; const notes = [];
  for (const [m, b] of seq) { notes.push({ start: t, dur: b * q * 0.9, midi: m, cents: 0 }); t += b * q; }
  return notes;
}
const POP = [[64, 1], [67, 1], [72, 1.5], [71, 0.5], [74, 1], [71, 1], [67, 2], [69, 1], [72, 1], [76, 1.5], [74, 0.5], [72, 1], [69, 1], [65, 2]];
for (const [label, opts] of [['pop', { style: 'pop' }], ['ballad', { style: 'ballad' }], ['choir', { style: 'pop', voicing: 'choir' }], ['three_chords_waltz', { style: 'simple', timeSig: '3/4' }]]) {
  const arr = H.arrange(tune(POP, 104), opts);
  const song = H.toMidiSong(arr, 'Harmony ' + label);
  const bytes = M.write(song);
  fs.writeFileSync(path.join(out, 'harmony_' + label + '.mid'), bytes);
  const f = readMidi(bytes);
  const parts = f.tracks.slice(1);
  ok(parts.length === arr.parts.length + 1 && parts.map((t) => t.name).join('|') === [...arr.parts.map((p) => p.name), 'Piano (chords)'].join('|'),
    `${label}: one track per part plus the piano`, parts.map((t) => t.name).join(', '));
  const chans = parts.map((t) => [...t.channels][0]);
  ok(parts.every((t) => t.channels.size === 1) && new Set(chans).size === chans.length && !chans.includes(9), `${label}: each track on its own channel, never the drum channel`, chans.join(','));
  ok(parts.map((t) => t.program).join() === [0, ...arr.parts.slice(1).map(() => 52), 0].join(), `${label}: lead and chords on piano, backing voices as choir aahs`);
  const partsOk = arr.parts.every((p, i) => {
    const got = parts[i].notes, want = p.notes.map((n) => ({ on: n.startU * 240, off: (n.startU + n.lenU) * 240, midi: n.midi })).sort((a, b) => a.on - b.on || a.midi - b.midi);
    return got.length === want.length && got.every((n, k) => n.on === want[k].on && n.off === want[k].off && n.midi === want[k].midi);
  });
  ok(partsOk, `${label}: every sung part has its notes at their written place`);
  const acc = H.accompaniment(arr);
  const pianoU = parts[parts.length - 1].notes;
  ok(pianoU.length === acc.length && pianoU.every((n) => acc.some((a) => Math.round(a.u * 240) === n.on && a.midi === n.midi)),
    `${label}: the piano plays the style's pattern (${acc.length} notes)`);
  ok(f.tracks[0].keySig[0] === arr.key.acc && f.tracks[0].keySig[1] === (arr.mode === 'minor' ? 1 : 0) && f.tracks[0].tempo === Math.round(60e6 / arr.bpm),
    `${label}: key ${arr.keyName}, ${arr.bpm} BPM, ${arr.timeSig}`);
  expected['harmony_' + label] = {
    parts: arr.parts.map((p) => p.notes.slice().sort((a, b) => a.startU - b.startU || a.midi - b.midi).map((n) => n.midi)),
    pianoNotes: acc.length, bpm: arr.bpm, timeSig: arr.timeSig, key: arr.key.acc,
  };
}

// 3. Edge cases: a key struck again while held, long songs, odd input
let f = readMidi(M.write({ bpm: 120, timeSig: '4/4', tracks: [{ name: 'x', notes: [{ u: 0, lenU: 4, midi: 60 }, { u: 2, lenU: 4, midi: 60 }, { u: 2, lenU: 0, midi: 64 }, { u: 3, lenU: 1, midi: 200 }] }] }));
ok(f.tracks[1].notes.map((n) => [n.on, n.off, n.midi].join(':')).join() === '0:480:60,480:1440:60', 'a note struck again before it ends is cut where the next one starts; empty and out-of-range notes are dropped');
const longNotes = []; for (let u = 0; u < 4800; u += 2) longNotes.push({ u, lenU: 2, midi: 60 + (u % 24) / 2, vel: 0.5 });
const t0 = Date.now();
f = readMidi(M.write({ title: 'Long', bpm: 160, timeSig: '4/4', tracks: [{ name: 'Long', notes: longNotes }] }));
ok(f.tracks[1].notes.length === 2400 && f.tracks[1].notes[2399].on === 4798 * 240 && f.tracks[1].notes[0].vel === 64, `a 5-minute song: 2400 notes written and read back in ${Date.now() - t0} ms`);
f = readMidi(M.write({ title: 'Tëst ♯ – ok', bpm: 0, tracks: [] }));
ok(f.tracks.length === 1 && f.tracks[0].name === 'Tëst ♯ – ok' && f.tracks[0].tempo === 600000 && f.tracks[0].endTick === 1920, 'no notes: still a valid file, with the name kept as written');

fs.writeFileSync(path.join(out, 'expected.json'), JSON.stringify(expected, null, 1));
console.log('Wrote', Object.keys(expected).length, '.mid files to', out);
console.log(fails ? `\n${fails} failed` : '\nAll passed');
process.exit(fails ? 1 : 0);
