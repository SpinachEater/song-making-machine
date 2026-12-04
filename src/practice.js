// Choir practice: the parts a singer can pick, live pitch detection, and scoring.
// Works in the browser and in Node (for tests). No dependencies.
//
//   Practice.buildLines(score) -> [{ id, name, guess, notes, low, high, avg }]
//     One singable line per voice part. A staff holding two voices (soprano and alto on one
//     staff, say) is split into two lines, and so is a voice written as chords.
//   Practice.detector(sampleRate) -> detect(buffer) -> { midi|null, rms, conf }   live pitch
//   Practice.scoreNote(note, frames, opts) -> one note's result (in tune, on time, sung)
//   Practice.summarize(notes, results, opts) -> overall score, bars, hardest bars, tendencies
(function (root) {
  'use strict';

  const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const noteName = (m) => NAMES[((Math.round(m) % 12) + 12) % 12] + (Math.floor(Math.round(m) / 12) - 1);
  const median = (a) => {
    if (!a.length) return NaN;
    const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ---------- Lines (parts) ----------
  const VOICE_WORDS = [
    [/sop|^s\.?$|treble|desc/i, 'Soprano'], [/alt|^a\.?$|contr/i, 'Alto'],
    [/ten|^t\.?$/i, 'Tenor'], [/bass|bar|^b\.?$/i, 'Bass'],
  ];
  function voiceFromName(name) {
    for (const [re, v] of VOICE_WORDS) if (re.test(name || '')) return v;
    return '';
  }

  // Turns a group of notes (maybe with chords or overlaps) into one note at a time.
  // pick: 'top' | 'bottom'. Other notes of a chord are kept as alts (also accepted when singing).
  function monophonic(notes, pick) {
    const byOnset = new Map();
    notes.forEach((n) => {
      const k = Math.round(n.beat * 1e4);
      if (!byOnset.has(k)) byOnset.set(k, []);
      byOnset.get(k).push(n);
    });
    const out = [];
    [...byOnset.keys()].sort((a, b) => a - b).forEach((k) => {
      const g = byOnset.get(k).sort((a, b) => a.midi - b.midi);
      const n = pick === 'bottom' ? g[0] : g[g.length - 1];
      out.push({
        midi: n.midi, alts: g.length > 1 ? g.map((x) => x.midi).filter((m) => m !== n.midi) : [],
        beat: n.beat, beats: n.beats, start: n.start, dur: n.dur, measure: n.measure, lyric: n.lyric || '',
      });
    });
    // A note ends where the next one starts
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i], b = out[i + 1];
      if (a.start + a.dur > b.start) { a.dur = b.start - a.start; a.beats = b.beat - a.beat; }
    }
    return out;
  }

  function chordShare(notes) {
    const onsets = new Map();
    notes.forEach((n) => { const k = Math.round(n.beat * 1e4); onsets.set(k, (onsets.get(k) || 0) + 1); });
    let chords = 0;
    onsets.forEach((c) => { if (c > 1) chords++; });
    return onsets.size ? chords / onsets.size : 0;
  }

  function buildLines(score) {
    const groups = new Map();
    score.notes.forEach((n) => {
      const k = n.part + '|' + n.staff + '|' + n.voice;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n);
    });
    // Voices that hold only a handful of notes (a stray second voice) join their staff's main voice
    const byStaff = new Map();
    groups.forEach((notes, k) => {
      const [p, s] = k.split('|');
      const sk = p + '|' + s;
      if (!byStaff.has(sk)) byStaff.set(sk, []);
      byStaff.get(sk).push({ k, notes });
    });
    const raw = [];
    byStaff.forEach((voices, sk) => {
      voices.sort((a, b) => b.notes.length - a.notes.length);
      const main = voices[0];
      const kept = [main];
      voices.slice(1).forEach((v) => {
        if (v.notes.length < Math.max(4, main.notes.length * 0.15)) main.notes = main.notes.concat(v.notes);
        else kept.push(v);
      });
      kept.forEach((v) => {
        const [p, s, voice] = v.k.split('|');
        const part = score.parts[+p] || {};
        const base = { part: +p, staff: +s, voice, partName: part.name || '', staves: part.staves || 1, voices: kept.length };
        if (chordShare(v.notes) > 0.25) {
          raw.push(Object.assign({}, base, { split: 'upper', notes: monophonic(v.notes, 'top') }));
          raw.push(Object.assign({}, base, { split: 'lower', notes: monophonic(v.notes, 'bottom') }));
        } else {
          raw.push(Object.assign({}, base, { split: '', notes: monophonic(v.notes, 'top') }));
        }
      });
    });
    raw.forEach((l) => {
      const m = l.notes.map((n) => n.midi);
      l.low = Math.min(...m); l.high = Math.max(...m); l.avg = mean(m);
    });
    // Highest line first, like a choir score (soprano at the top)
    raw.sort((a, b) => b.avg - a.avg);

    // Names: the part's own name when it says which voice it is; otherwise a guess from the range
    const SATB = ['Soprano', 'Alto', 'Tenor', 'Bass'];
    raw.forEach((l, i) => {
      const own = voiceFromName(l.partName);
      const many = raw.filter((x) => x.partName === l.partName).length > 1;
      let guess = own;
      if (!guess || many) {
        if (raw.length === 4) guess = SATB[i];
        else if (raw.length === 2) guess = i === 0 ? 'Upper' : 'Lower';
        else guess = l.avg >= 67 ? 'Soprano' : l.avg >= 62 ? 'Alto' : l.avg >= 55 ? 'Tenor' : 'Bass';
      }
      l.guess = guess;
      // A part that is just one line keeps its own name (unless it is a generic name like "Piano")
      const generic = !l.partName || /piano|voice|organ|keyboard|choir|chorus|satb|^staff|^part/i.test(l.partName);
      const siblings = raw.filter((x) => x.partName === l.partName);
      if (!many && !generic) l.name = l.partName;
      else if (!generic && !own && siblings.length === 2) l.name = `${l.partName} ${siblings[0] === l ? 'upper' : 'lower'}`;
      else l.name = guess;
      l.id = `${l.part}|${l.staff}|${l.voice}|${l.split}`;
    });
    // Keep names unique
    const seen = {};
    raw.forEach((l) => { seen[l.name] = (seen[l.name] || 0) + 1; });
    const count = {};
    raw.forEach((l) => { if (seen[l.name] > 1) { count[l.name] = (count[l.name] || 0) + 1; l.name = `${l.name} ${count[l.name]}`; } });
    return raw.map((l) => ({ id: l.id, name: l.name, guess: l.guess, notes: l.notes, low: l.low, high: l.high, avg: l.avg, part: l.part, staff: l.staff }));
  }

  // ---------- Live pitch detection (YIN on the latest bit of microphone sound) ----------
  function detector(sr, opts) {
    opts = opts || {};
    const minF = opts.minF || 70, maxF = opts.maxF || 1100;
    const f = sr >= 32000 ? 2 : 1; // search at half rate when the rate is high: 4x less work
    const sr2 = sr / f;
    const win = Math.round(sr2 * 0.025);
    const minTau = Math.max(2, Math.floor(sr2 / maxF)), maxTau = Math.ceil(sr2 / minF);
    const need = (win + maxTau + 2) * f;
    const d = new Float32Array(maxTau + 2);
    const half = new Float32Array(win + maxTau + 2);
    const fullWin = win * f;
    function diffAt(buf, off, w, tau) {
      let s = 0;
      for (let i = 0; i < w; i++) { const x = buf[off + i] - buf[off + i + tau]; s += x * x; }
      return s;
    }
    return {
      need,
      detect(buf) {
        const off = buf.length - need;
        if (off < 0) return { midi: null, rms: 0, conf: 0 };
        let e = 0;
        for (let i = 0; i < fullWin; i++) { const x = buf[off + i]; e += x * x; }
        const rms = Math.sqrt(e / fullWin);
        if (rms < 1e-4) return { midi: null, rms, conf: 0 };
        let src = buf, o = off;
        if (f === 2) {
          for (let i = 0; i < half.length; i++) {
            const j = off + 2 * i;
            half[i] = 0.25 * (buf[j - 1] || 0) + 0.5 * buf[j] + 0.25 * (buf[j + 1] || 0);
          }
          src = half; o = 0;
        }
        for (let tau = 1; tau <= maxTau; tau++) d[tau] = diffAt(src, o, win, tau);
        d[0] = 1;
        let run = 0;
        for (let tau = 1; tau <= maxTau; tau++) { run += d[tau]; d[tau] = run > 0 ? (d[tau] * tau) / run : 1; }
        let tau = -1;
        for (let t = minTau; t <= maxTau; t++) {
          if (d[t] < 0.15) { while (t + 1 <= maxTau && d[t + 1] < d[t]) t++; tau = t; break; }
        }
        if (tau < 0) return { midi: null, rms, conf: 0 };
        const conf = 1 - d[tau];
        // Refine at full rate around the best period
        const t0 = tau * f;
        const lo = Math.max(2, t0 - 2 * f), hi = t0 + 2 * f;
        let bt = lo, bv = Infinity;
        const vals = [];
        for (let t = lo; t <= hi; t++) { const v = diffAt(buf, off, fullWin, t); vals.push(v); if (v < bv) { bv = v; bt = t; } }
        let period = bt;
        const j = bt - lo;
        if (j > 0 && j < vals.length - 1) {
          const den = vals[j - 1] + vals[j + 1] - 2 * vals[j];
          if (den > 0) period = bt + (vals[j - 1] - vals[j + 1]) / (2 * den);
        }
        return { midi: 69 + 12 * Math.log2(sr / period / 440), rms, conf };
      },
    };
  }

  // The sung pitch moved by whole octaves to sit nearest the written note, so a man singing
  // a part an octave down (or a tenor line written in treble clef) still counts.
  function fold(sung, target) {
    return sung - 12 * Math.round((sung - target) / 12);
  }
  // Cents away from the nearest acceptable written note (the note itself, or another note of its chord)
  function centsOff(sung, note) {
    let best = (fold(sung, note.midi) - note.midi) * 100;
    (note.alts || []).forEach((m) => { const c = (fold(sung, m) - m) * 100; if (Math.abs(c) < Math.abs(best)) best = c; });
    return best;
  }

  // ---------- Scoring ----------
  // How in tune one moment is: full marks within 25 cents (a quarter of a semitone), none past 75.
  const tuneScore = (c) => clamp((75 - Math.abs(c)) / 50, 0, 1);
  // How on time an entry is: full marks within 80 ms, none past 300 ms.
  const timeScore = (ms) => clamp((300 - Math.abs(ms)) / 220, 0, 1);

  // frames: [{ t (score seconds), midi|null }] sorted by t. opts.k = playback speed (1 = written tempo).
  // opts.prev = the note before (to know if this one repeats the same pitch).
  function scoreNote(note, frames, opts) {
    opts = opts || {};
    const k = opts.k || 1;
    const s = note.start, e = note.start + note.dur;
    const inWin = (a, b) => {
      const out = [];
      for (const f of frames) { if (f.t < a) continue; if (f.t >= b) break; out.push(f); }
      return out;
    };
    // Entry: first moment near the note's pitch, from 300 ms early to 400 ms late (real time)
    const early = 0.3 * k, late = Math.min(0.4 * k, note.dur * 0.7);
    const win = inWin(s - early, s + late);
    const near = (f) => f.midi != null && Math.abs(centsOff(f.midi, note)) <= 60;
    const prev = opts.prev;
    const tied = prev && Math.round(prev.midi) === Math.round(note.midi) && Math.abs(prev.start + prev.dur - s) < 0.06 * k;
    let onset = null;
    for (let i = 0; i < win.length; i++) {
      if (!near(win[i])) continue;
      if (tied) {
        // The same pitch again: the new entry shows as a short break (a consonant or a breath)
        if (i > 0 && win[i - 1].midi == null) { onset = win[i].t; break; }
        continue;
      }
      if (near(win[i + 1] || {}) && near(win[i + 2] || {})) { onset = win[i].t; break; }
    }
    // Tuning: the middle of the note, after the entry and any scoop
    const from = Math.max(s, onset == null ? s : onset) + Math.min(0.12 * k, note.dur * 0.25);
    const to = e - note.dur * 0.1;
    const body = inWin(from, Math.max(from + 0.02, to));
    const voiced = body.filter((f) => f.midi != null);
    const cents = voiced.map((f) => centsOff(f.midi, note));
    const voicedShare = body.length ? voiced.length / body.length : 0;
    const sung = voicedShare >= 0.35 && cents.some((c) => Math.abs(c) <= 150);
    if (!sung) return { sung: false, grade: 'missed', pitch: 0, cents: null, timing: null, timingMs: null, score: 0 };
    const pitch = mean(cents.map(tuneScore));
    const ms = onset == null ? null : Math.round(((onset - s) / k) * 1000);
    const timing = ms == null ? null : timeScore(ms);
    const score = 0.65 * pitch + 0.35 * (timing == null ? pitch : timing);
    const grade = pitch >= 0.75 && (timing == null || timing >= 0.5) ? 'good' : pitch >= 0.4 ? 'close' : 'off';
    return { sung: true, grade, pitch, cents: Math.round(median(cents)), timing, timingMs: ms, score };
  }

  // Whole run (or a loop): overall marks, a mark per bar, the hardest bars, and plain-words tips.
  function summarize(notes, results, opts) {
    opts = opts || {};
    const k = opts.k || 1;
    const rows = notes.map((n, i) => ({ n, r: results[i] })).filter((x) => x.r);
    if (!rows.length) return null;
    const weight = (n) => Math.min(n.dur / k, 2) + 0.25;
    let wSum = 0, sSum = 0;
    rows.forEach(({ n, r }) => { const w = weight(n); wSum += w; sSum += w * r.score; });
    const sungRows = rows.filter((x) => x.r.sung);
    const timed = sungRows.filter((x) => x.r.timing != null);
    const out = {
      overall: Math.round((100 * sSum) / wSum),
      inTune: sungRows.length ? Math.round(100 * mean(sungRows.map((x) => x.r.pitch))) : 0,
      onTime: timed.length ? Math.round(100 * mean(timed.map((x) => x.r.timing))) : null,
      sung: Math.round((100 * sungRows.length) / rows.length),
      notes: rows.length, missed: rows.length - sungRows.length,
    };
    // Bars
    const bars = new Map();
    rows.forEach(({ n, r }) => {
      if (!bars.has(n.measure)) bars.set(n.measure, { bar: n.measure, w: 0, s: 0, notes: 0 });
      const b = bars.get(n.measure), w = weight(n);
      b.w += w; b.s += w * r.score; b.notes++;
    });
    out.bars = [...bars.values()].sort((a, b) => a.bar - b.bar).map((b) => ({ bar: b.bar, score: Math.round((100 * b.s) / b.w), notes: b.notes }));
    // Hardest stretches: the weakest bars under 75, joined with a weak neighbour, at most three
    const weak = out.bars.filter((b) => b.score < 75).sort((a, b) => a.score - b.score).slice(0, 3);
    const ranges = [];
    weak.sort((a, b) => a.bar - b.bar).forEach((b) => {
      const last = ranges[ranges.length - 1];
      if (last && b.bar - last.to <= 1) { last.to = b.bar; last.score = Math.min(last.score, b.score); }
      else ranges.push({ from: b.bar, to: b.bar, score: b.score });
    });
    out.hardest = ranges.sort((a, b) => a.score - b.score);

    // Tendencies, in plain words
    const tips = [];
    const cents = sungRows.map((x) => x.r.cents);
    const mc = median(cents);
    if (cents.length >= 4 && mc <= -15) tips.push({ kind: 'flat', text: `You tend to sing a little flat (about ${Math.abs(Math.round(mc))} cents under the note). Think "up" as you land on each note.` });
    if (cents.length >= 4 && mc >= 15) tips.push({ kind: 'sharp', text: `You tend to sing a little sharp (about ${Math.round(mc)} cents over the note). Relax and let the note settle.` });
    if (sungRows.length >= 8) {
      const third = Math.floor(sungRows.length / 3);
      const a = median(sungRows.slice(0, third).map((x) => x.r.cents));
      const b = median(sungRows.slice(-third).map((x) => x.r.cents));
      if (b - a <= -20) tips.push({ kind: 'drift-flat', text: `Your pitch sank as you went on (about ${Math.round(a - b)} cents lower by the end). Keep the breath support up through long phrases.` });
      if (b - a >= 20) tips.push({ kind: 'drift-sharp', text: `Your pitch crept up as you went on (about ${Math.round(b - a)} cents higher by the end).` });
      const sorted = sungRows.map((x) => x.n.midi).sort((p, q) => p - q);
      const hiCut = sorted[Math.floor(sorted.length * 0.75)];
      const hi = sungRows.filter((x) => x.n.midi >= hiCut && x.n.midi > sorted[0]);
      const rest = sungRows.filter((x) => !(x.n.midi >= hiCut && x.n.midi > sorted[0]));
      if (hi.length >= 3 && rest.length >= 3) {
        const h = median(hi.map((x) => x.r.cents)), r = median(rest.map((x) => x.r.cents));
        if (h - r <= -20) tips.push({ kind: 'high-flat', text: `Your high notes (${noteName(hiCut)} and up) come out flat compared with the rest. Aim slightly above them.` });
        if (h - r >= 20) tips.push({ kind: 'high-sharp', text: `Your high notes (${noteName(hiCut)} and up) come out sharp compared with the rest.` });
      }
    }
    const ms = timed.map((x) => x.r.timingMs);
    if (ms.length >= 4) {
      const m = median(ms);
      if (m >= 70) tips.push({ kind: 'late', text: `You come in a little late (about ${Math.round(m)} ms after the beat). Breathe before the beat so the note starts on it.` });
      if (m <= -70) tips.push({ kind: 'early', text: `You come in a little early (about ${Math.round(-m)} ms before the beat).` });
    }
    if (out.missed >= Math.max(2, rows.length * 0.15)) tips.push({ kind: 'missed', text: `${out.missed} notes weren't heard. Sing out a bit more, or move closer to the microphone.` });
    if (!tips.length && out.overall >= 85) tips.push({ kind: 'great', text: 'Well in tune and on time. Try it faster, or with your own part turned off.' });
    out.tips = tips;
    return out;
  }

  const api = { buildLines, monophonic, detector, fold, centsOff, scoreNote, summarize, tuneScore, timeScore, noteName, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Practice = api;
})(typeof window !== 'undefined' ? window : globalThis);
