// Hum to Piano in a real browser: the sheet music (OpenSheetMusicDisplay, from docs/vendor/)
// matches the notes found, lights up during playback, and no page needs a CDN.
//   node build.js && node test/hum-page.test.js
const path = require('path');
const { chromium } = require('playwright');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
const url = (f) => 'file://' + path.join(__dirname, '..', 'docs', f);

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // No internet at all: only the page's own files load
  const outside = [];
  await page.route(/^https?:/, (r) => { outside.push(r.request().url()); r.abort(); });

  await page.goto(url('index.html'));
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#notes .note').length > 3, null, { timeout: 20000 });
  await page.click('#tabSheet');
  await page.waitForSelector('#sheet svg', { timeout: 15000 });

  for (const ts of ['4/4', '3/4', '6/8']) {
    await page.selectOption('#timeSig', ts);
    await page.waitForFunction((ts) => { const s = window.__hum.state; return s.sheetNotes.length && s.music && s.music.timeSig === ts; }, ts, { timeout: 10000 });
    const m = await page.evaluate(() => {
      const s = window.__hum.state;
      const evs = [].concat(...s.music.measures);
      const offs = new Set(s.sheetNotes.filter((x) => !x._ev.rest).map((x) => x.pitch - x._ev.midi));
      return { evs: evs.length, drawn: s.sheetNotes.length, offs: [...offs], restsMatch: s.sheetNotes.every((x) => !!x._ev.rest === (x.pitch == null)) };
    });
    // OSMD counts octaves from C0 = 0 where MIDI counts from C-1 = 0, so its pitches sit 12 lower
    check(`${ts}: every written note is drawn at its pitch`, m.evs === m.drawn && m.offs.length === 1 && m.offs[0] === -12 && m.restsMatch, JSON.stringify(m));
  }

  await page.click('#playBtn');
  await page.waitForFunction(() => document.querySelectorAll('#sheet .vf-stavenote.on').length === 1, null, { timeout: 5000 }).catch(() => {});
  check('playback lights up the note on the staff', (await page.$$('#sheet .vf-stavenote.on')).length === 1);
  await page.click('#stopBtn');
  await page.click('#tabRoll');

  // ---------- Clean up: five strengths, fine-tune sliders, key and tuning ----------
  const tuneState = () => page.evaluate(() => {
    const s = window.__hum.state, ns = s.corr ? s.corr.notes : [];
    const avg = (f) => ns.reduce((a, n) => a + Math.abs(f(n)), 0) / Math.max(1, ns.length);
    return {
      level: s.tune.level, pressed: [...document.querySelectorAll('#cleanSeg button[aria-pressed="true"]')].map((b) => b.dataset.level),
      before: avg((n) => n.before), after: avg((n) => n.after), moved: s.corr ? s.corr.shift.some((x) => Math.abs(x) > 0.005) : false,
      tunedLegend: !document.querySelector('#legTuned').hidden, tag: document.querySelector('#fineTag').textContent,
      reset: document.querySelector('#resetFine').disabled, notes: s.notes.length, version: s.version,
    };
  });
  const levels = await page.$$eval('#cleanSeg button', (bs) => bs.map((b) => b.dataset.level));
  check('Clean up has five strengths', levels.join(' ') === 'off gentle natural tight hard', levels.join(' '));
  let ts0 = await tuneState();
  check('Natural is the starting strength', ts0.level === 'natural' && ts0.pressed.join() === 'natural');
  const after = {};
  for (const lvl of levels) {
    await page.click(`#cleanSeg button[data-level="${lvl}"]`);
    await page.waitForTimeout(150);
    after[lvl] = await tuneState();
  }
  check('Off leaves the voice as sung and hides the tuned line', !after.off.moved && !after.off.tunedLegend && after.off.pressed.join() === 'off');
  check('each strength tunes closer than the one before', after.gentle.after < after.gentle.before && after.natural.after <= after.gentle.after && after.tight.after <= after.natural.after + 0.5 && after.hard.after <= after.tight.after + 0.5,
    levels.map((l) => `${l} ${after[l].after.toFixed(1)}`).join(', '));
  check('Hard puts every note right on pitch', after.hard.after < 1 && after.hard.tunedLegend, `${after.hard.after.toFixed(2)} cents`);
  check('every strength still finds the notes', levels.every((l) => after[l].notes >= 12), levels.map((l) => after[l].notes).join(' '));

  await page.click('#cleanSeg button[data-level="natural"]');
  await page.click('#fine summary');
  await page.$eval('#sl-speed', (el) => { el.value = 0; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(150);
  let tsf = await tuneState();
  const speedOut = await page.textContent('#sl-speed-out');
  check('moving a fine-tune slider marks the settings as adjusted', tsf.tag === 'adjusted' && !tsf.reset && speedOut === 'instant', `${tsf.tag} ${speedOut}`);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#notes .note').length > 3, null, { timeout: 20000 });
  tsf = await tuneState();
  check('Clean up settings are remembered', tsf.level === 'natural' && tsf.tag === 'adjusted' && (await page.inputValue('#sl-speed')) === '0');
  await page.click('#fine summary');
  await page.click('#resetFine');
  tsf = await tuneState();
  check('Reset puts the sliders back to the strength', tsf.tag === '' && tsf.reset && (await page.inputValue('#sl-speed')) === '70');

  // Key: forcing a key snaps in-between notes to its scale; None keeps every semitone
  await page.selectOption('#keySel', '7:major');
  await page.waitForTimeout(200);
  const gKey = await page.evaluate(() => ({ key: window.__hum.state.key && window.__hum.state.key.name, opt: document.querySelector('#keySel').value }));
  check('a chosen key is used for the notes', gKey.opt === '7:major' && /^G/.test(gKey.key || ''), JSON.stringify(gKey));
  await page.selectOption('#keySel', 'auto');
  await page.waitForTimeout(200);
  check('Auto key names the key it found', /^Auto: C major$/.test(await page.$eval('#keySel option[value="auto"]', (o) => o.textContent)));

  // Tuning: standard A = 440 Hz moves the voice to concert pitch (the example sings 27 cents flat)
  await page.selectOption('#refSel', 'a440');
  await page.waitForTimeout(200);
  const a440 = await page.evaluate(() => ({ info: document.querySelector('#tuneInfo').textContent, targets: window.__hum.state.corr.notes.every((n) => Math.abs(n.target - Math.round(n.target)) < 1e-9) }));
  check('A = 440 Hz tunes to standard pitch', a440.targets && /standard pitch/.test(a440.info), a440.info);
  await page.selectOption('#refSel', 'voice');
  await page.waitForTimeout(200);

  // Hear it: the tuned voice is made, plays, switches with your own voice, and saves as .wav
  const tuned = await page.evaluate(async () => {
    const t = await window.__hum.ensureTuned();
    const s = window.__hum.state;
    let diff = 0;
    for (let i = 0; i < t.samples.length; i++) diff = Math.max(diff, Math.abs(t.samples[i] - s.hq.samples[i]));
    return { n: t.samples.length, hq: s.hq.samples.length, sr: t.sr, diff, finite: t.samples.every((x) => isFinite(x) && Math.abs(x) <= 1.5) };
  });
  check('the tuned voice is made from your recording', tuned.n === tuned.hq && tuned.diff > 0.01 && tuned.finite, JSON.stringify(tuned));
  await page.click('#playTunedBtn');
  await page.waitForFunction(() => window.__hum.state.voice === 'tuned', null, { timeout: 5000 }).catch(() => {});
  const playing = await page.evaluate(() => ({ voice: window.__hum.state.voice, pressed: document.querySelector('#playTunedBtn').getAttribute('aria-pressed') }));
  check('Play tuned voice plays it', playing.voice === 'tuned' && playing.pressed === 'true', JSON.stringify(playing));
  await page.waitForTimeout(400);
  await page.click('#playOrigBtn');
  await page.waitForTimeout(100);
  const ab = await page.evaluate(() => ({ voice: window.__hum.state.voice, at: window.__hum.state.playhead }));
  check('Play my voice switches to the original at the same moment', ab.voice === 'orig' && ab.at > 0.2, JSON.stringify(ab));
  await page.click('#stopBtn');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#saveTunedBtn')]);
  const wavPath = await dl.path();
  const wav = require('fs').readFileSync(wavPath);
  check('Save tuned voice gives a .wav file', /\.wav$/.test(dl.suggestedFilename()) && wav.toString('ascii', 0, 4) === 'RIFF' && wav.length === 44 + 2 * tuned.n, `${dl.suggestedFilename()} ${wav.length} bytes`);

  // A low, rough voice end to end (a riff down to B1, sung near the bottom of a man's range):
  // its notes are found, the pitch view shows the whole pitch line, the sheet music draws them
  const fs = require('fs'), os = require('os');
  const low = require('./singers.js').takeLow(0);
  const lowWav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hum-low-')), 'low-riff.wav');
  fs.writeFileSync(lowWav, require('../src/tune.js').wav(low.samples, low.sr));
  await page.setInputFiles('#fileIn', lowWav);
  await page.waitForFunction(() => /low-riff/.test(window.__hum.state.source) && !window.__hum.state.busy, null, { timeout: 30000 });
  await page.waitForTimeout(200);
  const lowRes = await page.evaluate(() => {
    const s = window.__hum.state, pts = s.frames.filter((f) => f.midi !== null);
    const shown = pts.filter((f) => f.midi >= s.rows.lo - 0.5 && f.midi <= s.rows.hi + 0.5).length;
    return { notes: s.notes.map((n) => n.name).join(' '), lowest: Math.min(...s.notes.map((n) => n.midi)), voiced: pts.length, shown, rows: s.rows };
  });
  check('a low, rough voice: its notes are found, down to B1', lowRes.notes.split(' ').length >= 12 && lowRes.lowest === 35, lowRes.notes);
  check('the pitch view shows the whole pitch line', lowRes.voiced > 300 && lowRes.shown >= 0.97 * lowRes.voiced, JSON.stringify({ voiced: lowRes.voiced, shown: lowRes.shown, rows: lowRes.rows }));
  await page.click('#tabSheet');
  await page.waitForFunction(() => { const s = window.__hum.state; return s.sheetNotes.length && /low-riff/.test(s.source); }, null, { timeout: 15000 });
  const lowSheet = await page.evaluate(() => { const s = window.__hum.state; return { evs: [].concat(...s.music.measures).length, drawn: s.sheetNotes.length, clef: s.music.clef }; });
  check('the sheet music draws every note of it, in the bass clef', lowSheet.evs === lowSheet.drawn && lowSheet.clef === 'bass', JSON.stringify(lowSheet));
  await page.click('#tabRoll');

  // The whistle register end to end (C6 up to G7, the very top of the highest voices)
  const high = require('./singers.js').takeHigh(2);
  const highWav = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hum-high-')), 'whistle.wav');
  fs.writeFileSync(highWav, require('../src/tune.js').wav(high.samples, high.sr));
  await page.setInputFiles('#fileIn', highWav);
  await page.waitForFunction(() => /whistle/.test(window.__hum.state.source) && !window.__hum.state.busy, null, { timeout: 30000 });
  await page.waitForTimeout(200);
  const highRes = await page.evaluate(() => {
    const s = window.__hum.state, pts = s.frames.filter((f) => f.midi !== null);
    const shown = pts.filter((f) => f.midi >= s.rows.lo - 0.5 && f.midi <= s.rows.hi + 0.5).length;
    return { notes: s.notes.map((n) => n.name).join(' '), highest: Math.max(...s.notes.map((n) => n.midi)), voiced: pts.length, shown, rows: s.rows };
  });
  check('whistle notes: every one found, up to G7', highRes.notes === 'C6 E6 G6 C7 E7 G7 E7 C7 G6 E6 C6' && highRes.highest === 103, highRes.notes);
  check('the pitch view shows them all', highRes.voiced > 300 && highRes.shown >= 0.97 * highRes.voiced, JSON.stringify({ voiced: highRes.voiced, shown: highRes.shown, rows: highRes.rows }));
  await page.click('#tabSheet');
  await page.waitForFunction(() => { const s = window.__hum.state; return s.sheetNotes.length && /whistle/.test(s.source); }, null, { timeout: 15000 });
  const highSheet = await page.evaluate(() => { const s = window.__hum.state; return { evs: [].concat(...s.music.measures).length, drawn: s.sheetNotes.length, clef: s.music.clef, marks: [...document.querySelectorAll('#sheet text')].map((t) => t.textContent).join('') }; });
  check('the sheet music draws every whistle note, in the treble clef', highSheet.evs === highSheet.drawn && highSheet.clef === 'treble', JSON.stringify(highSheet));
  check('very high notes are written under an 8va line', /8va/.test(highSheet.marks), highSheet.marks.slice(0, 60));
  await page.click('#tabRoll');

  // Level tips: a take that is far too quiet, or so loud it clips, gets a tip with the result
  const take = require('./singers.js').take(1);
  for (const [name, k, want] of [['quiet', 0.01, /very quiet/], ['loud', 4, /so loud that it distorted/]]) {
    const x = take.samples.map((s) => Math.max(-1, Math.min(1, s * k)));
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hum-level-')), `take-${name}.wav`);
    fs.writeFileSync(f, require('../src/tune.js').wav(x, take.sr));
    await page.setInputFiles('#fileIn', f);
    await page.waitForFunction((n) => new RegExp(n).test(window.__hum.state.source) && !window.__hum.state.busy && !/Reading/.test(document.getElementById('status').textContent), `take-${name}`, { timeout: 30000 });
    const st = await page.evaluate(() => ({ text: document.getElementById('status').textContent, warn: document.getElementById('status').classList.contains('warn') }));
    check(`a ${name === 'quiet' ? 'very quiet' : 'clipped'} recording gets a tip with the result`, want.test(st.text) && st.warn, st.text);
  }

  // Older saved names still work (Medium and Strong became Natural and Tight)
  for (const [old, now] of [['medium', 'natural'], ['strong', 'tight'], ['light', 'gentle']]) {
    await page.evaluate((old) => { localStorage.clear(); localStorage.setItem('cleanup', old); }, old);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#notes .note').length > 3, null, { timeout: 20000 });
    const got = (await tuneState()).pressed.join();
    check(`a saved "${old}" setting opens as ${now}`, got === now, got);
  }
  await page.evaluate(() => localStorage.clear());

  // Every page opens without a CDN: its libraries come from docs/vendor/
  for (const f of ['harmony.html', 'photo.html', 'practice.html']) {
    await page.goto(url(f));
    await page.waitForLoadState('load');
    check(`${f}: sheet music library loads from the app's own files`, await page.evaluate(() => !!window.opensheetmusicdisplay));
  }
  const cdn = outside.filter((u) => !/fonts\.(googleapis|gstatic)\.com/.test(u));
  check('nothing is fetched from a CDN (only optional web fonts)', cdn.length === 0, cdn.join(' '));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nAll Hum to Piano page checks passed');
  process.exit(failed ? 1 : 0);
})();
