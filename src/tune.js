// Pitch correction the way music producers use it, kept forgiving and natural.
//   - Melodyne-style, note by note: move each note's centre onto its target (Pitch centre %),
//     straighten slow wandering inside the note (Drift %), keep or calm the vibrato.
//   - Auto-Tune-style feel: Retune speed (how quickly a note is pulled onto pitch, so scoops
//     and slides survive at natural speeds), Flex (small deviations are left alone) and
//     Humanize (long held notes keep more of their own movement).
//   - A voice retuner (TD-PSOLA) that plays the corrected pitch line in the singer's own voice.
// Works in the browser and in Node (for tests). Needs only the frames and notes from engine.js.
(function (root) {
  'use strict';

  // Presets from untouched to the hard, robotic effect. Every value can be fine-tuned.
  //   centre   0..1    share of each note's offset from its target that is corrected
  //   drift    0..1    share of slow wandering within a note that is straightened
  //   vibrato  0..1    share of vibrato (and fast wobble) that is kept
  //   speed    ms      retune speed: how long a fresh note takes to be pulled onto pitch
  //   flex     cents   deviations around this size are mostly left alone
  //   humanize 0..1    long held notes keep this much more of their natural drift
  const PRESETS = {
    off:     { centre: 0,    drift: 0,    vibrato: 1,   speed: 0,   flex: 0,  humanize: 0 },
    gentle:  { centre: 0.7,  drift: 0.2,  vibrato: 1,   speed: 140, flex: 12, humanize: 0.6 },
    natural: { centre: 1,    drift: 0.4,  vibrato: 1,   speed: 70,  flex: 6,  humanize: 0.4 },
    tight:   { centre: 1,    drift: 0.8,  vibrato: 0.6, speed: 25,  flex: 0,  humanize: 0.1 },
    hard:    { centre: 1,    drift: 1,    vibrato: 0,   speed: 0,   flex: 0,  humanize: 0 },
  };
  const LEVELS = ['off', 'gentle', 'natural', 'tight', 'hard'];

  function settingsFor(level) {
    return { level, ...(PRESETS[level] || PRESETS.natural), reference: 'voice' };
  }

  const smoothstep = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

  // Where each note should land (absolute MIDI, fractional). 'voice' follows the singer's own
  // tuning (which may drift slowly over a long song); 'a440' is standard concert pitch.
  function targetOf(note, reference) {
    return reference === 'a440' ? note.midi : note.midi + (note.tuning || 0) / 100;
  }

  // Corrected pitch line for a recording.
  //   frames: from HumEngine (t, midi|null); notes: from HumEngine.framesToNotes
  //   s: settings (a preset plus any fine-tuning); s.scale: the key's notes as pitch classes
  //      (0 = C), which the hard tune steps through on big slides (default: every semitone)
  // Returns {pitch: Float32Array (corrected MIDI per frame, NaN = no voice),
  //          shift: Float32Array (semitones to move each frame), notes: [{..., target, before, after}]}
  function correct(frames, notes, s) {
    s = { ...settingsFor('natural'), ...(s || {}) };
    const n = frames.length;
    const raw = new Float64Array(n).fill(NaN);
    for (let k = 0; k < n; k++) if (frames[k].midi !== null && frames[k].midi !== undefined) raw[k] = frames[k].midi;
    const hop = n > 1 ? frames[1].t - frames[0].t : 0.01;
    const offset = new Float64Array(n).fill(NaN); // per-frame correction (semitones)
    const owner = new Int32Array(n).fill(-1);
    const flex = Math.max(1e-6, (s.flex || 0) / 100);
    const speedFrames = Math.max(0, (s.speed || 0) / 1000 / hop);
    const outNotes = [];

    notes.forEach((note, ni) => {
      const a = Math.max(0, note.i0 ?? Math.round((note.start - frames[0].t) / hop));
      const b = Math.min(n - 1, note.i1 ?? Math.round((note.start + note.dur - frames[0].t) / hop));
      const target = targetOf(note, s.reference);
      // centre: robust centre from the note finder, or the mean of the voiced frames
      let centre = note.sung;
      if (!isFinite(centre)) {
        let sum = 0, cnt = 0;
        for (let k = a; k <= b; k++) if (!isNaN(raw[k])) { sum += raw[k]; cnt++; }
        centre = cnt ? sum / cnt : target;
      }
      const err = target - centre;
      // Flex: small errors are mostly left alone, big ones corrected nearly fully
      const flexed = err * ((err * err) / (err * err + flex * flex));
      const centreShift = s.centre * flexed;
      // Slow line (drift) inside the note: a running median over ~150 ms. It averages out
      // vibrato but follows one-way moves such as a scoop exactly; the window shrinks at the
      // note's edges so scoops and fall-offs count as drift, not vibrato.
      const W = 7;
      const slow = new Float64Array(b - a + 1).fill(NaN);
      const buf = [];
      for (let k = a; k <= b; k++) {
        const h = Math.min(W, k - a, b - k);
        buf.length = 0;
        for (let j = k - h; j <= k + h; j++) if (!isNaN(raw[j])) buf.push(raw[j]);
        if (buf.length) { buf.sort((x, y) => x - y); slow[k - a] = buf[buf.length >> 1]; }
      }
      // Humanize: long held notes keep more of their own drift and vibrato
      const held = smoothstep((note.dur - 0.25) / 0.75);
      const driftAmt = s.drift * (1 - s.humanize * held);
      const vibKeep = 1 - (1 - s.vibrato) * (1 - 0.5 * s.humanize * held);
      for (let k = a; k <= b; k++) {
        if (isNaN(raw[k])) continue;
        const sl = isNaN(slow[k - a]) ? raw[k] : slow[k - a];
        const drift = sl - centre;     // slow wandering away from the note's centre (incl. scoops)
        const fast = raw[k] - sl;      // vibrato and quick wobble
        // Retune speed: a fresh note's start (its scoop) is reached gradually
        const since = k - a;
        const ramp = speedFrames > 0 ? 1 - Math.exp(-since / speedFrames) : 1;
        offset[k] = centreShift - ramp * (driftAmt * drift + (1 - vibKeep) * fast);
        owner[k] = ni;
      }
      const after = centre + centreShift - target;
      outNotes.push({ ...note, target, centre, before: Math.round((centre - target) * 100), after: Math.round(after * 100) });
    });

    // Between notes (slides, tails): carry the neighbouring corrections across smoothly
    for (let k = 0; k < n; k++) {
      if (isNaN(raw[k]) || owner[k] >= 0) continue;
      let l = k - 1; while (l >= 0 && owner[l] < 0 && !isNaN(raw[l])) l--;
      let r = k + 1; while (r < n && owner[r] < 0 && !isNaN(raw[r])) r++;
      const lo = l >= 0 && owner[l] >= 0 ? offset[l] : NaN, ro = r < n && owner[r] >= 0 ? offset[r] : NaN;
      if (!isNaN(lo) && !isNaN(ro)) offset[k] = lo + (ro - lo) * smoothstep((k - l) / (r - l));
      else if (!isNaN(lo)) offset[k] = lo * Math.max(0, 1 - (k - l) / 10);
      else if (!isNaN(ro)) offset[k] = ro * Math.max(0, 1 - (r - k) / 10);
      else offset[k] = 0;
    }
    // Where one note hands over to the next with no break, blend the two corrections over
    // the transition (about the retune speed, at least 30 ms) instead of stepping.
    const blend = Math.max(3, Math.round(speedFrames));
    const smooth = Float64Array.from(offset);
    for (let k = 1; k < n; k++) {
      if (owner[k] < 0 || owner[k - 1] < 0 || owner[k] === owner[k - 1] || isNaN(raw[k]) || isNaN(raw[k - 1])) continue;
      if (s.speed === 0 && s.centre >= 1 && s.drift >= 1) continue; // hard tune: instant steps
      const left = offset[k - 1], right = offset[k];
      for (let j = -blend; j < blend; j++) {
        const q = k + j;
        if (q < 0 || q >= n || isNaN(raw[q])) continue;
        const u = smoothstep((j + blend) / (2 * blend));
        const base = q < k ? left : right;
        smooth[q] += (left + (right - left) * u) - base;
      }
    }
    // Big moves stretch the voice's tone and sound processed, so a frame that sits far from
    // where it is headed (the bottom of a big scoop, a tracking slip) is moved at most about
    // 2.5 semitones. The hard tune instead snaps such frames to the nearest note of the key:
    // the stepped glide of the robotic effect.
    const hardTune = s.speed === 0 && s.centre >= 1 && s.drift >= 1;
    const inKey = new Array(12).fill(true);
    if (Array.isArray(s.scale) && s.scale.length) { inKey.fill(false); s.scale.forEach((pc) => { inKey[((pc % 12) + 12) % 12] = true; }); }
    // nearest note of the key to m; a tie goes the way the frame is headed
    const nearestInKey = (m, toward) => {
      let best = Math.round(m), bd = Infinity;
      for (let c = Math.floor(m) - 6; c <= Math.ceil(m) + 6; c++) {
        if (!inKey[((c % 12) + 12) % 12]) continue;
        const d = Math.abs(c - m) - (Math.sign(c - m) === Math.sign(toward) ? 1e-6 : 0);
        if (d < bd) { bd = d; best = c; }
      }
      return best;
    };
    const LIN = 1.5, KNEE = 1;
    const pitch = new Float32Array(n), shift = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      if (isNaN(raw[k])) { pitch[k] = NaN; shift[k] = 0; continue; }
      let off = isNaN(smooth[k]) ? 0 : smooth[k];
      if (Math.abs(off) > LIN) {
        if (hardTune) {
          const tun = owner[k] >= 0 ? outNotes[owner[k]].target - outNotes[owner[k]].midi : 0;
          off = nearestInKey(raw[k] - tun, off) + tun - raw[k];
        } else off = Math.sign(off) * (LIN + KNEE * Math.tanh((Math.abs(off) - LIN) / KNEE));
      }
      shift[k] = off;
      pitch[k] = raw[k] + off;
    }
    return { pitch, shift, notes: outNotes };
  }

  // ---------------------------------------------------------------------------------------
  // Voice retuner: TD-PSOLA. Each voiced stretch is cut into two-period grains centred one
  // period apart; the grains are laid back down closer together (higher) or further apart
  // (lower), which moves the pitch but keeps the voice's own tone (its formants). Unvoiced
  // sounds (s, t, breaths) are kept as they are.
  //   samples/sr: the recording (any rate); frames: the pitch track (times in seconds);
  //   shift: semitones per frame (from correct()). Returns a new Float32Array.
  function retune(samples, sr, frames, shift, opts) {
    opts = opts || {};
    const out = opts.out || Float32Array.from(samples);
    const n = frames.length;
    if (!n) return out;
    const hop = n > 1 ? frames[1].t - frames[0].t : 0.01;
    const t0 = frames[0].t;
    // voiced stretches (gaps of up to 2 frames are bridged)
    const voiced = frames.map((f) => f.midi !== null && f.midi !== undefined);
    for (let k = 1; k + 1 < n; k++) if (!voiced[k] && voiced[k - 1] && (voiced[k + 1] || (k + 2 < n && voiced[k + 2]))) voiced[k] = true;
    const midiAt = (t) => {
      const x = (t - t0) / hop, k = Math.max(0, Math.min(n - 1, Math.floor(x))), f = x - k;
      const a = frames[k].midi, b = frames[Math.min(n - 1, k + 1)].midi;
      if (a === null || a === undefined) return b ?? NaN;
      if (b === null || b === undefined) return a;
      return a + (b - a) * Math.max(0, Math.min(1, f));
    };
    const shiftAt = (t) => {
      const x = (t - t0) / hop, k = Math.max(0, Math.min(n - 1, Math.floor(x))), f = Math.max(0, Math.min(1, x - k));
      return shift[k] + (shift[Math.min(n - 1, k + 1)] - shift[k]) * f;
    };
    const stretches = [];
    for (let k = 0; k < n; ) {
      if (!voiced[k]) { k++; continue; }
      let j = k;
      while (j + 1 < n && voiced[j + 1]) j++;
      stretches.push([k, j]);
      k = j + 1;
    }
    const fade = Math.round(sr * 0.008);
    for (const [ka, kb] of stretches) {
      let maxShift = 0;
      for (let k = ka; k <= kb; k++) maxShift = Math.max(maxShift, Math.abs(shift[k]));
      if (maxShift < 0.005) continue; // nothing to move (under half a cent)
      const s0 = Math.max(0, Math.round((frames[ka].t - hop / 2) * sr));
      const s1 = Math.min(samples.length - 1, Math.round((frames[kb].t + hop / 2) * sr));
      let lastMidi = NaN;
      const periodAt = (i) => {
        let m = midiAt(i / sr);
        if (isNaN(m)) m = lastMidi;
        if (isNaN(m)) m = 60;
        lastMidi = m;
        return sr / (440 * Math.pow(2, (m - 69) / 12));
      };
      // analysis marks: one per period, by following the pitch line
      const marks = [];
      for (let i = s0; i <= s1; ) { const P = periodAt(i); marks.push([i, P]); i += Math.max(2, P); }
      if (marks.length < 3) continue;
      // synthesis: lay grains one target period apart
      const pad = Math.ceil(marks.reduce((m, x) => Math.max(m, x[1]), 0)) + 2;
      const y = new Float64Array(s1 - s0 + 1 + 2 * pad), wsum = new Float64Array(y.length);
      let mi = 0;
      for (let ts = s0; ts <= s1; ) {
        while (mi + 1 < marks.length && Math.abs(marks[mi + 1][0] - ts) <= Math.abs(marks[mi][0] - ts)) mi++;
        const [ma, P] = marks[mi];
        const ratio = Math.pow(2, shiftAt(ts / sr) / 12);
        // placed to a fraction of a sample: output sample i takes the input at ma + (i - ts),
        // read between samples, so the new pitch has no rounding jitter
        const half = P + 1;
        const i0 = Math.ceil(ts - half), i1 = Math.floor(ts + half);
        for (let i = i0; i <= i1; i++) {
          const off = i - ts;
          const sp = ma + off, si = Math.floor(sp);
          if (si < 0 || si + 1 >= samples.length) continue;
          const dst = i - s0 + pad;
          if (dst < 0 || dst >= y.length) continue;
          const w = 0.5 + 0.5 * Math.cos((Math.PI * off) / half);
          y[dst] += w * (samples[si] + (samples[si + 1] - samples[si]) * (sp - si));
          wsum[dst] += w;
        }
        ts += Math.max(2, P / ratio);
      }
      // write back, normalised by the window overlap, with short fades at the edges
      for (let i = s0; i <= s1; i++) {
        const q = i - s0 + pad;
        const v = wsum[q] > 0.15 ? y[q] / wsum[q] : samples[i];
        const edge = Math.min(i - s0, s1 - i);
        const g = edge >= fade ? 1 : edge / fade;
        out[i] = g * v + (1 - g) * samples[i];
      }
    }
    return out;
  }

  // Same as retune, but yields to the page now and then and reports progress (0..1).
  async function retuneAsync(samples, sr, frames, shift, onProgress) {
    // Work through the recording a few seconds at a time, cutting at breaks in the voice
    const n = frames.length;
    const cuts = [0];
    for (let k = 1; k < n; k++) {
      if (k - cuts[cuts.length - 1] > 300 && frames[k].midi === null && frames[k - 1].midi === null) cuts.push(k);
    }
    cuts.push(n);
    const out = Float32Array.from(samples);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const a = cuts[c], b = cuts[c + 1];
      if (b > a) retune(samples, sr, frames.slice(a, b), shift.slice(a, b), { out });
      if (onProgress) onProgress(b / n);
      await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  }

  // 16-bit PCM WAV file of a mono signal.
  function wav(samples, sr) {
    const len = samples.length;
    const buf = new ArrayBuffer(44 + len * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, len * 2, true);
    for (let i = 0; i < len; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true);
    return new Uint8Array(buf);
  }

  const api = { PRESETS, LEVELS, settingsFor, correct, retune, retuneAsync, wav, targetOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HumTune = api;
})(typeof window !== 'undefined' ? window : globalThis);
