// Writes transcribed music (from notation.js) as MusicXML, and packs it into a
// compressed .mxl file that MuseScore, Finale, Sibelius, Dorico and others can open.
(function (root) {
  'use strict';

  const TYPES = { '8': ['eighth', 0], q: ['quarter', 0], qd: ['quarter', 1], h: ['half', 0], hd: ['half', 1], w: ['whole', 0] };
  const ACC = { '#': ['sharp', 1], b: ['flat', -1], n: ['natural', 0], '': [null, 0] };

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function noteXml(el, barUnits, wholeBarRest) {
    if (el.rest) {
      if (wholeBarRest) return `      <note><rest measure="yes"/><duration>${barUnits}</duration></note>`;
      const [type, dots] = TYPES[el.duration];
      return `      <note><rest/><duration>${el.units}</duration><type>${type}</type>${'<dot/>'.repeat(dots)}</note>`;
    }
    const [letter, octave] = el.key.split('/');
    const step = letter[0].toUpperCase();
    const accSign = letter.slice(1); // '#', 'b' or ''
    const alter = ACC[accSign][1];
    const [type, dots] = TYPES[el.duration];
    const ties = [];
    const tied = [];
    if (el.tiedFromPrev) { ties.push('<tie type="stop"/>'); tied.push('<tied type="stop"/>'); }
    if (el.tieToNext) { ties.push('<tie type="start"/>'); tied.push('<tied type="start"/>'); }
    const accidental = el.accidental ? `<accidental>${ACC[el.accidental][0]}</accidental>` : '';
    return [
      '      <note>',
      `        <pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`,
      `        <duration>${el.units}</duration>`,
      ties.length ? `        ${ties.join('')}` : '',
      `        <type>${type}</type>${'<dot/>'.repeat(dots)}${accidental}`,
      tied.length ? `        <notations>${tied.join('')}</notations>` : '',
      '      </note>',
    ].filter(Boolean).join('\n');
  }

  // Very high passages are written under an 8va line, as engravers do, instead of climbing four
  // or more ledger lines above the treble staff (whistle notes reach seven). The notes keep their
  // true pitches: MusicXML's octave-shift tells readers to draw them an octave lower (OSMD and
  // music21 read it that way). Treble staves only. Returns, per note or rest of all the bars in
  // order, whether it is in a passage.
  const stepOf = (key) => { const [l, o] = key.split('/'); return 7 * +o + 'cdefgab'.indexOf(l[0].toLowerCase()); };
  const OTTAVA_FROM = 7 * 6 + 4; // G6, on the 4th ledger line: a passage starts around such a note
  const OTTAVA_KEEP = 7 * 6;     // C6 and up stay in it (drawn from C5 up, inside the staff)
  function ottavaPassages(measures, clef, opts) {
    const evs = [].concat(...measures);
    const on = evs.map(() => false);
    if ((clef && clef !== 'treble') || (opts && opts.ottava === false)) return on;
    const high = (e, lim) => e.rest || stepOf(e.key) >= lim;
    for (let i = 0; i < evs.length; i++) {
      if (on[i] || !high(evs[i], OTTAVA_FROM) || evs[i].rest) continue;
      let a = i, b = i;
      while (a > 0 && high(evs[a - 1], OTTAVA_KEEP)) a--;
      while (b < evs.length - 1 && high(evs[b + 1], OTTAVA_KEEP)) b++;
      while (evs[a].rest) a++; // a passage starts and ends on a note
      while (evs[b].rest) b--;
      for (let k = a; k <= b; k++) on[k] = true;
    }
    return on;
  }
  const OTTAVA_START = '      <direction placement="above"><direction-type><octave-shift type="down" size="8" number="1"/></direction-type></direction>';
  const OTTAVA_STOP = '      <direction><direction-type><octave-shift type="stop" size="8" number="1"/></direction-type></direction>';
  // Writes one note or rest (the g-th of its part), with the 8va line starting or ending around it
  function noteWithOttava(out, on, g, el, barUnits, wholeBarRest) {
    if (on[g] && !on[g - 1]) out.push(OTTAVA_START);
    out.push(noteXml(el, barUnits, wholeBarRest));
    if (on[g] && !on[g + 1]) out.push(OTTAVA_STOP);
  }

  // music: the object returned by Notation.transcribe. opts.ottava = false leaves out the 8va lines.
  function toMusicXML(music, opts) {
    opts = opts || {};
    const title = opts.title || 'My hummed tune';
    const [beats, beatType] = music.timeSig.split('/');
    const clef = music.clef === 'bass' ? '<sign>F</sign><line>4</line>' : '<sign>G</sign><line>2</line>';
    const on = ottavaPassages(music.measures, music.clef, opts);
    let g = 0; // index of the note or rest across all bars
    const measures = music.measures.map((m, i) => {
      const parts = [`    <measure number="${i + 1}">`];
      if (i === 0) {
        parts.push(
          '      <attributes>',
          '        <divisions>2</divisions>', // 2 per quarter note, so an eighth note lasts 1
          `        <key><fifths>${music.key.acc}</fifths><mode>major</mode></key>`,
          `        <time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>`,
          `        <clef>${clef}</clef>`,
          '      </attributes>',
          '      <direction placement="above"><direction-type><metronome>' +
            `<beat-unit>quarter</beat-unit><per-minute>${music.bpm}</per-minute></metronome></direction-type>` +
            `<sound tempo="${music.bpm}"/></direction>`
        );
      }
      const wholeBarRest = m.length === 1 && m[0].rest && m[0].units === music.barUnits;
      m.forEach((el) => noteWithOttava(parts, on, g++, el, music.barUnits, wholeBarRest));
      if (i === music.measures.length - 1) parts.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
      parts.push('    </measure>');
      return parts.join('\n');
    });
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
      '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
      '<score-partwise version="4.0">',
      `  <work><work-title>${esc(title)}</work-title></work>`,
      '  <identification><encoding><software>Song Making Machine</software>' +
        `<encoding-date>${(opts.date || new Date()).toISOString().slice(0, 10)}</encoding-date></encoding></identification>`,
      '  <part-list>',
      '    <score-part id="P1"><part-name>Voice</part-name>' +
        '<score-instrument id="P1-I1"><instrument-name>Piano</instrument-name></score-instrument>' +
        '<midi-instrument id="P1-I1"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument></score-part>',
      '  </part-list>',
      '  <part id="P1">',
      measures.join('\n'),
      '  </part>',
      '</score-partwise>',
      '',
    ].join('\n');
  }


  // ---- Several parts (for generated harmony) ----
  const CLEFS = {
    treble: '<sign>G</sign><line>2</line>',
    treble8: '<sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change>', // tenor: sounds an octave lower
    bass: '<sign>F</sign><line>4</line>',
  };
  function harmonyXml(ch) {
    return `      <harmony><root><root-step>${ch.step}</root-step>${ch.alter ? `<root-alter>${ch.alter}</root-alter>` : ''}</root>` +
      `<kind text="${ch.kind === 'minor' ? 'm' : ''}">${ch.kind}</kind></harmony>`;
  }
  // score: { title, key, timeSig, bpm, barUnits, parts: [{ name, clef, measures }], chords: [{ bar, at, step, alter, kind }] }
  // Measures come from Notation.layout. Chord symbols are written above the first part.
  // opts.ottava = false leaves out the 8va lines.
  function toScoreXML(score, opts) {
    opts = opts || {};
    const [beats, beatType] = score.timeSig.split('/');
    const nBars = Math.max(...score.parts.map((p) => p.measures.length));
    const restBar = [{ rest: true, units: score.barUnits, duration: 'w' }];
    const partsXml = score.parts.map((part, pi) => {
      const out = [`  <part id="P${pi + 1}">`];
      const bars = [];
      for (let i = 0; i < nBars; i++) bars.push(part.measures[i] || restBar);
      const on = ottavaPassages(bars, part.clef, opts);
      let g = 0; // index of the note or rest across all bars of this part
      for (let i = 0; i < nBars; i++) {
        const m = bars[i];
        out.push(`    <measure number="${i + 1}">`);
        if (i === 0) {
          out.push(
            '      <attributes>',
            '        <divisions>2</divisions>',
            `        <key><fifths>${score.key.acc}</fifths><mode>${score.mode || 'major'}</mode></key>`,
            `        <time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>`,
            `        <clef>${CLEFS[part.clef] || CLEFS.treble}</clef>`,
            '      </attributes>'
          );
          if (pi === 0) out.push('      <direction placement="above"><direction-type><metronome>' +
            `<beat-unit>quarter</beat-unit><per-minute>${score.bpm}</per-minute></metronome></direction-type>` +
            `<sound tempo="${score.bpm}"/></direction>`);
        }
        const chords = pi === 0 ? (score.chords || []).filter((c) => c.bar === i).sort((a, b) => a.at - b.at) : [];
        const placed = new Set();
        const wholeBarRest = m.length === 1 && m[0].rest && m[0].units === score.barUnits;
        let pos = 0;
        for (const el of m) {
          chords.forEach((c, k) => { if (!placed.has(k) && c.at <= pos) { out.push(harmonyXml(c)); placed.add(k); } });
          noteWithOttava(out, on, g++, el, score.barUnits, wholeBarRest);
          pos += el.units;
        }
        // a chord that changes in the middle of a held note: step back to its place, write it, step forward again
        chords.forEach((c, k) => {
          if (placed.has(k)) return;
          const back = score.barUnits - c.at;
          out.push(`      <backup><duration>${back}</duration></backup>`, harmonyXml(c), `      <forward><duration>${back}</duration></forward>`);
        });
        if (i === nBars - 1) out.push('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
        out.push('    </measure>');
      }
      out.push('  </part>');
      return out.join('\n');
    });
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
      '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
      '<score-partwise version="4.0">',
      `  <work><work-title>${esc(score.title || 'My song')}</work-title></work>`,
      '  <identification><encoding><software>Song Making Machine</software>' +
        `<encoding-date>${(opts.date || new Date()).toISOString().slice(0, 10)}</encoding-date></encoding></identification>`,
      '  <part-list>',
      ...score.parts.map((p, i) => `    <score-part id="P${i + 1}"><part-name>${esc(p.name)}</part-name>` +
        `<score-instrument id="P${i + 1}-I1"><instrument-name>${i === 0 ? 'Voice' : 'Choir Aahs'}</instrument-name></score-instrument>` +
        `<midi-instrument id="P${i + 1}-I1"><midi-channel>${i + 1}</midi-channel><midi-program>${i === 0 ? 1 : 53}</midi-program></midi-instrument></score-part>`),
      '  </part-list>',
      ...partsXml,
      '</score-partwise>',
      '',
    ].join('\n');
  }

  // ---- Minimal ZIP writer (stored, no compression) ----
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    return Uint8Array.from(Buffer.from(s, 'utf8'));
  }
  function zip(files) {
    const chunks = [];
    const central = [];
    let offset = 0;
    const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
    const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
    for (const f of files) {
      const name = utf8(f.name);
      const data = typeof f.data === 'string' ? utf8(f.data) : f.data;
      const crc = crc32(data);
      // DOS date 2024-01-01 00:00
      const time = 0, date = ((2024 - 1980) << 9) | (1 << 5) | 1;
      const local = new Uint8Array([
        ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(time), ...u16(date),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0),
      ]);
      chunks.push(local, name, data);
      central.push(new Uint8Array([
        ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(time), ...u16(date),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(offset),
      ]), name);
      offset += local.length + name.length + data.length;
    }
    const cdSize = central.reduce((a, c) => a + c.length, 0);
    const end = new Uint8Array([
      ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
      ...u32(cdSize), ...u32(offset), ...u16(0),
    ]);
    const all = [...chunks, ...central, end];
    const out = new Uint8Array(all.reduce((a, c) => a + c.length, 0));
    let p = 0;
    for (const c of all) { out.set(c, p); p += c.length; }
    return out;
  }

  // Compressed MusicXML: a zip whose first entry is "mimetype", then the container and the score
  function toMXL(music, opts) {
    return xmlToMXL(toMusicXML(music, opts));
  }

  // Packs any MusicXML text (for example from the photo reader) as .mxl
  function xmlToMXL(xml) {
    return zip([
      { name: 'mimetype', data: 'application/vnd.recordare.musicxml' },
      {
        name: 'META-INF/container.xml',
        data: '<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles>' +
          '<rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/>' +
          '</rootfiles></container>\n',
      },
      { name: 'score.musicxml', data: xml },
    ]);
  }

  const api = { toMusicXML, toScoreXML, toMXL, xmlToMXL, zip, crc32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MusicXML = api;
})(typeof window !== 'undefined' ? window : globalThis);
