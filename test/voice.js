// A realistic test singer, for measuring the pitch finder and Clean up.
// Glottal pulses with jitter, shimmer and breath go through vowel formants. Syllables are
// joined by consonants. The voice scoops into notes, slides, sags at note ends, adds vibrato and
// drifts flat. A room, background noise and a phone microphone (which loses the lowest
// frequencies) are added on top.
// It returns the true pitch at any moment and the notes that were meant, so tests can score
// the pitch track and the notes found. Used by tests only; nothing here ships in the app.
'use strict';

const SR = 16000;
const CR = 1000; // control rate (values per second) for pitch, loudness and formants

function rng(seed) {
  let s = seed >>> 0 || 1;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  u.gauss = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  return u;
}

// Formants (Hz) and bandwidths of an adult male voice; higher voices scale them up
const VOWELS = {
  a: [[730, 90], [1090, 110], [2440, 160], [3400, 250]],
  e: [[530, 70], [1840, 100], [2480, 150], [3500, 250]],
  i: [[270, 60], [2290, 100], [3010, 170], [3700, 250]],
  o: [[570, 80], [840, 100], [2410, 150], [3400, 250]],
  u: [[300, 60], [870, 90], [2240, 150], [3300, 250]],
  m: [[250, 50], [1100, 400], [2300, 500], [3300, 600]], // humming with the mouth closed
};
// Consonants before a syllable. `voice` is how much the voice keeps sounding (0 = it stops),
// `hiss` the noise, `closure` the silent part of a stop ("t", "b") before its burst.
const CONS = {
  t: { dur: 0.07, voice: 0, hiss: 0.5, centre: 4000, closure: 0.04 },
  k: { dur: 0.08, voice: 0, hiss: 0.4, centre: 2500, closure: 0.05 },
  p: { dur: 0.07, voice: 0, hiss: 0.35, centre: 1200, closure: 0.05 },
  s: { dur: 0.11, voice: 0, hiss: 0.9, centre: 5500, closure: 0 },
  f: { dur: 0.09, voice: 0, hiss: 0.3, centre: 4500, closure: 0 },
  h: { dur: 0.07, voice: 0, hiss: 0.35, centre: 1500, closure: 0 },
  b: { dur: 0.06, voice: 0.08, hiss: 0.25, centre: 1000, closure: 0.045 },
  d: { dur: 0.06, voice: 0.08, hiss: 0.3, centre: 3500, closure: 0.04 },
  g: { dur: 0.07, voice: 0.08, hiss: 0.3, centre: 2200, closure: 0.05 },
  v: { dur: 0.07, voice: 0.3, hiss: 0.2, centre: 4000, closure: 0 },
  z: { dur: 0.09, voice: 0.3, hiss: 0.5, centre: 5000, closure: 0 },
  l: { dur: 0.06, voice: 0.3 },
  n: { dur: 0.07, voice: 0.25 },
  m: { dur: 0.07, voice: 0.2 },
  r: { dur: 0.06, voice: 0.45 },
  w: { dur: 0.06, voice: 0.4 },
  j: { dur: 0.05, voice: 0.45 },
  '': { dur: 0, voice: 1 }, // straight on, vowel to vowel
};

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const parse = (s) => s.trim().split(/\s+/).map((x) => {
  const m = x.match(/^([A-G]#?)(-?\d)$/);
  return 12 * (+m[2] + 1) + NAMES.indexOf(m[1]);
});
const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);

// Sing a melody.
//   notes: [{midi, beats, vowel?, cons?}] or midi numbers; o: how the singer sings (see defaults)
// Returns {samples, sr, notes: [{start, end, midi}], pitchAt(t) -> midi|NaN, careAt(t) -> bool}
function sing(notes, o = {}) {
  o = {
    seed: 1, bpm: 100, formants: 1.0, // 1 man, 1.17 woman, 1.3 child
    vowels: 'm', cons: 'm',           // per syllable: a letter, or a string to cycle through
    legato: 0.15,                     // chance a note is joined to the last with no consonant
    breath: 0.04, jitter: 0.005, shimmer: 0.04,
    intonation: 0.15,                 // how far notes land from true (st, standard deviation)
    scoop: 0.8, scoopP: 0.7,          // depth (st) and chance of scooping up into a note
    slide: 0.12,                      // glide time between joined notes (s)
    sag: 0.4,                         // drop in pitch at note ends (st)
    vibrato: 0.35, vibRate: 5.6,      // peak depth (st) of vibrato on notes held long enough
    wander: 0.06,                     // slow random wander within notes (st)
    drift: 0,                         // whole take goes flat/sharp by this much (st)
    crackP: 0, fryP: 0,               // voice cracks within a note, and creaky phrase ends
    noise: 35,                        // background noise, dB below the voice
    hum50: 0,                         // mains hum level (dB below voice); 0 = none
    reverb: 0.06,                     // room echo level (0.06: phone near the mouth at home)
    phone: 0,                         // phone microphone: cuts below this many Hz (0 = off)
    level: 0.35, clip: 0,
    ...o,
  };
  const rand = rng(o.seed);
  const g = rand.gauss;
  const beat = 60 / o.bpm;
  const list = notes.map((n) => (typeof n === 'number' ? { midi: n, beats: 1 } : n));
  const pick = (spec, i) => (spec.length === 1 ? spec : spec[i % spec.length]);

  // ---- Plan the timeline: consonant, then the vowel holding the note
  const plan = [];
  let t = 0.25;
  list.forEach((n, i) => {
    const slot = (n.beats || 1) * beat;
    const joined = i > 0 && !n.rest && (n.cons === '' || (n.cons === undefined && rand() < o.legato));
    const cname = n.cons !== undefined ? n.cons : joined ? '' : pick(o.cons, i);
    const c = CONS[cname] || CONS[''];
    const cdur = joined ? 0 : c.dur * (0.8 + 0.4 * rand());
    const vowel = n.vowel || pick(o.vowels, i);
    const ends = i + 1 < list.length ? list[i + 1] : null;
    // detached notes stop a little early; the next consonant eats into this slot
    const nextJoined = ends && ends.cons === '';
    const release = nextJoined ? 0 : Math.min(0.25 * slot, 0.05 + 0.08 * rand());
    if (n.rest) { t += slot; return; }
    plan.push({
      midi: n.midi, cname, c, cdur, vowel, joined,
      cStart: t - cdur, vStart: t, vEnd: t + slot - release,
      off: g() * o.intonation, vib: o.vibrato * (0.6 + 0.8 * rand()), vibRate: o.vibRate * (0.92 + 0.16 * rand()),
      scoop: rand() < o.scoopP ? -(0.25 + rand()) * o.scoop : 0, sag: -o.sag * rand(),
      crack: rand() < o.crackP ? 0.3 + 0.4 * rand() : -1,
    });
    t += slot;
  });
  // a little air at the end
  const total = t + 0.4;
  const nC = Math.ceil(total * CR);

  // ---- Control tracks (1 ms): pitch, voice level, hiss level/colour, formant scale/vowel, care
  const pitch = new Float32Array(nC).fill(NaN); // what the voice is actually doing
  const voice = new Float32Array(nC);
  const hiss = new Float32Array(nC);
  const hissHz = new Float32Array(nC).fill(3000);
  const vowelIx = new Float32Array(nC); // index into VOWEL_LIST, blended
  const care = new Uint8Array(nC);      // 1 where scoring pitch is fair
  const fry = new Uint8Array(nC);
  const VOWEL_LIST = Object.keys(VOWELS);
  const driftAt = (tt) => (o.drift * tt) / total;

  let wanderV = 0;
  for (let k = 0; k < plan.length; k++) {
    const p = plan[k];
    const prev = plan[k - 1];
    const a = Math.max(0, Math.round(p.cStart * CR)), b = Math.round(p.vStart * CR), e = Math.min(nC, Math.round(p.vEnd * CR));
    const target = p.midi + p.off;
    // consonant
    for (let i = a; i < b; i++) {
      const u = (i - a) / Math.max(1, b - a);
      const inClosure = (i - a) / CR < (p.c.closure || 0);
      vowelIx[i] = VOWEL_LIST.indexOf(p.vowel);
      if (p.c.voice > 0) {
        voice[i] = p.c.voice;
        // pitch moves towards the new note while the voice keeps going
        const from = prev && Math.round(prev.vEnd * CR) >= a - 2 ? pitch[Math.max(0, a - 1)] : target + p.scoop;
        const to = target + p.scoop;
        pitch[i] = (isNaN(from) ? to : from + (to - from) * (0.5 - 0.5 * Math.cos(Math.PI * u))) + driftAt(i / CR);
        vowelIx[i] = VOWEL_LIST.indexOf('lrwj'.includes(p.cname) ? 'e' : 'm');
      }
      if (p.c.hiss && !inClosure) {
        const after = (u - (p.c.closure || 0) / Math.max(1e-3, (b - a) / CR)) / Math.max(1e-3, 1 - (p.c.closure || 0) / Math.max(1e-3, (b - a) / CR));
        hiss[i] = p.c.hiss * Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, after) * 0.95 + 0.05)));
        hissHz[i] = p.c.centre;
      }
    }
    // vowel
    const len = e - b;
    const glide = p.joined && prev ? Math.round(o.slide * CR * (0.6 + 0.8 * rand())) : 0;
    const startPitch = p.joined && prev && !isNaN(pitch[b - 1]) ? pitch[b - 1] - driftAt((b - 1) / CR) : null;
    for (let i = b; i < e; i++) {
      const tt = (i - b) / CR;
      const u = (i - b) / Math.max(1, len);
      wanderV = 0.995 * wanderV + 0.0016 * g();
      let m = target + wanderV * (o.wander / 0.02);
      if (startPitch !== null && i - b < glide) {
        const s = (i - b) / glide;
        m = startPitch + (target - startPitch) * (0.5 - 0.5 * Math.cos(Math.PI * s));
      } else if (p.scoop) {
        m += p.scoop * Math.exp(-tt / 0.045);
      }
      const vibOn = Math.min(1, Math.max(0, (tt - 0.22) / 0.25));
      m += p.vib * vibOn * Math.sin(2 * Math.PI * p.vibRate * tt + 0.3 * Math.sin(2 * Math.PI * 0.7 * tt));
      const tail = (e - i) / CR;
      if (tail < 0.12) m += p.sag * (1 - tail / 0.12) * (1 - tail / 0.12);
      if (p.crack > 0 && Math.abs(u - p.crack) < 0.025 && len > 300) { m += 12; care[i] = 0; }
      pitch[i] = m + driftAt(i / CR);
      // a voiced consonant flows straight into the vowel; otherwise the vowel starts from silence
      const from = p.c.voice > 0 && p.cdur > 0 ? p.c.voice : 0;
      const env = Math.min(from + (1 - from) * Math.min(1, tt / 0.04), tail / 0.06) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 1.3 * tt + k));
      voice[i] = Math.max(voice[i], env * (1 + 0.04 * vibOn * Math.sin(2 * Math.PI * p.vibRate * tt)));
      vowelIx[i] = VOWEL_LIST.indexOf(p.vowel);
      // scoring: skip the very edges of each sound, cracks and the first instants of slides
      care[i] = (p.crack > 0 && Math.abs(u - p.crack) < 0.04) ? 0 : (tt > 0.03 && tail > 0.04) ? 1 : 0;
    }
    // creaky (fry) end of a phrase: the voice drops into irregular low pulses
    const phraseEnd = !plan[k + 1] || plan[k + 1].cStart - p.vEnd > 0.15;
    if (phraseEnd && rand() < o.fryP && len > 300) {
      for (let i = Math.max(b, e - 150); i < e; i++) { fry[i] = 1; care[i] = 0; }
    }
  }
  // breaths between phrases (unvoiced hiss)
  for (let k = 0; k + 1 < plan.length; k++) {
    const gap = plan[k + 1].cStart - plan[k].vEnd;
    if (gap > 0.25) {
      const a = Math.round((plan[k].vEnd + 0.05) * CR), b = Math.round((plan[k + 1].cStart - 0.05) * CR);
      for (let i = a; i < b; i++) { hiss[i] = Math.max(hiss[i], 0.12 * Math.sin(Math.PI * (i - a) / (b - a))); hissHz[i] = 1200; }
    }
  }

  // ---- Synthesis at audio rate
  const n = Math.round(total * SR);
  const out = new Float32Array(n);
  let phase = 0, periodMul = 1, ampMul = 1;
  let prevFlow = 0;
  const res = [0, 1, 2, 3].map(() => ({ y1: 0, y2: 0 }));
  const hres = { y1: 0, y2: 0 };
  const fryState = { skip: false };
  const formantAt = (ix, j) => {
    const lo = Math.floor(ix), hi = Math.min(VOWEL_LIST.length - 1, lo + 1), f = ix - lo;
    const A = VOWELS[VOWEL_LIST[lo]][j], B = VOWELS[VOWEL_LIST[hi]][j];
    return [(A[0] * (1 - f) + B[0] * f) * o.formants, A[1] * (1 - f) + B[1] * f];
  };
  // vowel changes glide over ~40 ms
  const vSmooth = new Float32Array(nC);
  for (let i = 0, v = vowelIx[0]; i < nC; i++) { v += (vowelIx[i] - v) * 0.05; vSmooth[i] = v; }
  let coef = null, coefAt = -1;
  for (let s = 0; s < n; s++) {
    const ci = Math.min(nC - 1, Math.floor((s / SR) * CR));
    if (ci !== coefAt) {
      coefAt = ci;
      // high notes: singers open up so the first formant stays at or above the pitch
      const f0Here = isNaN(pitch[ci]) ? 0 : midiToHz(pitch[ci]);
      coef = [0, 1, 2, 3].map((j) => {
        let [F, BW] = formantAt(vSmooth[ci], j);
        if (j === 0 && F < f0Here * 1.1) F = f0Here * 1.1;
        const C = -Math.exp((-2 * Math.PI * BW) / SR);
        const B = 2 * Math.exp((-Math.PI * BW) / SR) * Math.cos((2 * Math.PI * Math.min(F, SR * 0.45)) / SR);
        return [1 - B - C, B, C];
      });
    }
    const v = voice[ci];
    let exc = 0;
    if (v > 0 && !isNaN(pitch[ci])) {
      const f0 = midiToHz(pitch[ci]) * periodMul;
      phase += f0 / SR;
      if (phase >= 1) {
        phase -= 1;
        periodMul = 1 + o.jitter * g();
        ampMul = 1 + o.shimmer * g();
        if (fry[ci]) { fryState.skip = !fryState.skip; periodMul *= 1.6 + 0.6 * rand(); }
      }
      // Rosenberg glottal flow: opening 40% of the cycle, closing 16%, then closed
      const ph = phase;
      const flow = ph < 0.4 ? 0.5 * (1 - Math.cos((Math.PI * ph) / 0.4)) : ph < 0.56 ? Math.cos((Math.PI / 2) * ((ph - 0.4) / 0.16)) : 0;
      const dflow = flow - prevFlow; // lip radiation: the derivative of the flow
      prevFlow = flow;
      const amp = v * ampMul * (fry[ci] ? 0.5 : 1);
      exc = amp * (dflow * 9 + o.breath * (0.3 + flow) * g());
    } else {
      prevFlow = 0;
      phase = 0;
    }
    // vocal tract: four formant resonators in series
    let y = exc;
    for (let j = 0; j < 4; j++) {
      const [A, B, C] = coef[j];
      const r = res[j];
      const yy = A * y + B * r.y1 + C * r.y2;
      r.y2 = r.y1; r.y1 = yy; y = yy;
    }
    // consonant hiss: noise through one wide resonance
    if (hiss[ci] > 0) {
      const F = hissHz[ci], BW = F * 0.6;
      const C = -Math.exp((-2 * Math.PI * BW) / SR), B = 2 * Math.exp((-Math.PI * BW) / SR) * Math.cos((2 * Math.PI * Math.min(F, SR * 0.45)) / SR);
      const yy = (1 - B - C) * g() * hiss[ci] * 0.25 + B * hres.y1 + C * hres.y2;
      hres.y2 = hres.y1; hres.y1 = yy; y += yy;
    }
    out[s] = y;
  }

  // ---- Room: a small Schroeder reverb
  if (o.reverb > 0) {
    const combs = [1116, 1188, 1277, 1356].map((d) => ({ buf: new Float32Array(Math.round((d * SR) / 44100)), i: 0, fb: 0.78 }));
    const aps = [556, 441].map((d) => ({ buf: new Float32Array(Math.round((d * SR) / 44100)), i: 0 }));
    for (let s = 0; s < n; s++) {
      const x = out[s];
      let w = 0;
      for (const c of combs) { const yv = c.buf[c.i]; c.buf[c.i] = x + yv * c.fb; c.i = (c.i + 1) % c.buf.length; w += yv; }
      for (const a of aps) { const yv = a.buf[a.i]; const z = -w + yv; a.buf[a.i] = w + yv * 0.5; a.i = (a.i + 1) % a.buf.length; w = z; }
      out[s] = x + o.reverb * 0.25 * w;
    }
  }

  // ---- Level, then noise relative to the voice
  let pk = 0, e2 = 0, cnt = 0;
  for (let s = 0; s < n; s++) {
    pk = Math.max(pk, Math.abs(out[s]));
    if (voice[Math.min(nC - 1, Math.floor((s / SR) * CR))] > 0.5) { e2 += out[s] * out[s]; cnt++; }
  }
  const gain = o.level / (pk || 1);
  const voiceRms = Math.sqrt(e2 / Math.max(1, cnt)) * gain;
  const noiseRms = voiceRms * Math.pow(10, -o.noise / 20);
  let pinkA = 0;
  for (let s = 0; s < n; s++) {
    pinkA = 0.97 * pinkA + 0.03 * g() * 5.7; // brownish-pink rumble plus white hiss
    let x = out[s] * gain + noiseRms * 0.7 * (0.6 * pinkA + 0.8 * g());
    if (o.hum50) x += voiceRms * Math.pow(10, -o.hum50 / 20) * (Math.sin((2 * Math.PI * 50 * s) / SR) + 0.5 * Math.sin((2 * Math.PI * 150 * s) / SR));
    out[s] = x;
  }
  // ---- Phone microphone: second-order high-pass (loses the lowest fundamentals)
  if (o.phone > 0) {
    const w0 = (2 * Math.PI * o.phone) / SR, al = Math.sin(w0) / (2 * 0.707), cw = Math.cos(w0);
    const b0 = (1 + cw) / 2, b1 = -(1 + cw), b2 = (1 + cw) / 2, a0 = 1 + al, a1 = -2 * cw, a2 = 1 - al;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let s = 0; s < n; s++) {
      const x = out[s];
      const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      x2 = x1; x1 = x; y2 = y1; y1 = y; out[s] = y;
    }
  }
  if (o.clip) for (let s = 0; s < n; s++) out[s] = Math.max(-o.clip, Math.min(o.clip, out[s]));

  // ---- Answers
  const truth = plan.map((p) => ({ start: p.vStart, end: p.vEnd, midi: p.midi }));
  const pitchAt = (tt) => {
    const i = Math.round(tt * CR);
    if (i < 0 || i >= nC) return NaN;
    return voice[i] > 0.15 && !isNaN(pitch[i]) ? pitch[i] : NaN;
  };
  // Fair to score: steady voice (well inside a sound) or clear silence/unvoiced well away from voice
  const careAt = (tt) => {
    const i = Math.round(tt * CR);
    if (i < 0 || i >= nC) return false;
    for (let k = Math.max(0, i - 25); k <= Math.min(nC - 1, i + 25); k++) {
      const vk = voice[k] > 0.15 && !isNaN(pitch[k]);
      const vi = voice[i] > 0.15 && !isNaN(pitch[i]);
      if (vk !== vi) return false; // near a voicing edge
    }
    if (voice[i] > 0.15 && !isNaN(pitch[i])) return care[i] === 1 || !fry[i];
    return true;
  };
  return { samples: out, sr: SR, notes: truth, pitchAt, careAt, plan, driftAt };
}

// ---- Scoring

// Frame scores in the MIREX style. est: [{t, midi|null}]
// Whistle register: the very top of the highest voices (up to G7 and beyond). Nearly a pure
// tone with a touch of the 2nd harmonic, scoops into notes, vibrato, breath noise and
// optionally room echo. Same answers as sing().
//   notes: [{midi, beats}] or midi numbers; o: {seed, bpm, h2, h3, vibrato, scoop, gap (s, 0 = joined),
//   breath, noise (dB below the voice), reverb}
function whistle(notes, o = {}) {
  o = { seed: 1, bpm: 120, h2: 0.08, h3: 0, vibrato: 0.25, vibRate: 5.8, scoop: 0.5, gap: 0.08, breath: 0.03, noise: 40, reverb: 0, level: 0.3, ...o };
  const rand = rng(o.seed), g = rand.gauss;
  const list = notes.map((n) => (typeof n === 'number' ? { midi: n, beats: 1 } : n));
  const beat = 60 / o.bpm;
  const pre = Math.round(0.25 * SR), total = pre + Math.round((list.reduce((a, n) => a + (n.beats || 1) * beat, 0) + 0.3) * SR);
  const out = new Float32Array(total), ref = new Float32Array(total).fill(NaN), on = new Uint8Array(total);
  const truth = [];
  let s = pre, ph = 0;
  list.forEach((n, idx) => {
    const len = Math.round((n.beats || 1) * beat * SR), gap = Math.min(Math.round(o.gap * SR), len >> 2);
    const joined = o.gap === 0 && idx > 0;
    const off = 0.05 * g(), vib = o.vibrato * (0.7 + 0.6 * rand()), sc = joined ? 0 : -o.scoop * (0.5 + rand());
    truth.push({ start: s / SR, end: (s + len - gap) / SR, midi: n.midi });
    for (let i = 0; i < len - gap; i++, s++) {
      const t = i / SR, rest = (len - gap - i) / SR;
      const m = n.midi + off + (t < 0.06 ? sc * (1 - t / 0.06) : 0) + vib * Math.sin(2 * Math.PI * o.vibRate * t) * Math.min(1, t / 0.2);
      const f = 440 * Math.pow(2, (m - 69) / 12);
      ph += (2 * Math.PI * f) / SR;
      let x = Math.sin(ph);
      if (2 * f < SR / 2) x += o.h2 * Math.sin(2 * ph + 0.3);
      if (3 * f < SR / 2) x += o.h3 * Math.sin(3 * ph + 1);
      const env = joined ? Math.min(1, rest / 0.03) : Math.min(1, t / 0.02, rest / 0.03);
      out[s] = env * (x + o.breath * g());
      ref[s] = m; on[s] = 1;
    }
    s += gap;
  });
  if (o.reverb > 0) for (const [ms, a] of [[23, 0.5], [41, 0.35], [67, 0.25], [97, 0.15]]) {
    const dl = Math.round((ms * SR) / 1000);
    for (let i = total - 1; i >= dl; i--) out[i] += o.reverb * a * out[i - dl];
  }
  let pk = 0;
  for (let i = 0; i < total; i++) pk = Math.max(pk, Math.abs(out[i]));
  const noise = (o.level / Math.SQRT2) * Math.pow(10, -o.noise / 20);
  for (let i = 0; i < total; i++) out[i] = (out[i] * o.level) / (pk || 1) + noise * g();
  const at = (tt) => Math.round(tt * SR);
  const pitchAt = (tt) => { const i = at(tt); return i >= 0 && i < total ? ref[i] : NaN; };
  // fair to score: not within 30 ms of a note's start or end
  const careAt = (tt) => {
    const i = at(tt), w = Math.round(0.03 * SR);
    if (i < 0 || i >= total) return false;
    for (const k of [i - w, i + w]) if ((k >= 0 && k < total ? on[k] : 0) !== on[i]) return false;
    return true;
  };
  return { samples: out, sr: SR, notes: truth, pitchAt, careAt };
}

function scoreFrames(v, est) {
  let voicedRef = 0, unvoicedRef = 0, hit = 0, chroma = 0, octave = 0, vRecall = 0, vFalse = 0;
  const errs = [];
  for (const f of est) {
    if (!v.careAt(f.t)) continue;
    const ref = v.pitchAt(f.t);
    const has = f.midi !== null && f.midi !== undefined && !isNaN(f.midi);
    if (isNaN(ref)) { unvoicedRef++; if (has) vFalse++; continue; }
    voicedRef++;
    if (!has) continue;
    vRecall++;
    const d = f.midi - ref;
    if (Math.abs(d) <= 0.5) { hit++; errs.push(Math.abs(d) * 100); }
    const dc = ((d % 12) + 18) % 12 - 6;
    if (Math.abs(dc) <= 0.5) chroma++;
    if (Math.abs(d) > 0.5 && Math.abs(dc) <= 0.5) octave++;
  }
  errs.sort((a, b) => a - b);
  return {
    rpa: hit / Math.max(1, voicedRef),          // pitch right (within 50 cents), of voiced frames
    rca: chroma / Math.max(1, voicedRef),       // same, ignoring octave
    octave: octave / Math.max(1, voicedRef),    // octave slips
    vr: vRecall / Math.max(1, voicedRef),       // voiced frames heard as voiced
    vfa: vFalse / Math.max(1, unvoicedRef),     // silence/consonants mistaken for voice
    cents: errs.length ? errs[errs.length >> 1] : NaN, // median error when right
    cents90: errs.length ? errs[Math.floor(errs.length * 0.9)] : NaN,
  };
}

// Note scores: a found note matches a meant note when the pitch is the same and it starts
// within `tol` seconds. Returns precision, recall, F and the edit distance of the pitch lists.
function scoreNotes(truth, found, tol = 0.12) {
  const used = new Set();
  let match = 0;
  for (const n of truth) {
    let best = -1, bd = Infinity;
    found.forEach((m, j) => {
      if (used.has(j) || m.midi !== n.midi) return;
      const d = Math.abs(m.start - n.start);
      if (d <= tol && d < bd) { bd = d; best = j; }
    });
    if (best >= 0) { used.add(best); match++; }
  }
  const p = match / Math.max(1, found.length), r = match / Math.max(1, truth.length);
  return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0, edits: editDistance(truth.map((x) => x.midi), found.map((x) => x.midi)) };
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// 16-bit PCM WAV reader (mono or the first channel), for real recordings in local checks.
function readWav(buf) {
  let p = 12, fmt = null, data = null;
  while (p + 8 <= buf.length) {
    const id = buf.toString('ascii', p, p + 4), size = buf.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { ch: buf.readUInt16LE(p + 10), sr: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    if (id === 'data') data = buf.subarray(p + 8, p + 8 + size);
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error('need 16-bit PCM wav');
  const n = Math.floor(data.length / (2 * fmt.ch));
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * 2 * fmt.ch) / 32768;
  return { samples: x, sr: fmt.sr };
}

// Plain resampler (linear interpolation after a moving-average low-pass), enough for tests
function resample(x, from, to) {
  if (from === to) return x;
  const r = from / to;
  const k = Math.max(1, Math.round(r));
  const lp = new Float32Array(x.length);
  let acc = 0;
  for (let i = 0; i < x.length; i++) { acc += x[i]; if (i >= k) acc -= x[i - k]; lp[i] = acc / Math.min(i + 1, k); }
  const n = Math.floor(x.length / r);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = i * r + (k - 1) / 2, a = Math.floor(s), f = s - a;
    y[i] = (lp[a] || 0) * (1 - f) + (lp[a + 1] || 0) * f;
  }
  return y;
}

module.exports = { sing, whistle, scoreFrames, scoreNotes, editDistance, readWav, resample, parse, midiToHz, hzToMidi, VOWELS, CONS, SR, rng };
