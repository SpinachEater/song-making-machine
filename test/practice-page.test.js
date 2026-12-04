// Choir Practice page, end to end in a real browser: parts from MusicXML, and a simulated
// singer fed in as the microphone, scored live.
//   node build.js && node test/practice-page.test.js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
const fx = (f) => path.join(__dirname, 'fixtures', f);

// Replaces the microphone with a singer that follows the page: it sings the note of your part
// that is due now, off by `cents`, `lateMs` late, and `octave` octaves away; with `legato`, it
// goes straight from note to note without a break.
function fakeSinger() {
  window.__singer = { cents: 0, lateMs: 0, octave: 0, on: true, legato: false, gain: 0.3 };
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(); osc.type = 'sawtooth';
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800;
    const g = ctx.createGain(); g.gain.value = 0;
    const dest = ctx.createMediaStreamDestination();
    osc.connect(lp); lp.connect(g); g.connect(dest); osc.start();
    setInterval(() => {
      const pr = window.__practice;
      const ac = pr && pr.audio();
      const s = pr && pr.state.session;
      if (!ac || !s) { g.gain.value = 0; return; }
      const line = pr.state.lines.find((l) => l.id === pr.state.mine);
      const at = pr.positionAt(ac.currentTime - pr.latency() + 0.03 - window.__singer.lateMs / 1000);
      let n = null;
      const cut = window.__singer.legato ? 0 : 0.05 * at.pass.k;
      if (at) for (const x of line.notes) if (x.start <= at.sec && at.sec < x.start + x.dur - cut) { n = x; break; }
      if (!n || !window.__singer.on) { g.gain.setTargetAtTime(0, ctx.currentTime, 0.005); return; }
      const m = n.midi + window.__singer.cents / 100 + 12 * window.__singer.octave;
      osc.frequency.setTargetAtTime(440 * Math.pow(2, (m - 69) / 12), ctx.currentTime, 0.004);
      g.gain.setTargetAtTime(window.__singer.gain, ctx.currentTime, 0.005);
    }, 4);
    return dest.stream;
  };
}

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/jsdelivr|googleapis|gstatic/, (r) => r.abort()); // works without the sheet music library too
  await page.addInitScript(fakeSinger);
  await page.goto('file://' + path.join(__dirname, '../docs/practice.html'));

  // 1. Parts from MusicXML
  const lines = async (file) => page.evaluate((x) => Practice.buildLines(Score.parse(x)).map((l) => ({ name: l.name, n: l.notes.length, low: l.low, high: l.high })), fs.readFileSync(fx(file), 'utf8'));
  const bach = await lines('bach-bwv66.6.musicxml');
  check('Bach chorale: soprano, alto, tenor, bass in order', bach.map((l) => l.name).join(',') === 'Soprano,Alto,Tenor,Bass', JSON.stringify(bach));
  const homr = await lines('bach-bwv66.6-homr.musicxml');
  // homr reads this four-staff score into one piano part, with three voices strung together on
  // the top staff (README "Known limits"), so it can only give two lines. They must still open.
  check('photo-read chorale opens as singable lines', homr.length === 2 && homr.every((l) => l.n > 20), JSON.stringify(homr));
  // A hymn-style staff: soprano and alto as two voices on one staff, with lyrics
  const hymn = `<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name>Women</part-name></score-part></part-list>
  <part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
  <note><pitch><step>E</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><lyric><syllabic>begin</syllabic><text>Al</text></lyric></note>
  <note><pitch><step>D</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><lyric><syllabic>end</syllabic><text>le</text></lyric></note>
  <backup><duration>2</duration></backup>
  <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><voice>2</voice></note>
  <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><voice>2</voice></note></measure>
  <measure number="2"><note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice></note><backup><duration>2</duration></backup>
  <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice></note></measure></part></score-partwise>`;
  const h = await page.evaluate((x) => { const s = Score.parse(x); return { lines: Practice.buildLines(s).map((l) => ({ name: l.name, midi: l.notes.map((n) => n.midi), lyric: l.notes.map((n) => n.lyric) })), mb: s.measureBeats, ts: s.timeSig }; }, hymn);
  check('two voices on one staff become two lines', h.lines.length === 2 && h.lines[0].name === 'Women upper' && h.lines[1].name === 'Women lower' && h.lines[0].midi.join() === '76,74,72' && h.lines[1].midi.join() === '72,71,69', JSON.stringify(h.lines));
  check('lyrics are read', h.lines[0].lyric.join('|') === 'Al-|le|', h.lines[0].lyric.join('|'));
  check('bar starts and time signature are read', h.mb.join() === '0,2' && h.ts.beats === 2, JSON.stringify(h));

  // 2. Open the example, pick the tenor, sing along
  await page.click('#exampleBtn');
  await page.waitForSelector('#mix .mix-row');
  const names = await page.$$eval('#mix .mix-row .nm', (els) => els.map((e) => e.textContent));
  check('the page lists the four parts', names.join(',') === 'Soprano,Alto,Tenor,Bass', names.join(','));
  await page.click('#mix .mix-row:nth-child(3) input[type=radio]');
  check('the tenor becomes your part', await page.$eval('#mix .mix-row:nth-child(3)', (e) => e.classList.contains('mine')));
  // Short run: bars 1 to 4, fast
  await page.$eval('#speed', (e) => { e.value = 150; e.dispatchEvent(new Event('input')); });
  await page.check('#loopOn');
  await page.fill('#loopFrom', '1'); await page.fill('#loopTo', '4');
  await page.$eval('#loopTo', (e) => e.dispatchEvent(new Event('change')));
  await page.uncheck('#countIn');

  async function singOnce(singer) {
    await page.evaluate((s) => Object.assign(window.__singer, s), singer);
    await page.click('#singBtn');
    if (singer.shot) { await page.waitForTimeout(3500); await page.locator('#singPanel').screenshot({ path: path.join(__dirname, '..', 'tmp-practice-singing.png') }); }
    await page.waitForFunction(() => { const s = window.__practice.state.session; return s && s.passes.some((p) => p.summary); }, null, { timeout: 30000 });
    await page.click('#stopBtn');
    await page.waitForSelector('#resPanel:not([hidden])');
    return page.evaluate(() => window.__practice.state.summary);
  }
  const good = await singOnce({ cents: 0, lateMs: 0, octave: 0, shot: true });
  check('singing the tenor in tune scores well', good.overall >= 80 && good.inTune >= 85 && good.sung >= 90, JSON.stringify({ o: good.overall, p: good.inTune, t: good.onTime, s: good.sung }));
  check('free plan shows the Pro box, not bar details', await page.$('#resBody .pro-box') != null && await page.$('#resBody .bar-cell') == null);

  const octave = await singOnce({ cents: 0, octave: 1 });
  check('singing the tenor an octave up still counts', octave.inTune >= 85, `${octave.inTune}%`);

  const flat = await singOnce({ cents: -45, octave: 0 });
  check('singing 45 cents flat scores lower and says flat', flat.inTune < good.inTune - 20 && flat.tips.some((t) => t.kind === 'flat'), `${flat.inTune}%, tips: ${flat.tips.map((t) => t.kind)}`);

  const late = await singOnce({ cents: 0, lateMs: 220 });
  check('singing 220 ms late scores lower on time', late.onTime < good.onTime - 30, `${good.onTime}% -> ${late.onTime}%`);

  // A long phrase with no break is heard to its end (a noise floor that crept up into the voice
  // used to cut a held phrase off after about 2 seconds)
  const legato = await singOnce({ cents: 0, lateMs: 0, legato: true });
  check('a phrase sung without a break is heard to its end', legato.sung >= 90 && legato.inTune >= 85, JSON.stringify({ o: legato.overall, p: legato.inTune, s: legato.sung }));
  await page.evaluate(() => { window.__singer.legato = false; });

  // Singing so loud that it clips: the tip shows while you sing
  await page.evaluate(() => Object.assign(window.__singer, { gain: 3 }));
  await page.click('#singBtn');
  await page.waitForFunction(() => document.getElementById('singStatus').classList.contains('warn'), null, { timeout: 8000 }).catch(() => {});
  const loudTip = await page.evaluate(() => ({ text: document.getElementById('singStatus').textContent, warn: document.getElementById('singStatus').classList.contains('warn') }));
  await page.click('#stopBtn');
  await page.evaluate(() => Object.assign(window.__singer, { gain: 0.3 }));
  check('singing so loud that it clips shows a tip while you sing', loudTip.warn && /Too loud/.test(loudTip.text), loudTip.text);

  // 3. Pro preview shows bar by bar details
  await page.evaluate(() => { localStorage.setItem('smm-plan', 'pro'); });
  await page.click('#resBody .pro-box button');
  await page.waitForSelector('#resBody .bar-cell');
  const cells = await page.$$eval('#resBody .bar-cell', (els) => els.map((e) => e.textContent));
  check('Pro shows a mark for bars 1 to 4', cells.join(',') === '1,2,3,4', cells.join(','));
  await page.screenshot({ path: path.join(__dirname, '..', 'tmp-practice-results.png'), fullPage: true });

  // 4. Remembers the score on the next visit
  await page.reload();
  await page.waitForSelector('#mix .mix-row');
  check('the score and your part are remembered', await page.$eval('#mix .mix-row.mine .nm', (e) => e.textContent) === 'Tenor');

  // 5. Music opened in Photo to Sheet Music goes straight to Choir Practice
  await page.goto('file://' + path.join(__dirname, '../docs/photo.html'));
  await page.setInputFiles('#xmlIn', fx('twinkle.mxl'));
  await page.waitForFunction(() => !document.getElementById('musicBody').hidden);
  await Promise.all([page.waitForURL(/practice\.html\?song=/), page.click('#practiceBtn')]);
  await page.waitForSelector('#mix .mix-row');
  check('Photo to Sheet Music hands its music to Choir Practice', /Photo to Sheet Music/.test(await page.textContent('#musicStatus')));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll practice page checks passed');
  process.exit(failed ? 1 : 0);
})();
