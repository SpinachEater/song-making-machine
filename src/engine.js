// Hum-to-notes engine: pitch tracking (pYIN candidates and a best-path search) and note
// finding the way vocal editors see a voice.
// Works in the browser and in Node (for tests). No dependencies.
(function (root) {
  'use strict';

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function midiToName(m) {
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }
  function freqToMidi(f) {
    return 69 + 12 * Math.log2(f / 440);
  }
  function midiToFreq(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  // YIN steps 1-3 for one frame: d[tau] becomes the cumulative-mean-normalised difference
  // (0 = the signal repeats perfectly after tau samples), for tau = 0..maxTau.
  function cmndf(buf, offset, win, maxTau, d) {
    for (let tau = 1; tau <= maxTau; tau++) {
      let s = 0;
      for (let i = 0; i < win; i++) {
        const x = buf[offset + i] - buf[offset + i + tau];
        s += x * x;
      }
      d[tau] = s;
    }
    d[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= maxTau; tau++) {
      run += d[tau];
      d[tau] = run > 0 ? (d[tau] * tau) / run : 1;
    }
  }

  // Probabilistic YIN (pYIN, Mauch and Dixon 2014). Plain YIN takes the first dip of d below
  // one fixed threshold, which sends it an octave up whenever the second harmonic is strong
  // (an "ee" or "oo" sung low, or a phone mic that loses the lowest frequencies). pYIN tries
  // every threshold, weighted by a Beta(2, b) prior, so each dip gets a probability of being the
  // pitch. Fills tau[] (period, fractional), p[] and val[] (depth of the dip); returns the count.
  const betaCdf = (x, b) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(1 - x, b) * (1 + b * x));
  const dipT = new Float32Array(128), dipV = new Float32Array(128);
  function pyinDips(d, minTau, maxTau, b, tauOut, pOut, valOut, max, guard) {
    // every dip, with its exact position and depth from a parabola through three points
    let m = 0, gmin = 1;
    for (let t = Math.max(1, minTau); t < maxTau && m < dipT.length; t++) {
      if (!(d[t] < d[t - 1] && d[t] <= d[t + 1])) continue;
      const a = d[t - 1], c = d[t + 1];
      let tau = t, val = d[t];
      const den = a + c - 2 * val;
      if (den > 0) { const dx = (a - c) / (2 * den); tau = t + dx; val -= 0.25 * (a - c) * dx; }
      if (val < 0) val = 0;
      dipT[m] = tau; dipV[m] = val; m++;
      if (val < gmin) gmin = val;
    }
    // Octave guard: when the true pitch's second harmonic is much stronger than the rest, the
    // signal nearly repeats after half a period too, and YIN would take that dip (an octave too
    // high). Dips far shallower than the deepest one mostly lose their say: probabilities are
    // 90% from the guarded rule and 10% from plain pYIN, so the path search can still use them.
    const ceiling = guard ? guard[0] * gmin + guard[1] : 1;
    const mix = guard ? 0.9 : 0;
    let n = 0, lowG = 1, lowA = 1, deepest = -1;
    for (let i = 0; i < m; i++) {
      const val = dipV[i];
      // the dip is YIN's answer for every threshold between its depth and the lowest dip before it
      const pa = lowA > val ? betaCdf(lowA, b) - betaCdf(val, b) : 0;
      const ok = val <= ceiling;
      const pg = ok && lowG > val ? betaCdf(lowG, b) - betaCdf(val, b) : 0;
      if (val < lowA) lowA = val;
      if (ok && val < lowG) lowG = val;
      const p = mix * pg + (1 - mix) * pa;
      if (p > 0.002 && n < max) {
        tauOut[n] = dipT[i]; pOut[n] = p; valOut[n] = val;
        if (deepest < 0 || val < valOut[deepest]) deepest = n;
        n++;
      }
    }
    // thresholds below every dip: YIN falls back to the deepest one (pYIN gives this 1%)
    if (deepest >= 0) pOut[deepest] += 0.01 * betaCdf(valOut[deepest], b);
    return n;
  }

  function median(arr) {
    if (!arr.length) return NaN;
    const s = arr.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Raw squared-difference d(tau) for one frame (no normalisation).
  function diffAt(buf, offset, win, tau) {
    let s = 0;
    for (let i = 0; i < win; i++) {
      const x = buf[offset + i] - buf[offset + i + tau];
      s += x * x;
    }
    return s;
  }

  // Half-rate copy of a whole signal through a proper low-pass filter (31-tap windowed sinc,
  // cut at 85% of the new Nyquist), so high harmonics of high voices cannot fold back down
  // and spoil the periodicity the pitch search looks for.
  function decimate2(src) {
    const T = 15, h = new Float32Array(2 * T + 1);
    let sum = 0;
    for (let i = -T; i <= T; i++) {
      const x = i * 0.425;
      const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * i) / (T + 1)) + 0.08 * Math.cos((2 * Math.PI * i) / (T + 1));
      h[i + T] = sinc * w; sum += sinc * w;
    }
    for (let i = 0; i < h.length; i++) h[i] /= sum;
    const n = src.length >> 1, out = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const c = 2 * k;
      let acc = 0;
      if (c - T >= 0 && c + T < src.length) for (let i = 0; i <= 2 * T; i++) acc += h[i] * src[c - T + i];
      else for (let i = 0; i <= 2 * T; i++) { const j = c - T + i; if (j >= 0 && j < src.length) acc += h[i] * src[j]; }
      out[k] = acc;
    }
    return out;
  }

  // Half-rate copy of n samples starting at `from`, with a small low-pass filter (live use)
  function halfRate(src, from, n, out) {
    for (let i = 0; i < n; i++) {
      const j = from + 2 * i;
      out[i] = 0.25 * (src[j - 1] || 0) + 0.5 * src[j] + 0.25 * (src[j + 1] || 0);
    }
    return out;
  }

  // Exact period (in samples) near a rough guess: the smallest raw difference between
  // periods lo and hi, then a parabola through its neighbours for a fraction of a sample.
  function refinePeriod(buf, start, win, lo, hi) {
    let bt = lo, bv = Infinity;
    const vals = [];
    for (let t = lo; t <= hi; t++) { const v = diffAt(buf, start, win, t); vals.push(v); if (v < bv) { bv = v; bt = t; } }
    let tau = bt;
    const j = bt - lo;
    if (j > 0 && j < vals.length - 1) {
      const den = vals[j - 1] + vals[j + 1] - 2 * vals[j];
      if (den > 0) tau = bt + (vals[j - 1] - vals[j + 1]) / (2 * den);
    }
    return tau;
  }

  // Twice the sample rate for very high voices: n samples from `from` become 2n in out[], the
  // ones in between from a 16-tap windowed sinc (the signal is already band-limited).
  const UP_BELOW = 16, UP_MAX = 96; // periods (in samples) that get the double-rate search; its lag limit
  const UPH = (() => {
    const T = 8, h = new Float32Array(2 * T);
    let sum = 0;
    for (let i = 0; i < 2 * T; i++) {
      const x = i - T + 0.5; // half-sample positions
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / T) + 0.08 * Math.cos((2 * Math.PI * x) / T);
      h[i] = (Math.sin(Math.PI * x) / (Math.PI * x)) * w; sum += h[i];
    }
    for (let i = 0; i < 2 * T; i++) h[i] /= sum;
    return h;
  })();
  function upsample2(src, from, n, out) {
    const T = UPH.length >> 1, len = src.length;
    for (let i = 0; i < n; i++) {
      const c = from + i;
      out[2 * i] = c < len ? src[c] : 0;
      let acc = 0;
      for (let j = 0; j < 2 * T; j++) { const q = c - T + 1 + j; if (q >= 0 && q < len) acc += UPH[j] * src[q]; }
      out[2 * i + 1] = acc;
    }
    return out;
  }

  // Set up pitch tracking. Three passes:
  //  1. every frame: pYIN candidates on a half-rate copy (4x less work than full rate); high
  //     voices are searched again at full rate, and the very highest at twice the rate
  //  2. a path search picks one candidate (or "no pitch") per frame for the whole recording
  //  3. the chosen period is refined at full rate (twice the rate for the very highest notes),
  //     so accuracy is unchanged by the half rate
  // Returns {total, run(from, to), finish(), frames}; frames are {t, rms, midi|null, conf, vp}.
  function pitchTracker(samples, sr, opts) {
    opts = opts || {};
    const minF = opts.minF || 45;   // ~F#1, below the lowest notes of a choir bass
    const maxF = opts.maxF || 3500; // ~A7, above the whistle notes of the highest sopranos (G7)
    const hop = Math.round(sr * 0.01);
    const win = Math.round(sr * 0.03);
    const minTau = Math.max(2, Math.floor(sr / maxF));
    const maxTau = Math.ceil(sr / minF);
    const frameLen = win + maxTau + 2;
    const half = decimate2(samples);
    const hWin = win >> 1, hMin = Math.max(2, minTau >> 1), hMax = (maxTau >> 1) + 2;
    const d = new Float32Array(hMax + 2);
    const dFull = new Float32Array(maxTau + 3);
    const UPW = 2 * win + 2 * UP_MAX + 8, up = new Float32Array(UPW), dUp = new Float32Array(2 * UP_MAX + 4);
    const starts = [];
    for (let start = 0; start + frameLen <= samples.length; start += hop) starts.push(start);
    const nF = starts.length;
    // Loudness of every frame first: quiet frames skip the search, and set the noise floor
    const rms = new Float32Array(nF);
    for (let k = 0; k < nF; k++) {
      let e = 0;
      const s0 = starts[k];
      for (let i = 0; i < win; i++) e += samples[s0 + i] * samples[s0 + i];
      rms[k] = Math.sqrt(e / win);
    }
    const gate = loudnessGate(rms);
    // How close each frame is to the loudest the voice gets around it (see rough voices below)
    const near = nearPeak(rms, 15, 8, 16);
    const K = 6; // candidates kept per frame
    const cTau = new Float32Array(nF * K), cP = new Float32Array(nF * K), cVal = new Float32Array(nF * K);
    const cN = new Uint8Array(nF);
    const tmpT = new Float32Array(32), tmpP = new Float32Array(32), tmpV = new Float32Array(32);
    const b = opts.beta || 11.3; // Beta(2, 11.3): thresholds around 0.15
    const guard = opts.octaveGuard === undefined ? [2, 0.02] : opts.octaveGuard;
    const rough = opts.roughVoices !== false;
    // Frames overlap by two thirds, so the products x[i] * x[i + tau] are shared: for each lag,
    // one running sum over the whole chunk gives every frame's correlation by subtraction
    // (three times less work than frame by frame). Then d(tau) = E(0) + E(tau) - 2 r(tau).
    const L = hMax + 2;
    let R = new Float64Array(0), P = new Float64Array(0), Q = new Float64Array(0);
    function correlations(from, to) {
      const h0 = starts[from] >> 1, h1 = Math.min(half.length, (starts[to - 1] >> 1) + hWin + L);
      const span = h1 - h0;
      if (P.length < span + 1) { P = new Float64Array(span + 1); Q = new Float64Array(span + 1); }
      if (R.length < (to - from) * L) R = new Float64Array((to - from) * L);
      for (let i = 0; i < span; i++) Q[i + 1] = Q[i] + half[h0 + i] * half[h0 + i];
      for (let tau = 1; tau < L; tau++) {
        let acc = 0;
        P[0] = 0;
        const end = span - tau;
        for (let i = 0; i < end; i++) { acc += half[h0 + i] * half[h0 + i + tau]; P[i + 1] = acc; }
        for (let k = from; k < to; k++) {
          const a = (starts[k] >> 1) - h0;
          if (a + hWin > end) continue;
          R[(k - from) * L + tau] = P[a + hWin] - P[a];
        }
      }
      return h0;
    }
    function run(from, to) {
      to = Math.min(to, nF);
      if (from >= to) return;
      const h0 = correlations(from, to);
      for (let k = from; k < to; k++) {
        if (gate[k] <= 0) continue;
        const h = starts[k] >> 1;
        if (h + hWin + hMax + 1 > half.length) continue;
        // YIN difference and its cumulative-mean normalisation from the shared sums
        const a = h - h0, e0 = Q[a + hWin] - Q[a];
        d[0] = 1;
        let runSum = 0;
        for (let tau = 1; tau <= hMax + 1; tau++) {
          const et = Q[a + tau + hWin] - Q[a + tau];
          let v = e0 + et - 2 * R[(k - from) * L + tau];
          if (v < 0) v = 0;
          runSum += v;
          d[tau] = runSum > 0 ? (v * tau) / runSum : 1;
        }
        let n = pyinDips(d, hMin, hMax, b, tmpT, tmpP, tmpV, 32, guard);
        let scale = 2; // candidates are in half-rate samples
        // High voices: a period of only 10-24 half-rate samples is too coarse to judge which dip
        // is deepest, so the octave below can look better than the true pitch. Search again at
        // full rate, over lags up to about three periods.
        let top = -1;
        for (let i = 0; i < n; i++) if (top < 0 || tmpP[i] > tmpP[top]) top = i;
        if (top >= 0 && 2 * tmpT[top] < sr / 330) {
          const lim = Math.min(maxTau + 1, Math.ceil(2 * tmpT[top] * 2.6) + 2);
          cmndf(samples, starts[k], win, lim + 1, dFull);
          n = pyinDips(dFull, minTau, lim, b, tmpT, tmpP, tmpV, 32, guard);
          scale = 1;
          // Very high voices (above about C6, up to whistle notes near G7): a period under 16
          // samples is still too coarse here, as a dip between two samples looks shallow and the
          // octave below wins. Search once more on a copy at twice the sample rate.
          top = -1;
          for (let i = 0; i < n; i++) if (top < 0 || tmpP[i] > tmpP[top]) top = i;
          if (top >= 0 && tmpT[top] < UP_BELOW) {
            const lim2 = Math.min(UP_MAX, Math.ceil(4 * tmpT[top] * 2.6) + 2);
            upsample2(samples, starts[k], win + (lim2 >> 1) + 2, up);
            cmndf(up, 0, 2 * win, lim2 + 1, dUp);
            n = pyinDips(dUp, 2 * minTau, lim2, b, tmpT, tmpP, tmpV, 32, guard);
            scale = 0.5;
          }
        }
        // keep the K most likely
        const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => tmpP[y] - tmpP[x]).slice(0, K);
        n = order.length;
        let psum = 0, dmin = 1;
        for (let j = 0; j < n; j++) {
          const i = order[j];
          cTau[k * K + j] = scale * tmpT[i]; // full-rate period
          cP[k * K + j] = tmpP[i] * gate[k];
          cVal[k * K + j] = tmpV[i];
          psum += cP[k * K + j];
          if (tmpV[i] < dmin) dmin = tmpV[i];
        }
        cN[k] = n;
        // Rough voices (a low voice near the bottom of its range, a creaky or breathy one) repeat
        // less exactly, so their dips are shallower and the odds above call them unsure. Sound
        // that still clearly repeats (deepest dip 0.25 or less, fading out by 0.65) and is near
        // the loudest the voice gets around it counts as voice: its odds are raised to that.
        if (rough && n && psum > 0) {
          const x = (0.65 - dmin) / 0.4;
          const want = (x <= 0 ? 0 : x >= 1 ? 1 : x) * gate[k] * near[k];
          if (want > psum) for (let j = 0; j < n; j++) cP[k * K + j] *= want / psum;
        }
      }
    }
    const frames = new Array(nF);
    function finish() {
      const midiOf = (k, j) => freqToMidi(sr / cTau[k * K + j]);
      const choice = bestPath(nF, K, cN, cP, midiOf, opts);
      for (let k = 0; k < nF; k++) {
        const j = choice[k];
        let midi = null, conf = 0;
        if (j >= 0) {
          const t0 = cTau[k * K + j];
          let tau;
          if (t0 < UP_BELOW) { // very high: refine at twice the sample rate
            upsample2(samples, starts[k], win + Math.ceil(t0) + 6, up);
            tau = refinePeriod(up, 0, 2 * win, Math.max(2 * minTau, Math.floor(2 * t0) - 3), Math.ceil(2 * t0) + 3) / 2;
          } else tau = refinePeriod(samples, starts[k], win, Math.max(minTau, Math.floor(t0) - 3), Math.min(maxTau + 2, Math.ceil(t0) + 3));
          midi = freqToMidi(sr / tau);
          conf = 1 - cVal[k * K + j];
        }
        let vp = 0;
        for (let i = 0; i < cN[k]; i++) vp += cP[k * K + i];
        frames[k] = { t: (starts[k] + win / 2) / sr, rms: rms[k], midi, conf, vp: Math.min(1, vp) };
      }
      return frames;
    }
    return { total: nF, run, finish, frames };
  }

  // How much each frame's loudness allows it to be voice: 0 near the noise floor, 1 well above.
  // The floor is the quietest stretch of the recording (or 35 dB below the peak if the
  // recording never goes quiet).
  function loudnessGate(rms) {
    const n = rms.length;
    const db = Array.from(rms, (r) => 20 * Math.log10(r + 1e-9));
    const sorted = db.slice().sort((a, b) => a - b);
    const peak = n ? sorted[Math.floor((n - 1) * 0.99)] : 0;
    // quietest 0.2 s (moving average in dB)
    let floor = Infinity;
    const w = Math.min(n, 20);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc += db[i];
      if (i >= w) acc -= db[i - w];
      if (i >= w - 1) floor = Math.min(floor, acc / w);
    }
    if (!isFinite(floor)) floor = peak - 35;
    floor = Math.min(Math.max(floor, peak - 60), peak - 35 + 10); // at most 25 dB below the peak counts as floor
    floor = Math.min(floor, peak - 25);
    const lo = Math.max(floor + 3, 20 * Math.log10(1e-4)), hi = lo + 9;
    const g = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (db[i] - lo) / (hi - lo);
      g[i] = x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
    }
    return g;
  }

  // 1 for frames within `full` dB of the loudest frame up to `span` frames either side, 0 for
  // frames `none` dB or more below it, in between in proportion.
  function nearPeak(rms, span, full, none) {
    const n = rms.length, out = new Float32Array(n);
    const db = Array.from(rms, (r) => 20 * Math.log10(r + 1e-9));
    for (let k = 0; k < n; k++) {
      let mx = -Infinity;
      for (let j = Math.max(0, k - span); j <= Math.min(n - 1, k + span); j++) if (db[j] > mx) mx = db[j];
      const x = (db[k] - mx + none) / (none - full);
      out[k] = x <= 0 ? 0 : x >= 1 ? 1 : x;
    }
    return out;
  }

  // Viterbi path over each frame's candidates plus a "no pitch" state. Costs (in nats):
  // a candidate's own probability, moving the pitch (per semitone), and starting or stopping
  // the voice. After a short break the pitch is expected near where it was, which stops a
  // consonant from letting the line hop an octave. Returns the chosen candidate per frame (-1 = none).
  function bestPath(nF, K, cN, cP, midiOf, opts) {
    const JUMP = opts.jumpCost ?? 1.0;      // per semitone between neighbouring frames
    const SWITCH = opts.switchCost ?? 4.0;  // voice on or off
    const MEM = opts.memoryCost ?? 0.25;    // per semitone (up to 12) across a short break
    const MEMF = 30;                        // frames a break counts as short (0.3 s)
    const FREE = opts.freeMove ?? 0.25;     // semitones per frame that cost nothing (vibrato, jitter)
    const EPS = 1e-4;
    const U = K; // slot of the "no pitch" state
    const back = new Int8Array(nF * (K + 1)).fill(-1);
    let prev = new Float64Array(K + 1), cur = new Float64Array(K + 1);
    let prevMidi = new Float64Array(K), curMidi = new Float64Array(K);
    let prevN = 0;
    let uMidi = NaN, uAge = 1e9; // pitch before the current break, and frames since
    for (let k = 0; k < nF; k++) {
      const n = cN[k];
      let vsum = 0;
      for (let j = 0; j < n; j++) { vsum += cP[k * K + j]; curMidi[j] = midiOf(k, j); }
      // "no pitch"
      let bu = 0, fu = -1;
      if (k > 0) {
        bu = prev[U]; fu = U;
        for (let i = 0; i < prevN; i++) { const c = prev[i] + SWITCH; if (c < bu) { bu = c; fu = i; } }
      }
      cur[U] = bu - Math.log(Math.max(EPS, 1 - Math.min(1, vsum)));
      back[k * (K + 1) + U] = fu;
      // each candidate
      const memOn = uAge < MEMF && !isNaN(uMidi);
      for (let j = 0; j < n; j++) {
        const m = curMidi[j];
        let best = SWITCH * 0.5, from = -1;
        if (k > 0) {
          best = prev[U] + SWITCH + (memOn ? MEM * Math.min(12, Math.abs(m - uMidi)) * (1 - uAge / MEMF) : 0);
          from = U;
          for (let i = 0; i < prevN; i++) {
            const c = prev[i] + JUMP * Math.max(0, Math.abs(m - prevMidi[i]) - FREE);
            if (c < best) { best = c; from = i; }
          }
        }
        cur[j] = best - Math.log(Math.max(EPS, cP[k * K + j]));
        back[k * (K + 1) + j] = from;
      }
      // memory of the "no pitch" state follows its best entry
      if (k > 0) {
        if (fu === U) uAge++;
        else { uMidi = prevMidi[fu]; uAge = 1; }
      }
      let mn = cur[U];
      for (let j = 0; j < n; j++) if (cur[j] < mn) mn = cur[j];
      for (let j = 0; j < n; j++) cur[j] -= mn;
      cur[U] -= mn;
      [prev, cur] = [cur, prev];
      [prevMidi, curMidi] = [curMidi, prevMidi];
      prevN = n;
    }
    // backtrack from the cheapest final state
    const choice = new Int16Array(nF).fill(-1);
    let state = U;
    for (let j = 0; j < prevN; j++) if (prev[j] < prev[state]) state = j;
    for (let k = nF - 1; k >= 0; k--) {
      choice[k] = state === U ? -1 : state;
      state = back[k * (K + 1) + state];
      if (state < 0) state = U;
    }
    return choice;
  }

  function trackPitch(samples, sr, opts) {
    const tr = pitchTracker(samples, sr, opts);
    tr.run(0, tr.total);
    return tr.finish();
  }

  // Same as trackPitch, but yields to the page now and then and reports progress (0..1).
  async function trackPitchAsync(samples, sr, opts, onProgress) {
    const tr = pitchTracker(samples, sr, opts);
    const step = 500;
    for (let k = 0; k < tr.total; k += step) {
      tr.run(k, k + step);
      if (onProgress) onProgress(Math.min(0.97, (0.97 * (k + step)) / tr.total));
      await new Promise((r) => setTimeout(r, 0));
    }
    const frames = tr.finish();
    if (onProgress) onProgress(1);
    return frames;
  }


  // ---------------------------------------------------------------------------------------
  // Notes from the pitch line, the way vocal editors (Melodyne and friends) see a voice:
  // a note is a stretch where the pitch hovers around one centre. Scoops into a note, slides
  // between notes, vibrato and slow drift all belong to the note; only a real step in pitch or
  // a fresh attack (the voice dips and comes back, as on "la la") starts a new one.

  // How hard Clean up works. `detail` is the price of starting a new note: a stretch must
  // differ from its neighbours by roughly (frames x semitones^2) > detail to stand alone, so
  // higher values merge quick wobbles and ornaments into the notes around them.
  // `snap` is how readily an in-between note (sung between two semitones) goes to the one that
  // belongs to the key; 0 = plain nearest semitone.
  const CLEANUP = {
    off:     { detail: 3,  minDur: 0.06, glide: false, absorb: false, snap: 0 },
    gentle:  { detail: 4,  minDur: 0.08, glide: true,  absorb: true,  snap: 0.1 },
    natural: { detail: 5,  minDur: 0.1,  glide: true,  absorb: true,  snap: 0.2 },
    tight:   { detail: 8,  minDur: 0.12, glide: true,  absorb: true,  snap: 0.3 },
    hard:    { detail: 11, minDur: 0.13, glide: true,  absorb: true,  snap: 0.4 },
  };
  // older names still work
  CLEANUP.light = CLEANUP.gentle; CLEANUP.medium = CLEANUP.natural; CLEANUP.strong = CLEANUP.tight;

  // Key from the notes (Krumhansl-Kessler profiles, weighted by note length).
  // Returns {tonic (0 = C), mode ('major'|'minor'), scale: [pitch classes], name, score}.
  const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
  function detectKey(notes) {
    const h = new Array(12).fill(0);
    for (const n of notes) h[((n.midi % 12) + 12) % 12] += Math.min(n.dur, 2);
    const corr = (a, b) => {
      const ma = a.reduce((x, y) => x + y) / 12, mb = b.reduce((x, y) => x + y) / 12;
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
      return da && db ? num / Math.sqrt(da * db) : 0;
    };
    let best = { tonic: 0, mode: 'major', score: -2 };
    for (let t = 0; t < 12; t++) {
      for (const [mode, prof] of [['major', KK_MAJOR], ['minor', KK_MINOR]]) {
        const rot = prof.map((_, i) => prof[(i - t + 12) % 12]);
        const r = corr(h, rot);
        if (r > best.score) best = { tonic: t, mode, score: r };
      }
    }
    return makeKey(best.tonic, best.mode, best.score);
  }
  // A key by tonic (0 = C) and mode, with its scale and a name such as "F# minor"
  function makeKey(tonic, mode, score) {
    mode = mode === 'minor' ? 'minor' : 'major';
    return { tonic, mode, score: score ?? null, scale: SCALES[mode].map((x) => (x + tonic) % 12), name: NOTE_NAMES[tonic] + ' ' + mode };
  }

  // Robust centre of a pitch stretch: a weighted mean that ignores scoops and cracks
  // (points more than a semitone from the centre count for nothing). Vibrato averages out.
  function pitchCentre(c, w, a, b) {
    const vals = [];
    for (let i = a; i <= b; i++) if (c[i] !== null) vals.push(c[i]);
    if (!vals.length) return NaN;
    let mu = median(vals);
    for (let it = 0; it < 3; it++) {
      let sw = 0, sx = 0;
      for (let i = a; i <= b; i++) {
        if (c[i] === null) continue;
        const d = (c[i] - mu) / 1.0;
        if (Math.abs(d) >= 1) continue;
        const k = w[i] * (1 - d * d) * (1 - d * d);
        sw += k; sx += k * c[i];
      }
      if (sw > 0) mu = sx / sw;
    }
    return mu;
  }

  function framesToNotes(frames, opts) {
    opts = opts || {};
    const C = typeof opts.cleanup === 'object' ? opts.cleanup : CLEANUP[opts.cleanup] || CLEANUP.natural;
    const detail = opts.detail ?? C.detail;
    const minDur = opts.minDur || C.minDur;
    const autoTune = opts.autoTune !== false;
    const n = frames.length;
    const hopT = n > 1 ? frames[1].t - frames[0].t : 0.01;
    if (!n) return { notes: [], tuningCents: 0, driftCents: 0, key: null, segments: [] };

    // Loudness in dB, lightly smoothed
    const db = new Float64Array(n);
    for (let i = 0; i < n; i++) db[i] = 20 * Math.log10((frames[i].rms || 0) + 1e-6);
    const dbs = new Float64Array(n);
    for (let i = 0; i < n; i++) dbs[i] = (db[Math.max(0, i - 1)] + db[i] + db[Math.min(n - 1, i + 1)]) / 3;

    // Pitch line with single-frame blips removed (median of 5 voiced neighbours)
    const raw = frames.map((f) => (f.midi === null || f.midi === undefined || (f.conf !== undefined && f.vp === undefined && f.conf < 0.5) ? null : f.midi));
    const c = raw.map((m, i) => {
      if (m === null) return null;
      const w = [];
      for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < n && raw[k] !== null) w.push(raw[k]);
      return median(w);
    });

    // Voiced runs. A short gap is bridged when the pitch carries on across it: up to 30 ms
    // always, up to 80 ms when the voice stays loud (a crack or rough patch, not a consonant).
    const runs = [];
    for (let i = 0; i < n; ) {
      if (c[i] === null) { i++; continue; }
      let j = i;
      for (;;) {
        let k = j + 1;
        while (k < n && c[k] === null && k - j <= 9) k++;
        if (k >= n || c[k] === null) break;
        if (k === j + 1) { j = k; continue; }
        const same = Math.abs(c[k] - c[j]) < 1;
        let low = Infinity;
        for (let g = j + 1; g < k; g++) low = Math.min(low, dbs[g]);
        const loud = low > Math.min(dbs[j], dbs[k]) - 4;
        if (same && (k - j <= 3 || loud)) j = k; else break;
      }
      runs.push([i, j]);
      i = j + 1;
    }

    // Trim echo tails and breathy fade-ins: frames far quieter than the voice nearby
    const trimmed = [];
    for (let [a, b] of runs) {
      while (b > a) {
        let pk = -Infinity;
        for (let k = Math.max(a, b - 40); k <= b; k++) pk = Math.max(pk, dbs[k]);
        if (dbs[b] < pk - 18) b--; else break;
      }
      while (a < b) {
        let pk = -Infinity;
        for (let k = a; k <= Math.min(b, a + 40); k++) pk = Math.max(pk, dbs[k]);
        if (dbs[a] < pk - 24) a++; else break;
      }
      if ((b - a + 1) * hopT >= Math.min(0.05, minDur)) trimmed.push([a, b]);
    }

    // Frame weights: steady frames count fully, frames in a fast slide count little
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (c[i] === null) continue;
      const p = c[i - 2] ?? c[i - 1] ?? c[i], q = c[i + 2] ?? c[i + 1] ?? c[i];
      const slope = (p === null || q === null) ? 0 : Math.abs(q - p) / 4; // semitones per frame
      const vp = frames[i].vp === undefined ? 1 : Math.min(1, 0.3 + frames[i].vp);
      w[i] = vp / (1 + (slope / 0.12) * (slope / 0.12));
    }

    // Fresh attacks inside a run: the voice dips quickly (a consonant, a new breath) by at
    // least 2.5 dB and comes back. Slow swells and fades are expression, not new notes.
    const attack = new Float64Array(n); // 0..1
    for (const [a, b] of trimmed) {
      for (let i = a + 2; i <= b - 2; i++) {
        if (!(dbs[i] <= dbs[i - 1] && dbs[i] < dbs[i + 1])) continue;
        let l = -Infinity, r = -Infinity;
        for (let k = Math.max(a, i - 10); k < i; k++) l = Math.max(l, dbs[k]);
        for (let k = i + 1; k <= Math.min(b, i + 10); k++) r = Math.max(r, dbs[k]);
        const depth = Math.min(l, r) - dbs[i];
        if (depth < 2.5) continue;
        // width of the dip at half its depth: quick dips only
        let wl = i, wr = i;
        while (wl > a && dbs[wl - 1] < dbs[i] + depth / 2) wl--;
        while (wr < b && dbs[wr + 1] < dbs[i] + depth / 2) wr++;
        const quick = wr - wl + 1 <= 12 ? 1 : 0.3;
        attack[i] = Math.min(1, (depth - 1.5) / 6) * quick;
      }
    }

    // Best split of each run into steady stretches (dynamic programming over boundaries)
    const segs = [];
    const MAXLEN = 400, MINLEN = 3;
    for (const [a, b] of trimmed) {
      const len = b - a + 1;
      const W = new Float64Array(len + 1), S = new Float64Array(len + 1), Q = new Float64Array(len + 1);
      for (let i = 0; i < len; i++) {
        const x = c[a + i] === null ? 0 : c[a + i], ww = c[a + i] === null ? 0 : w[a + i];
        W[i + 1] = W[i] + ww; S[i + 1] = S[i] + ww * x; Q[i + 1] = Q[i] + ww * x * x;
      }
      const cost = (i, j) => { const ww = W[j] - W[i]; if (ww <= 1e-9) return 0; const ss = S[j] - S[i]; return Q[j] - Q[i] - (ss * ss) / ww; };
      const F = new Float64Array(len + 1).fill(Infinity), back = new Int32Array(len + 1);
      F[0] = 0;
      // Split points still worth trying. A point whose best cost already exceeds the best
      // total so far by more than any boundary can save is dropped for good (PELT pruning).
      let live = [0];
      const slack = detail + 3;
      for (let j = 1; j <= len; j++) {
        for (const i of live) {
          if (i > 0 && j - i < MINLEN && j < len) continue;
          const s = attack[a + i] || 0;
          const boundary = i === 0 ? 0 : detail * (1 - s) - 3 * s;
          const v = F[i] + cost(i, j) + boundary;
          if (v < F[j]) { F[j] = v; back[j] = i; }
        }
        if (!isFinite(F[j])) { F[j] = F[j - 1] + cost(j - 1, j); back[j] = back[j - 1]; }
        const keep = [];
        for (const i of live) if (j - i < MINLEN || (j - i <= MAXLEN && F[i] + cost(i, j) <= F[j] + slack)) keep.push(i);
        if (j >= MINLEN) keep.push(j);
        live = keep;
      }
      const cuts = [];
      for (let j = len; j > 0; j = back[j]) cuts.push(j);
      cuts.push(0);
      cuts.reverse();
      for (let k = 0; k + 1 < cuts.length; k++) {
        const i0 = a + cuts[k], i1 = a + cuts[k + 1] - 1;
        if (i1 >= i0) segs.push({ i0, i1, attack: k > 0 ? attack[i0] : 1 });
      }
    }

    // Note candidates: centre pitch, and how far the pitch travels across the note
    const rawOrSmooth = raw.map((x, i) => (x === null ? c[i] : x));
    const wFloor = Array.from(w, (x) => x || 1e-3);
    let notes = segs.map((sg) => {
      const centre = pitchCentre(rawOrSmooth, wFloor, sg.i0, sg.i1);
      const third = Math.max(1, Math.ceil((sg.i1 - sg.i0 + 1) / 3));
      const head = [], tail = [];
      for (let i = sg.i0; i < sg.i0 + third; i++) if (c[i] !== null) head.push(c[i]);
      for (let i = sg.i1 - third + 1; i <= sg.i1; i++) if (c[i] !== null) tail.push(c[i]);
      return {
        start: frames[sg.i0].t - hopT / 2, dur: (sg.i1 - sg.i0 + 1) * hopT,
        pitch: centre, travel: head.length && tail.length ? median(tail) - median(head) : 0,
        i0: sg.i0, i1: sg.i1, attack: sg.attack,
      };
    }).filter((x) => isFinite(x.pitch));
    notes = tidy(notes, C, minDur);

    // Tuning offset: how far the singer sits from standard pitch (A = 440 Hz).
    // Measured locally (about 10 s either side), so a singer who slowly drifts flat
    // over a long song keeps getting the notes they meant. The offset is unwrapped
    // over time, so a drift of more than half a semitone does not shift the key.
    const TW = opts.tuneWindow || 10;
    const local = notes.map(() => 0);
    if (autoTune && notes.length) {
      for (let i = 0; i < notes.length; i++) {
        let sx = 0, sy = 0;
        for (let j = 0; j < notes.length; j++) {
          const dt = Math.abs(notes[j].start - notes[i].start);
          if (dt > TW) continue;
          const wt = notes[j].dur * (1 - dt / (TW + 1));
          const ang = 2 * Math.PI * (notes[j].pitch - Math.round(notes[j].pitch));
          sx += Math.cos(ang) * wt;
          sy += Math.sin(ang) * wt;
        }
        local[i] = Math.atan2(sy, sx) / (2 * Math.PI);
      }
      for (let i = 1; i < local.length; i++) {
        while (local[i] - local[i - 1] > 0.5) local[i] -= 1;
        while (local[i] - local[i - 1] < -0.5) local[i] += 1;
      }
    }
    let totalDur = 0, sum = 0;
    notes.forEach((x, i) => { totalDur += x.dur; sum += local[i] * x.dur; });
    const tuning = totalDur ? sum / totalDur : 0;
    const driftCents = local.length ? Math.round((Math.max(...local) - Math.min(...local)) * 100) : 0;

    // Nearest semitone first, then the key, then in-between notes go to the key's note
    // The key can be given ({tonic, mode}), or 'chromatic' for no key; otherwise it is found.
    let out = notes.map((x, i) => ({ ...x, tuned: x.pitch - local[i], midi: Math.round(x.pitch - local[i]), local: local[i] }));
    const given = opts.key && typeof opts.key === 'object' ? makeKey(opts.key.tonic, opts.key.mode) : null;
    const key = given || (out.length ? detectKey(out) : null);
    const snap = opts.key === 'chromatic' ? 0 : opts.snap ?? C.snap;
    if (key && snap > 0) {
      for (const x of out) {
        const lo = Math.floor(x.tuned), frac = x.tuned - lo;
        if (Math.abs(frac - 0.5) > snap) continue; // clearly nearer one semitone
        const inLo = key.scale.includes(((lo % 12) + 12) % 12), inHi = key.scale.includes((((lo + 1) % 12) + 12) % 12);
        if (inLo !== inHi) x.midi = inLo ? lo : lo + 1;
      }
    }
    out = out.map((x) => ({
      start: x.start,
      dur: x.dur,
      midi: x.midi,
      name: midiToName(x.midi),
      cents: Math.round((x.tuned - x.midi) * 100),
      tuning: Math.round(x.local * 100),
      sung: x.pitch,
      i0: x.i0,
      i1: x.i1,
    }));

    // Merge neighbours split by jitter (same note, touching, no fresh attack)
    const merged = [];
    for (const x of out) {
      const p = merged[merged.length - 1];
      if (p && p.midi === x.midi && x.start - (p.start + p.dur) < 0.015 && !(attack[x.i0] > 0.3)) {
        p.sung = (p.sung * p.dur + x.sung * x.dur) / (p.dur + x.dur);
        p.dur = x.start + x.dur - p.start;
        p.i1 = x.i1;
      } else merged.push({ ...x });
    }
    return { notes: merged, tuningCents: Math.round(tuning * 100), driftCents, key };
  }

  // Remove slides, scoops and blips that the voice makes between real notes.
  function tidy(notes, C, minDur) {
    notes = notes.map((x) => ({ ...x }));
    const touching = (a, b) => b.start - (a.start + a.dur) < 0.08;
    const mergeInto = (i, j) => {
      // note i disappears into neighbour j, which keeps its own pitch
      const a = notes[i], b = notes[j];
      const s = Math.min(a.start, b.start), e = Math.max(a.start + a.dur, b.start + b.dur);
      b.start = s; b.dur = e - s;
      b.i0 = Math.min(a.i0, b.i0); b.i1 = Math.max(a.i1, b.i1);
      notes.splice(i, 1);
    };
    // Slides: a short note between two touching notes, pitched between them
    if (C.glide) {
      for (let i = 1; i + 1 < notes.length; i++) {
        const p = notes[i - 1], x = notes[i], q = notes[i + 1];
        const joined = (a, b) => b.start - (a.start + a.dur) < 0.025; // no break in the voice
        if (x.dur > minDur * 2.2 || !joined(p, x) || !joined(x, q) || x.attack > 0.5) continue;
        const lo = Math.min(p.pitch, q.pitch), hi = Math.max(p.pitch, q.pitch);
        const moving = Math.abs(x.travel) >= 0.5 && Math.sign(x.travel) === Math.sign(q.pitch - p.pitch);
        if (hi - lo >= 1.5 && x.pitch > lo + 0.3 && x.pitch < hi - 0.3 && (moving || x.dur < minDur * 1.3)) {
          mergeInto(i, Math.abs(x.pitch - p.pitch) <= Math.abs(x.pitch - q.pitch) ? i - 1 : i + 1);
          i--;
        }
      }
    }
    // Scoops and fall-offs: a short stretch that starts a syllable and slides into the note
    // right after it belongs to that note; one that trails off a note without a new attack
    // belongs to the note before.
    if (C.glide) {
      const joined = (a, b) => b.start - (a.start + a.dur) < 0.025;
      for (let i = 0; i < notes.length; i++) {
        const x = notes[i], p = notes[i - 1], q = notes[i + 1];
        if (x.dur > Math.max(0.18, minDur * 1.6)) continue;
        const startsSyllable = !p || !joined(p, x) || x.attack > 0.5;
        if (q && joined(x, q) && !(q.attack > 0.5) && startsSyllable && Math.abs(x.pitch - q.pitch) < 2.5 &&
            (x.travel * (q.pitch - x.pitch) > 0 || Math.abs(x.pitch - q.pitch) < 1.2)) {
          mergeInto(i, i + 1); i--; continue;
        }
        const endsSyllable = !q || !joined(x, q) || q.attack > 0.5;
        if (p && joined(p, x) && !(x.attack > 0.5) && endsSyllable && Math.abs(x.pitch - p.pitch) < 2.5 &&
            (x.travel * (x.pitch - p.pitch) > 0 || Math.abs(x.pitch - p.pitch) < 1.2)) {
          mergeInto(i, i - 1); i--;
        }
      }
    }
    // Too-short notes join the closest-pitched touching neighbour, or are dropped
    for (;;) {
      let k = -1;
      for (let i = 0; i < notes.length; i++) if (notes[i].dur < minDur && (k < 0 || notes[i].dur < notes[k].dur)) k = i;
      if (k < 0) break;
      const x = notes[k];
      const cands = [];
      if (C.absorb && k > 0 && touching(notes[k - 1], x)) cands.push(k - 1);
      if (C.absorb && k + 1 < notes.length && touching(x, notes[k + 1])) cands.push(k + 1);
      if (!cands.length) { notes.splice(k, 1); continue; }
      cands.sort((a, b) => Math.abs(notes[a].pitch - x.pitch) - Math.abs(notes[b].pitch - x.pitch));
      mergeInto(k, cands[0]);
    }
    return notes;
  }

  function analyze(samples, sr, opts) {
    const frames = trackPitch(samples, sr, opts);
    const res = framesToNotes(frames, opts);
    return { frames, notes: res.notes, tuningCents: res.tuningCents, driftCents: res.driftCents, key: res.key };
  }

  // Live pitch of the latest bit of microphone sound (Choir Practice), found the same way as
  // in recordings (pitchTracker above), as far as a live stream allows:
  //  - pYIN candidates with the octave guard, on a half-rate copy; high voices (above 500 Hz)
  //    are searched again at full rate
  //  - the loudness gate and the rough-voices rule, judged from the sound so far (a noise floor
  //    that learns as it goes, and the loudest of the last 150 ms)
  //  - the best path, run forwards only: each call extends it by one step and answers with
  //    where it is now, so one odd frame cannot throw the pitch an octave or drop the voice
  // Same range as the tracker: the lowest bass notes (F#1) up to the whistle notes (G7).
  //   const det = liveDetector(sampleRate); det.need = samples it reads
  //   det.detect(buf, now) -> {midi|null, rms, conf}; now = seconds (default: 12 ms per call)
  //   det.reset() starts afresh (forgets the path and the noise floor)
  function liveDetector(sr, opts) {
    opts = opts || {};
    const minF = opts.minF || 45, maxF = opts.maxF || 3500;
    const f = sr >= 32000 ? 2 : 1; // search at half rate when the rate is high: 4x less work
    const sr2 = sr / f;
    const win = Math.round(sr2 * (opts.winSec || 0.025));
    const minTau = Math.max(2, Math.floor(sr2 / maxF)), maxTau = Math.ceil(sr2 / minF);
    const need = (win + maxTau + 2) * f;
    const d = new Float32Array(maxTau + 3);
    const half = new Float32Array(win + maxTau + 2);
    const fullWin = win * f;
    const fullMin = Math.max(2, Math.floor(sr / maxF));
    const highBelow = sr / 500; // full-rate periods shorter than this are searched again at full rate
    const fullLim = Math.ceil(2.6 * highBelow) + 2;
    const dFull = new Float32Array(fullLim + 3);
    const b = opts.beta || 11.3;
    const guard = opts.octaveGuard === undefined ? [2, 0.02] : opts.octaveGuard;
    const rough = opts.roughVoices !== false;
    const K = 6;
    const tmpT = new Float32Array(32), tmpP = new Float32Array(32), tmpV = new Float32Array(32);
    // best path costs, as in bestPath (per step: a call every 12 ms is close to its 10 ms frames)
    const JUMP = 1.0, SWITCH = 4.0, MEM = 0.25, MEMT = 0.3, FREE = 0.25, EPS = 1e-4;
    let prev, prevU, started, uMidi, uSince, lastT, floorDb, peakDb, hist;
    function reset() {
      prev = []; prevU = 0; started = false; uMidi = NaN; uSince = Infinity;
      lastT = null; floorDb = Infinity; peakDb = -Infinity; hist = [];
    }
    reset();

    // This frame's candidates: [{tau (full-rate period), midi, p, val}], most likely first
    function candidates(buf, off) {
      let n, scale = f;
      if (f === 2) {
        halfRate(buf, off, half.length, half);
        cmndf(half, 0, win, maxTau + 1, d);
      } else cmndf(buf, off, win, maxTau + 1, d);
      n = pyinDips(d, minTau, maxTau, b, tmpT, tmpP, tmpV, 32, guard);
      let top = -1;
      for (let i = 0; i < n; i++) if (top < 0 || tmpP[i] > tmpP[top]) top = i;
      if (f === 2 && top >= 0 && 2 * tmpT[top] < highBelow) {
        const lim = Math.min(fullLim, Math.ceil(2 * tmpT[top] * 2.6) + 2);
        cmndf(buf, off, fullWin, lim + 1, dFull);
        n = pyinDips(dFull, fullMin, lim, b, tmpT, tmpP, tmpV, 32, guard);
        scale = 1;
      }
      const out = [];
      for (let i = 0; i < n; i++) out.push({ tau: scale * tmpT[i], midi: freqToMidi(sr / (scale * tmpT[i])), p: tmpP[i], val: tmpV[i] });
      return out.sort((x, y) => y.p - x.p).slice(0, K);
    }

    // One step of the best path; returns the candidate it is on now (null = no pitch)
    function step(cands, dt) {
      let vsum = 0;
      for (const c of cands) vsum += c.p;
      let bu = 0, fu = -1;
      if (started) {
        bu = prevU;
        for (let i = 0; i < prev.length; i++) { const c = prev[i].cost + SWITCH; if (c < bu) { bu = c; fu = i; } }
      }
      const curU = bu - Math.log(Math.max(EPS, 1 - Math.min(1, vsum)));
      const memOn = uSince < MEMT && !isNaN(uMidi);
      for (const c of cands) {
        let best = SWITCH * 0.5;
        if (started) {
          best = prevU + SWITCH + (memOn ? MEM * Math.min(12, Math.abs(c.midi - uMidi)) * (1 - uSince / MEMT) : 0);
          for (const q of prev) { const x = q.cost + JUMP * Math.max(0, Math.abs(c.midi - q.midi) - FREE); if (x < best) best = x; }
        }
        c.cost = best - Math.log(Math.max(EPS, c.p));
      }
      // memory of the pitch before a break follows the best way into "no pitch"
      if (started) {
        if (fu >= 0) { uMidi = prev[fu].midi; uSince = dt; } else uSince += dt;
      }
      let mn = curU;
      for (const c of cands) if (c.cost < mn) mn = c.cost;
      for (const c of cands) c.cost -= mn;
      prev = cands; prevU = curU - mn; started = true;
      let pick = null, bc = prevU;
      for (const c of cands) if (c.cost < bc) { bc = c.cost; pick = c; }
      return pick;
    }

    return {
      need,
      reset,
      detect(buf, now) {
        const off = buf.length - need;
        if (off < 0) return { midi: null, rms: 0, conf: 0 };
        const t = now !== undefined ? now : lastT === null ? 0 : lastT + 0.012;
        const dt = lastT === null ? 0.012 : Math.min(1, Math.max(0.001, t - lastT));
        lastT = t;
        let e = 0;
        for (let i = 0; i < fullWin; i++) { const x = buf[off + i]; e += x * x; }
        const rms = Math.sqrt(e / fullWin);
        const db = 20 * Math.log10(rms + 1e-9);
        // Loudness gate: the noise floor drops at once and creeps up 1 dB a second, and is never
        // above 25 dB below the loudest lately (which lets go 3 dB a second)
        floorDb = db < floorDb ? db : floorDb + Math.min(db - floorDb, dt);
        peakDb = Math.max(db, peakDb - 3 * dt);
        const lo = Math.max(Math.min(floorDb, peakDb - 25) + 3, -80), gx = (db - lo) / 9;
        const gate = gx <= 0 ? 0 : gx >= 1 ? 1 : gx * gx * (3 - 2 * gx);
        // How close this is to the loudest of the last 150 ms (rough voices, below)
        hist.push(t, db);
        while (hist.length > 2 && hist[0] < t - 0.15) hist.splice(0, 2);
        let mx = db;
        for (let i = 1; i < hist.length; i += 2) if (hist[i] > mx) mx = hist[i];
        const nx = (db - mx + 16) / 8, near = nx <= 0 ? 0 : nx >= 1 ? 1 : nx;

        const cands = rms < 1e-4 || gate <= 0 ? [] : candidates(buf, off);
        let psum = 0, dmin = 1;
        for (const c of cands) { c.p *= gate; psum += c.p; if (c.val < dmin) dmin = c.val; }
        // Rough voices: sound that still clearly repeats and is near the loudest lately counts as voice
        if (rough && cands.length && psum > 0) {
          const x = (0.65 - dmin) / 0.4;
          const want = (x <= 0 ? 0 : x >= 1 ? 1 : x) * gate * near;
          if (want > psum) for (const c of cands) c.p *= want / psum;
        }
        const pick = step(cands, dt);
        if (!pick) return { midi: null, rms, conf: 0 };
        const t0 = pick.tau;
        const period = refinePeriod(buf, off, fullWin, Math.max(2, Math.floor(t0) - 2 * f), Math.ceil(t0) + 2 * f);
        return { midi: freqToMidi(sr / period), rms, conf: 1 - pick.val };
      },
    };
  }

  const api = { liveDetector, analyze, trackPitch, trackPitchAsync, framesToNotes, detectKey, makeKey, CLEANUP, NOTE_NAMES, midiToName, midiToFreq, freqToMidi };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HumEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
