// Microphone level and plain-words tips, shared by Hum to Piano, Auto Harmony and Choir Practice:
// a voice that is too quiet, too loud (clipping) or buried in background noise gives poor notes.
// Works in the browser and in Node (for tests). No dependencies.
//   const m = MicLevel.meter(sampleRate); m.feed(samples) with each new block of sound
//   m.read() -> {db, fill (0..1 for a meter, -60..0 dB), zone: 'wait'|'good'|'quiet'|'loud', tip: text|null}
//   MicLevel.check(samples, sampleRate) -> {kind: 'quiet'|'loud'|'noisy', tip} or null, for a whole take
(function (root) {
  'use strict';
  const QUIET_DB = -42; // a voice below this (RMS, dB below full scale) is hard to pick out
  const CLIP = 0.98;    // samples this close to full scale have been cut off (distortion)
  const SNR_DB = 15;    // a voice less than this far above the room's own noise is buried in it
  const NOISE_DB = -50; // ...when the room itself is louder than this (else the voice is just quiet)
  const BLOCK = 0.05;   // judged in 50 ms blocks
  const TIPS = {
    quiet: 'Hard to hear you: sing closer to the microphone or a little louder.',
    loud: 'Too loud: the sound is distorting. Move back a little or sing a little softer.',
    noisy: 'Lots of background noise: a quieter spot gives cleaner notes.',
  };
  const AFTER = {
    quiet: 'Your recording was very quiet, so some notes may be missing. Next time, sing closer to the microphone.',
    loud: 'Your recording was so loud that it distorted, which can throw notes off. Next time, move back a little.',
    noisy: 'Your recording had a lot of background noise, so some notes may be off. A quieter spot helps.',
  };
  const dbOf = (ms) => 10 * Math.log10(ms + 1e-12);

  // What is wrong, if anything, given the voice level, the room's noise and the clipped blocks
  function judge(voice, floor, clips) {
    if (clips >= 2) return 'loud';
    if (voice < QUIET_DB) return 'quiet';
    if (voice - floor < SNR_DB) return floor > NOISE_DB ? 'noisy' : 'quiet';
    return null;
  }

  function meter(sr) {
    const step = Math.max(1, Math.round(sr * BLOCK));
    let acc = 0, n = 0, peak = 0, t = 0, prevDb = null, floor = Infinity, shown = -60;
    const blocks = []; // [t, dB, clipped] of the last 3 s
    let out = { db: -120, fill: 0, zone: 'wait', tip: null };
    function close() {
      t += BLOCK;
      const db = dbOf(acc / n);
      // the room's noise: the quietest 100 ms so far (a pause, or before you start)
      if (prevDb !== null) floor = Math.min(floor, (db + prevDb) / 2);
      prevDb = db;
      blocks.push([t, db, peak >= CLIP]);
      while (blocks.length && blocks[0][0] <= t - 3) blocks.shift();
      let voice = -120, clips = 0;
      for (const b of blocks) { if (b[1] > voice) voice = b[1]; if (b[2] && b[0] > t - 2) clips++; }
      // the meter jumps up at once and falls back gently
      shown = Math.max(db, shown - 1.5);
      const kind = clips >= 2 ? 'loud' : t < 3 ? null : judge(voice, floor, clips);
      out = {
        db, fill: Math.max(0, Math.min(1, (shown + 60) / 60)),
        zone: kind === 'loud' ? 'loud' : kind ? 'quiet' : t < 3 ? 'wait' : 'good',
        tip: kind ? TIPS[kind] : null,
      };
      acc = 0; n = 0; peak = 0;
    }
    return {
      feed(x) {
        for (let i = 0; i < x.length; i++) {
          const v = x[i];
          acc += v * v; n++;
          const a = v < 0 ? -v : v;
          if (a > peak) peak = a;
          if (n >= step) close();
        }
      },
      read() { return out; },
    };
  }

  // A whole take: the voice is its loud blocks (95th percentile), the room its quietest 100 ms
  function check(x, sr) {
    const step = Math.max(1, Math.round(sr * BLOCK));
    const dbs = [];
    let clips = 0;
    for (let s = 0; s + step <= x.length; s += step) {
      let e = 0, pk = 0;
      for (let i = s; i < s + step; i++) { const v = x[i]; e += v * v; const a = v < 0 ? -v : v; if (a > pk) pk = a; }
      dbs.push(dbOf(e / step));
      if (pk >= CLIP) clips++;
    }
    if (dbs.length < 10) return null; // under half a second: nothing to judge
    let floor = Infinity;
    for (let i = 1; i < dbs.length; i++) floor = Math.min(floor, (dbs[i] + dbs[i - 1]) / 2);
    const voice = dbs.slice().sort((a, b) => a - b)[Math.floor(dbs.length * 0.95)];
    // clipped in at least 3 blocks, and in at least 1% of them: more than a stray click
    const kind = judge(voice, floor, clips >= 3 && clips >= dbs.length * 0.01 ? 2 : 0);
    return kind ? { kind, tip: AFTER[kind] } : null;
  }

  const api = { meter, check, TIPS, AFTER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MicLevel = api;
})(typeof window !== 'undefined' ? window : globalThis);
