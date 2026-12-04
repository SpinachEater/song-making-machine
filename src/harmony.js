// Auto Harmony: chooses chords for a sung melody and writes harmony parts for it.
//
// 1. The melody (detected notes) is written out with notation.js, which gives the key,
//    the tempo and where each note sits in the bar (in eighth notes, "units").
// 2. Chords: the song is cut into chord slots (half a bar in 4/4 and 6/8, a bar in 3/4 and 2/4).
//    Each candidate chord gets a fit score per slot (how many of the melody notes, weighted
//    by length and by whether they sound on the slot's first beat, are notes of the chord),
//    plus how likely the step from the previous chord is in pop music (I–V–vi–IV, vi–IV–I–V,
//    ii–V–I and friends), plus a nudge to start and end on the home chord. The best path
//    through all slots is found with the Viterbi method.
// 3. Voices, in one of two arrangements:
//    - Pop harmonies: a high harmony (about a third above you) and a low harmony (about a
//      third below), both moving with your words, picked from the chord's notes, plus a bass
//      line on the chord roots.
//    - Choir (SATB): your melody is the soprano (or the tenor for a low voice) and the other
//      three voices fill in the chord with smooth voice leading, no parallel fifths or octaves,
//      root position bass and a full triad whenever possible.
// No dependencies besides notation.js. Works in the browser and in Node (for tests).
(function (root) {
  'use strict';
  const N = typeof module !== 'undefined' && module.exports ? require('./notation.js') : root.Notation;

  const MAJOR = [0, 2, 4, 5, 7, 9, 11];
  const mod = (x, n = 12) => ((x % n) + n) % n;

  // Chords, as steps above the tonic of the major key. Lower-case = minor.
  const CHORDS = [
    { id: 'I', deg: 0, q: 'maj' }, { id: 'ii', deg: 2, q: 'min' }, { id: 'iii', deg: 4, q: 'min' },
    { id: 'IV', deg: 5, q: 'maj' }, { id: 'V', deg: 7, q: 'maj' }, { id: 'vi', deg: 9, q: 'min' },
    { id: 'bVII', deg: 10, q: 'maj', flat: true }, { id: 'II', deg: 2, q: 'maj' }, { id: 'III', deg: 4, q: 'maj' },
    { id: 'iv', deg: 5, q: 'min' }, { id: 'bVI', deg: 8, q: 'maj', flat: true },
  ];
  const BY_ID = Object.fromEntries(CHORDS.map((c) => [c.id, c]));

  // How often each chord follows another in pop songs (rough shares; anything unlisted is rare)
  const NEXT = {
    I: { I: 0.12, IV: 0.28, V: 0.25, vi: 0.22, ii: 0.06, iii: 0.03, bVII: 0.03, II: 0.02, III: 0.02, bVI: 0.02 },
    ii: { V: 0.45, IV: 0.15, I: 0.12, vi: 0.08, ii: 0.1, iii: 0.05 },
    iii: { vi: 0.4, IV: 0.3, ii: 0.1, iii: 0.1, I: 0.05 },
    IV: { I: 0.28, V: 0.28, vi: 0.12, IV: 0.12, ii: 0.08, iv: 0.04, bVII: 0.03 },
    V: { I: 0.38, vi: 0.25, IV: 0.15, V: 0.12, ii: 0.03 },
    vi: { IV: 0.38, V: 0.18, ii: 0.12, I: 0.12, vi: 0.1, iii: 0.05, III: 0.03 },
    bVII: { I: 0.45, IV: 0.3, bVII: 0.1, V: 0.05 },
    II: { V: 0.6, IV: 0.15, II: 0.1 },
    III: { vi: 0.6, IV: 0.2, III: 0.1 },
    iv: { I: 0.6, V: 0.15, iv: 0.1 },
    bVI: { bVII: 0.4, I: 0.2, V: 0.2, IV: 0.1, bVI: 0.1 },
  };

  // Chord styles: which chords are used and how much each is liked
  const STYLES = {
    pop: {
      name: 'Pop', midBarChange: 0.9,
      prior: { I: 0.22, ii: 0.06, iii: 0.03, IV: 0.2, V: 0.2, vi: 0.18, bVII: 0.03, II: 0.02, III: 0.02, iv: 0.02, bVI: 0.02 },
    },
    ballad: {
      name: 'Ballad', midBarChange: 0.45,
      prior: { I: 0.2, ii: 0.1, iii: 0.07, IV: 0.2, V: 0.14, vi: 0.18, bVII: 0.02, II: 0.03, III: 0.04, iv: 0.04, bVI: 0.02 },
    },
    simple: {
      name: 'Three chords', midBarChange: 1.4,
      prior: { I: 0.4, IV: 0.3, V: 0.3 },
    },
  };

  function chordPcs(ch, tonic) {
    const r = mod(tonic + ch.deg);
    return { root: r, third: mod(r + (ch.q === 'maj' ? 4 : 3)), fifth: mod(r + 7) };
  }

  // How well one melody pitch class sits on a chord (1 = chord note, below 0 = clashes)
  function fit(pc, ch, tonic) {
    const t = chordPcs(ch, tonic);
    if (pc === t.root || pc === t.third) return 1;
    if (pc === t.fifth) return 0.85;
    const iv = mod(pc - t.root);
    const inKey = MAJOR.includes(mod(pc - tonic));
    let f;
    if (iv === 2) f = -0.1; // add9: fine in pop
    else if (iv === 10) f = -0.1; // seventh chords (V7, m7)
    else if (iv === 11 && ch.q === 'maj') f = -0.25; // maj7
    else if (iv === 5) f = ch.q === 'min' ? -0.35 : -0.6; // sus4 / 11th
    else if (iv === 9 && ch.q === 'maj') f = -0.3; // sixth
    else f = -0.9;
    return inKey ? f : f - 0.4;
  }

  // The melody in written time: start and length of each note in eighth-note units
  function melodyUnits(music) {
    const mel = [];
    let pos = 0;
    for (const m of music.measures) {
      for (const el of m) {
        if (!el.rest) {
          if (!mel[el.idx]) mel[el.idx] = { midi: el.midi, startU: pos, lenU: 0, idx: el.idx };
          mel[el.idx].lenU += el.units;
        }
        pos += el.units;
      }
    }
    return { mel: mel.filter(Boolean), totalU: pos };
  }

  function slotLength(timeSig, barUnits) {
    return timeSig === '6/8' || barUnits >= 8 ? barUnits / 2 : barUnits;
  }

  // ---------- Chords (Viterbi over chord slots) ----------
  function chooseChords(mel, opts) {
    const { tonic, barUnits, slotU, totalU } = opts;
    const style = STYLES[opts.style] || STYLES.pop;
    const cands = CHORDS.filter((c) => style.prior[c.id]);
    const maxPrior = Math.max(...Object.values(style.prior));
    const nSlots = Math.max(1, Math.ceil(totalU / slotU));
    // emission scores
    const emis = [];
    const filled = [];
    for (let k = 0; k < nSlots; k++) {
      const a = k * slotU, b = a + slotU;
      const row = {};
      let any = false;
      for (const c of cands) {
        let s = 0;
        for (const n of mel) {
          const ov = Math.min(b, n.startU + n.lenU) - Math.max(a, n.startU);
          if (ov <= 0) continue;
          any = true;
          const atStart = n.startU <= a && n.startU + n.lenU > a;
          const w = ov * (atStart ? 1.6 : 1) * (n.startU === a ? 1.15 : 1);
          s += w * fit(mod(n.midi), c, tonic);
        }
        row[c.id] = (3 * s) / slotU;
      }
      emis.push(row);
      filled.push(any);
    }
    let lastFilled = filled.lastIndexOf(true);
    if (lastFilled < 0) lastFilled = 0;
    const logT = (p, c) => Math.log((NEXT[p] && NEXT[p][c]) || 0.015);
    const locked = opts.locked || {};
    const allowed = (k, c) => !locked[k] || locked[k] === c.id;

    const V = [], back = [];
    for (let k = 0; k < nSlots; k++) {
      V.push({}); back.push({});
      const midBar = (k * slotU) % barUnits !== 0;
      for (const c of cands) {
        if (!allowed(k, c)) { V[k][c.id] = -Infinity; continue; }
        let e = emis[k][c.id] + 0.6 * Math.log(style.prior[c.id] / maxPrior);
        if (k === lastFilled) e += c.id === 'I' ? 1.3 : c.id === 'vi' ? 0.6 : c.id === 'IV' ? 0.2 : 0;
        if (k === 0) { V[k][c.id] = e + (c.id === 'I' ? 1 : c.id === 'vi' ? 0.5 : c.id === 'IV' ? 0.3 : 0); continue; }
        let best = -Infinity, arg = null;
        for (const p of cands) {
          const prev = V[k - 1][p.id];
          if (prev === -Infinity) continue;
          let t;
          if (!filled[k]) t = p.id === c.id ? 0 : -50; // nothing sung here: keep the chord
          else if (midBar) t = p.id === c.id ? 0 : -style.midBarChange + logT(p.id, c.id);
          else t = logT(p.id, c.id);
          if (prev + t > best) { best = prev + t; arg = p.id; }
        }
        V[k][c.id] = best + (filled[k] ? e : 0);
        back[k][c.id] = arg;
      }
    }
    let end = null, bestEnd = -Infinity;
    for (const c of cands) if (V[nSlots - 1][c.id] > bestEnd) { bestEnd = V[nSlots - 1][c.id]; end = c.id; }
    const path = new Array(nSlots);
    path[nSlots - 1] = end;
    for (let k = nSlots - 1; k > 0; k--) path[k - 1] = back[k][path[k]];
    // ranked alternatives for each slot (for "change this chord")
    const options = emis.map((row, k) => cands
      .map((c) => ({ id: c.id, fit: row[c.id] }))
      .sort((x, y) => y.fit - x.fit || style.prior[y.id] - style.prior[x.id])
      .map((x) => x.id));
    return { path, options, nSlots };
  }

  // ---------- Names ----------
  const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  function rootName(pc, key, flat) {
    return (flat || key.acc < 0 ? FLATS : SHARPS)[mod(pc)];
  }
  function chordInfo(id, key) {
    const ch = BY_ID[id];
    const r = mod(key.tonic + ch.deg);
    const nm = rootName(r, key, ch.flat);
    return {
      id, root: r, quality: ch.q, pcs: Object.values(chordPcs(ch, key.tonic)),
      name: pretty(nm) + (ch.q === 'min' ? 'm' : ''),
      step: nm[0], alter: nm[1] === '#' ? 1 : nm[1] === 'b' ? -1 : 0, kind: ch.q === 'min' ? 'minor' : 'major',
    };
  }
  const pretty = (s) => s.replace(/#/g, '♯').replace(/b(?=m?$)/, '♭');

  // ---------- Voices ----------
  // Cut melody notes where the chord changes, so every piece has one chord
  function pieces(mel, spans) {
    const out = [];
    for (const n of mel) {
      let a = n.startU;
      const end = n.startU + n.lenU;
      for (const sp of spans) {
        if (sp.endU <= a || sp.startU >= end) continue;
        const b = Math.min(end, sp.endU);
        out.push({ startU: a, lenU: b - a, mel: n.midi, melIdx: n.idx, chord: sp, first: a === n.startU });
        a = b;
        if (a >= end) break;
      }
    }
    return out;
  }
  const inScale = (m, tonic) => MAJOR.includes(mod(m - tonic));

  function popVoices(ps, tonic) {
    const hi = [], lo = [];
    let ph = null, pl = null, lastEnd = -1;
    for (const p of ps) {
      const pcs = p.chord.pcs;
      const isCT = (m) => pcs.includes(mod(m));
      const melCT = isCT(p.mel);
      const phrase = p.startU - lastEnd <= 2; // keep moving smoothly within a phrase
      const third = (m, dir) => { // the scale note a third away
        let x = m, steps = 0;
        while (steps < 2) { x += dir; if (inScale(x, tonic)) steps++; }
        return x;
      };
      const opt = (m, base, dir, prev) => {
        let s = 0;
        if (isCT(m)) s += 3; else if (inScale(m, tonic)) s += 0; else return -Infinity;
        const iv = Math.abs(m - base);
        s += iv === 3 || iv === 4 ? 1.5 : iv === 8 || iv === 9 ? 0.6 : iv === 5 ? 0.3 : iv === 7 ? 0 : -1.5;
        if (!melCT && p.lenU <= 1 && m === third(base, dir)) s += 2.5; // passing note: move in parallel thirds
        if (prev !== null && phrase) s -= 0.35 * Math.abs(m - prev);
        if (m > 81) s -= (m - 81); if (m < 40) s -= (40 - m);
        return s;
      };
      let best = null, bs = -Infinity;
      for (let h = p.mel + 3; h <= p.mel + 9; h++) {
        const sh = opt(h, p.mel, 1, ph);
        if (sh === -Infinity) continue;
        for (let l = p.mel - 9; l <= p.mel - 3; l++) {
          const sl = opt(l, p.mel, -1, pl);
          if (sl === -Infinity) continue;
          let s = sh + sl;
          const set = new Set([mod(h), mod(l), mod(p.mel)]);
          if (set.size === 3 && [...set].every((x) => pcs.includes(x))) s += 1.2; // the three voices make the full chord
          if (mod(h) === mod(l)) s -= 1;
          if (s > bs) { bs = s; best = [h, l]; }
        }
      }
      if (!best) best = [third(p.mel, 1), third(p.mel, -1)];
      hi.push({ startU: p.startU, lenU: p.lenU, midi: best[0] });
      lo.push({ startU: p.startU, lenU: p.lenU, midi: best[1] });
      [ph, pl] = best;
      lastEnd = p.startU + p.lenU;
    }
    return { hi, lo };
  }

  function bassLine(spans, barUnits, lowVoice) {
    const lo = lowVoice ? 36 : 40, hi = lo + 11;
    const out = [];
    let prev = null;
    for (const sp of spans) {
      let a = sp.startU;
      // a new note each bar
      while (a < sp.endU) {
        const b = Math.min(sp.endU, (Math.floor(a / barUnits) + 1) * barUnits);
        let m = lo + mod(sp.root - lo);
        if (prev !== null && m + 12 <= hi + 3 && Math.abs(m + 12 - prev) < Math.abs(m - prev)) m += 12;
        out.push({ startU: a, lenU: b - a, midi: m });
        prev = m; a = b;
      }
    }
    return out;
  }

  const RANGES = { S: [60, 79], A: [55, 74], T: [48, 67], B: [40, 60] };
  function choirVoices(ps, melRole) {
    const roles = ['S', 'A', 'T', 'B'];
    const others = roles.filter((r) => r !== melRole);
    const out = { S: [], A: [], T: [], B: [] };
    let prev = null; // {S,A,T,B}
    let prevChord = null, lastEnd = -1;
    for (const p of ps) {
      const pcs = p.chord.pcs;
      const [root, third, fifth] = pcs;
      const cand = {};
      for (const r of others) {
        cand[r] = [];
        for (let m = RANGES[r][0]; m <= RANGES[r][1]; m++) if (pcs.includes(mod(m))) cand[r].push(m);
      }
      const connected = prev && p.startU - lastEnd <= 2;
      let best = null, bs = Infinity;
      const v = { [melRole]: p.mel };
      const rec = (i) => {
        if (i < others.length) { for (const m of cand[others[i]]) { v[others[i]] = m; rec(i + 1); } return; }
        const { S, A, T, B } = v;
        if (!(S >= A && A >= T && T >= B)) return;
        let c = 0;
        if (S === A) c += 2; if (A === T) c += 2; if (T === B) c += 4;
        if (S - A > 12) c += 4; if (A - T > 12) c += 4; if (T - B > 19) c += 2;
        const all = [S, A, T, B].map((x) => mod(x));
        if (mod(B) === third) c += 3; else if (mod(B) !== root) c += 8;
        if (!all.includes(third)) c += 8;
        if (!all.includes(root)) c += 10;
        if (!all.includes(fifth)) c += 1;
        if (all.filter((x) => x === third).length > 1) c += p.chord.quality === 'min' ? 1 : 2;
        if (!pcs.includes(mod(p.mel))) for (const r of others) { const d = Math.abs(v[r] - p.mel); if (d === 1) c += 5; else if (d === 2) c += 3; }
        if (connected) {
          for (const r of others) { const d = Math.abs(v[r] - prev[r]); c += 0.5 * d + (d > 7 ? 2 : 0); }
          for (let x = 0; x < 4; x++) for (let y = x + 1; y < 4; y++) {
            const a = roles[x], b = roles[y];
            const i0 = mod(prev[a] - prev[b]), i1 = mod(v[a] - v[b]);
            if (prev[a] !== v[a] && prev[b] !== v[b] && i0 === i1 && (i1 === 7 || i1 === 0)) c += 4;
          }
          if (prevChord === p.chord && others.every((r) => v[r] === prev[r])) c -= 1.5;
        } else {
          // a fresh phrase: start near the middle of each range
          for (const r of others) c += 0.08 * Math.abs(v[r] - (RANGES[r][0] + RANGES[r][1]) / 2);
        }
        if (c < bs) { bs = c; best = { ...v }; }
      };
      rec(0);
      if (!best) best = { S: p.mel, A: p.mel, T: p.mel, B: p.mel }; // cannot happen with sane ranges
      for (const r of roles) {
        const list = out[r];
        const last = list[list.length - 1];
        // inner voices hold a note while the chord stays and the melody moves on
        if (r !== melRole && last && last.midi === best[r] && last.startU + last.lenU === p.startU && last.chord === p.chord) last.lenU += p.lenU;
        else list.push({ startU: p.startU, lenU: p.lenU, midi: best[r], chord: p.chord });
      }
      prev = best; prevChord = p.chord; lastEnd = p.startU + p.lenU;
    }
    for (const r of roles) out[r].forEach((n) => delete n.chord);
    return out;
  }

  // ---------- Main entry ----------
  // notes: detected notes ({start, dur, midi}); opts: { timeSig, style, voicing ('pop'|'choir'), locked: {slot: chordId} }
  function arrange(notes, opts) {
    opts = opts || {};
    const timeSig = opts.timeSig || '4/4';
    const music = N.transcribe(notes, { timeSig });
    if (!music.measures.length) return null;
    const { mel, totalU } = melodyUnits(music);
    const key = music.key;
    const barUnits = music.barUnits;
    const slotU = slotLength(timeSig, barUnits);
    const style = STYLES[opts.style] ? opts.style : 'pop';
    const ch = chooseChords(mel, { tonic: key.tonic, barUnits, slotU, totalU, style, locked: opts.locked });
    const slots = ch.path.map((id, k) => ({ k, startU: k * slotU, endU: Math.min(totalU, (k + 1) * slotU), ...chordInfo(id, key), options: ch.options[k] }));
    // join slots with the same chord into spans (a new span at every bar for readability)
    const spans = [];
    for (const s of slots) {
      const last = spans[spans.length - 1];
      if (last && last.id === s.id && s.startU % barUnits !== 0) { last.endU = s.endU; continue; }
      spans.push({ ...s });
    }
    const mids = mel.map((n) => n.midi).sort((a, b) => a - b);
    const median = mids[mids.length >> 1];
    const ps = pieces(mel, spans);
    const voicing = opts.voicing === 'choir' ? 'choir' : 'pop';
    const melodyPart = { id: 'melody', role: 'melody', notes: mel.map((n) => ({ startU: n.startU, lenU: n.lenU, midi: n.midi, melIdx: n.idx })) };
    let parts;
    if (voicing === 'pop') {
      const v = popVoices(ps, key.tonic);
      parts = [
        { ...melodyPart, name: 'Lead (you)' },
        { id: 'high', role: 'harmony', name: 'High harmony', notes: v.hi },
        { id: 'low', role: 'harmony', name: 'Low harmony', notes: v.lo },
        { id: 'bass', role: 'bass', name: 'Bass', notes: bassLine(spans, barUnits, median < 55) },
      ];
    } else {
      const melRole = median >= 62 ? 'S' : 'T';
      const v = choirVoices(ps, melRole);
      const NAMES = { S: 'Soprano', A: 'Alto', T: 'Tenor', B: 'Bass' };
      parts = ['S', 'A', 'T', 'B'].map((r) => r === melRole
        ? { ...melodyPart, name: NAMES[r] + ' (you)', voice: r }
        : { id: r, role: r === 'B' ? 'bass' : 'harmony', name: NAMES[r], voice: r, notes: v[r] });
    }
    for (const p of parts) {
      const ms = p.notes.map((n) => n.midi).sort((a, b) => a - b);
      const med = ms.length ? ms[ms.length >> 1] : 60;
      p.clef = p.voice === 'T' ? 'treble8' : p.voice === 'B' || med < 57 ? 'bass' : 'treble';
    }
    // Minor if the song settles on the vi chord (relative minor)
    const lastId = slots.filter((s) => mel.some((n) => n.startU < s.endU && n.startU + n.lenU > s.startU)).pop()?.id;
    const minor = lastId === 'vi' && (slots[0].id === 'vi' || mod(mel[mel.length - 1].midi - key.tonic) === 9);
    const keyName = minor ? pretty(rootName(key.tonic + 9, key)) + ' minor' : pretty(key.name) + ' major';
    return {
      music, key, keyName, mode: minor ? 'minor' : 'major', bpm: music.bpm, eighth: music.eighth, timeSig, barUnits, slotU, totalU,
      style, voicing, slots, spans, parts, mel,
    };
  }

  // A score for musicxml.js (toScoreXML): every part laid out in bars, chord symbols over the first part
  function toScore(arr, title) {
    const parts = arr.parts.map((p) => {
      const ev = [];
      let pos = 0;
      for (const n of p.notes) {
        if (n.startU > pos) ev.push({ idx: -1, rest: true, units: n.startU - pos });
        ev.push({ idx: 0, midi: n.midi, units: n.lenU });
        pos = n.startU + n.lenU;
      }
      if (pos < arr.totalU) ev.push({ idx: -1, rest: true, units: arr.totalU - pos });
      return { name: p.name, clef: p.clef, measures: N.layout(ev, arr.barUnits, arr.key) };
    });
    const chords = arr.spans.map((s) => ({ bar: Math.floor(s.startU / arr.barUnits), at: s.startU % arr.barUnits, step: s.step, alter: s.alter, kind: s.kind }));
    return { title, key: arr.key, mode: arr.mode, timeSig: arr.timeSig, bpm: arr.bpm, barUnits: arr.barUnits, parts, chords };
  }

  // A chord in close position around middle C, and its root at the bottom of the bass
  function chordVoicing(sp) {
    const notes = sp.pcs.map((pc) => 57 + ((pc - 57) % 12 + 12) % 12).sort((x, y) => x - y);
    return { bass: 36 + ((sp.root - 36) % 12 + 12) % 12, chord: notes };
  }

  // The piano part of the chord style, on the grid: [{ u, lenU, midi, vel }] (lengths may be
  // fractional, so notes ring on or stop short of the next beat). Pop and Three chords play the
  // chord on every beat with the bass on the strong beats; Ballad plays a bass note on each bar and
  // the chord broken into eighths. Shared by playback, the .wav mix and the MIDI file.
  function accompaniment(arr) {
    const out = [];
    const beatU = arr.timeSig === '6/8' ? 3 : 2;
    for (const sp of arr.spans) {
      const v = chordVoicing(sp);
      for (let u = sp.startU; u < sp.endU; u += arr.style === 'ballad' ? 1 : beatU) {
        const inBar = u % arr.barUnits;
        if (arr.style === 'ballad') {
          const step = u - sp.startU;
          if (step === 0 || inBar === 0) out.push({ u, lenU: Math.min(sp.endU, u + arr.barUnits) - u, midi: v.bass, vel: 0.55 });
          const arp = [v.chord[0], v.chord[1], v.chord[2], v.chord[1] + 12, v.chord[2], v.chord[1]];
          out.push({ u, lenU: 2, midi: arp[step % arp.length], vel: 0.3 });
        } else {
          const strong = inBar === 0 || (arr.barUnits === 8 && inBar === 4);
          const len = Math.min(sp.endU, u + beatU) - u;
          if (strong) out.push({ u, lenU: len * 1.8, midi: arr.style === 'simple' && inBar !== 0 ? v.bass + 7 : v.bass, vel: 0.55 });
          v.chord.forEach((m) => out.push({ u, lenU: len * 0.85, midi: m, vel: strong ? 0.3 : 0.22 }));
        }
      }
    }
    return out;
  }

  // A song for midi.js (MidiFile.write), in written time at a steady tempo: every part on its own
  // track (the lead on piano, the backing voices as choir "aahs", as in the .mxl), then the piano.
  function toMidiSong(arr, title) {
    const tracks = arr.parts.map((p, i) => ({
      name: p.name,
      program: i === 0 ? 0 : 52,
      notes: p.notes.map((n) => ({ u: n.startU, lenU: n.lenU, midi: n.midi, vel: i === 0 ? 0.85 : 0.7 })),
    }));
    tracks.push({ name: 'Piano (chords)', program: 0, notes: accompaniment(arr) });
    return { title, bpm: arr.bpm, timeSig: arr.timeSig, key: { acc: arr.key.acc, minor: arr.mode === 'minor' }, tracks };
  }

  const api = { arrange, toScore, toMidiSong, accompaniment, chordVoicing, chooseChords, fit, melodyUnits, STYLES, CHORDS, pretty };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Harmony = api;
})(typeof window !== 'undefined' ? window : globalThis);
