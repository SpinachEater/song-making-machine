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
