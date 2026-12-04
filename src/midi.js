// Standard MIDI files (.mid), for music apps such as GarageBand, FL Studio, BandLab, Logic and
// Ableton, which read MIDI rather than sheet music. Works in the browser and in Node. No dependencies.
//   MidiFile.write(song) -> Uint8Array: a type 1 file, with a tempo track and then one track per part
//   song: { title, bpm, timeSig: '4/4', key: { acc, minor }, tracks: [{ name, program, notes }] }
//     bpm: quarter notes per minute. key.acc: sharps (+) or flats (-) in the key signature.
//     program: General MIDI instrument, counted from 0 (0 is the piano, 52 choir "aahs").
//     notes: [{ u, lenU, midi, vel }] on the app's grid: u and lenU in eighth notes (lenU may be
//     fractional), vel from 0 to 1 (0.8 if left out).
//   MidiFile.notesFromBars(measures) -> notes of bars made by Notation.layout, tied pieces joined
(function (root) {
  'use strict';
  const PPQ = 480;       // ticks per quarter note
  const PER_U = PPQ / 2; // ticks per eighth note, the app's grid step

  // A number in MIDI's variable-length form: 7 bits a byte, the high bit set on all but the last
  function vlq(n) {
    n = Math.max(0, Math.round(n));
    const out = [n & 0x7f];
    while ((n = Math.floor(n / 128)) > 0) out.unshift((n & 0x7f) | 0x80);
    return out;
  }
  function utf8(s) {
    const str = String(s);
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    return Array.from(Buffer.from(str, 'utf8'));
  }
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n) => [(n >>> 8) & 255, n & 255];
  const meta = (type, data) => [0xff, type].concat(vlq(data.length), data);
  const chunk = (id, bytes) => utf8(id).concat(u32(bytes.length), bytes);

  // Timed events -> a track's bytes: delta times, and End of Track at endTick.
  // At the same tick, events keep their order value (names first, note-offs before note-ons).
  function trackBytes(events, endTick) {
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const out = [];
    let last = 0;
    for (const e of events) {
      const d = vlq(e.tick - last);
      for (let i = 0; i < d.length; i++) out.push(d[i]);
      for (let i = 0; i < e.bytes.length; i++) out.push(e.bytes[i]);
      last = e.tick;
    }
    return out.concat(vlq(Math.max(0, endTick - last)), meta(0x2f, []));
  }

  // Notes in ticks, in time order. A note that sounds again before it has ended is cut short where
  // the next one starts, because one MIDI channel can only hold each key down once.
  function toTicks(notes) {
    const list = (notes || [])
      .filter((n) => n && n.lenU > 0 && n.midi >= 0 && n.midi <= 127)
      .map((n) => ({ on: Math.round(n.u * PER_U), off: Math.round((n.u + n.lenU) * PER_U), midi: Math.round(n.midi), vel: n.vel }))
      .filter((n) => n.on >= 0 && n.off > n.on)
      .sort((a, b) => a.on - b.on || a.midi - b.midi);
    const held = {};
    for (const n of list) {
      const prev = held[n.midi];
      if (prev && prev.off > n.on) prev.off = n.on;
      held[n.midi] = n;
    }
    return list.filter((n) => n.off > n.on);
  }

  function write(song) {
    const [num, den] = String(song.timeSig || '4/4').split('/').map(Number);
    const bpm = song.bpm > 0 ? song.bpm : 100;
    const key = song.key || { acc: 0 };
    const tracks = (song.tracks || []).map((t, i) => ({ ...t, ticks: toTicks(t.notes), ch: Math.min(15, i < 9 ? i : i + 1) })); // channel 10 is for drums
    // Every track ends on the barline after the last note, so a music app shows whole bars
    const barTicks = Math.round((num * 4 / den) * PPQ);
    let lastOff = 0;
    for (const t of tracks) for (const n of t.ticks) if (n.off > lastOff) lastOff = n.off;
    const end =Math.max(barTicks, Math.ceil(lastOff / barTicks) * barTicks);

    const tempo = Math.round(60e6 / bpm); // microseconds per quarter note
    const click = den === 8 && num % 3 === 0 && num > 3 ? 36 : Math.round(96 / den); // MIDI clocks per beat (6/8: a dotted quarter)
    const conductor = trackBytes([
      { tick: 0, order: 0, bytes: meta(0x03, utf8(song.title || 'My song')) },
      { tick: 0, order: 1, bytes: meta(0x58, [num, Math.round(Math.log2(den)), click, 8]) },
      { tick: 0, order: 2, bytes: meta(0x59, [(Math.round(key.acc || 0) + 256) & 255, key.minor ? 1 : 0]) },
      { tick: 0, order: 3, bytes: meta(0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]) },
    ], end);

    const parts = tracks.map((t, i) => {
      const ev = [
        { tick: 0, order: 0, bytes: meta(0x03, utf8(t.name || 'Part ' + (i + 1))) },
        { tick: 0, order: 1, bytes: [0xc0 | t.ch, (t.program || 0) & 127] },
      ];
      for (const n of t.ticks) {
        const vel = Math.max(1, Math.min(127, Math.round((n.vel == null ? 0.8 : n.vel) * 127)));
        ev.push({ tick: n.off, order: 2, bytes: [0x80 | t.ch, n.midi, 0] });
        ev.push({ tick: n.on, order: 3, bytes: [0x90 | t.ch, n.midi, vel] });
      }
      return trackBytes(ev, end);
    });

    let bytes = chunk('MThd', [].concat(u16(1), u16(1 + parts.length), u16(PPQ)));
    bytes = bytes.concat(chunk('MTrk', conductor));
    for (const p of parts) bytes = bytes.concat(chunk('MTrk', p));
    return Uint8Array.from(bytes);
  }

  // Bars from Notation.layout -> notes on the grid, with notes tied over a barline joined into one
  function notesFromBars(measures) {
    const out = [];
    let u = 0, open = null;
    for (const m of measures || []) {
      for (const el of m) {
        if (el.rest) open = null;
        else {
          if (el.tiedFromPrev && open && open.midi === el.midi) open.lenU += el.units;
          else { open = { u, lenU: el.units, midi: el.midi }; out.push(open); }
          if (!el.tieToNext) open = null;
        }
        u += el.units;
      }
    }
    return out;
  }

  const api = { write, notesFromBars, PPQ };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MidiFile = api;
})(typeof window !== 'undefined' ? window : globalThis);
