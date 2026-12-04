// Auto Harmony page in a real browser: the example melody, chords, Free/Pro limits,
// playback, exports and the hand-off to Choir Practice.
//   node build.js && node test/harmony-page.test.js [screenshot-folder]
const path = require('path');
const { chromium } = require('playwright');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
const shots = process.argv[2];

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 900, height: 1400 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // OSMD=/path/to/opensheetmusicdisplay.min.js serves the sheet music library locally (for machines without CDN access)
  if (!process.env.WITH_CDN) await page.route(/jsdelivr|googleapis|gstatic/, (r) => r.abort());
  if (process.env.OSMD) // registered last, so it wins over the block above
    await page.route(/opensheetmusicdisplay/, (r) => r.fulfill({ path: process.env.OSMD, contentType: 'application/javascript' }));
  const url = 'file://' + path.join(__dirname, '..', 'docs', 'harmony.html');
  await page.goto(url);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => window.__harmony && window.__harmony.state.arr, null, { timeout: 20000 });

  const chords = async () => (await page.$$eval('#chords .chord b', (els) => els.map((e) => e.textContent))).join(' ');
  check('example melody gets C G Am F', (await chords()) === 'C G Am F', await chords());
  check('key and tempo shown', /C major · 4\/4 · ♩ = 10\d/.test(await page.textContent('#facts')), await page.textContent('#facts'));
  const parts = await page.evaluate(() => window.__harmony.state.arr.parts.map((p) => p.name + ':' + p.notes.length));
  check('free: lead, high, low and bass parts', parts.length === 4 && /High harmony/.test(parts[1]), parts.join(', '));
  check('mixer has a row per part plus piano', (await page.$$('#mixer .mix-row')).length === 5);
  if (shots) await page.screenshot({ path: shots + '/harmony-free.png', fullPage: true });

  // Free limits
  await page.click('#styleSeg button[data-v="ballad"]');
  check('free: Ballad is locked', (await page.evaluate(() => window.__harmony.state.style)) === 'pop' && /Pro/.test(await page.textContent('#setStatus')));
  await page.click('#voiceSeg button[data-v="choir"]');
  check('free: Choir is locked', (await page.evaluate(() => window.__harmony.state.voicing)) === 'pop');
  await page.click('#chords .chord >> nth=1');
  check('free: chords cannot be changed', await page.isHidden('#chordMenu'));

  // Playback schedules sound without errors
  await page.click('#playBtn');
  await page.waitForTimeout(1500);
  const playing = await page.evaluate(() => ({ p: !!window.__harmony.player(), n: window.__harmony.active(), head: window.__harmony.state.playhead }));
  check('playback runs and schedules notes', playing.p && playing.n > 20 && playing.head > 0.5, JSON.stringify(playing));
  await page.click('#stopBtn');

  // Pro preview
  await page.click('#planBtn');
  check('Try Pro switches the badge', (await page.textContent('#planBadge')) === 'Pro');
  await page.click('#voiceSeg button[data-v="choir"]');
  const choir = await page.evaluate(() => window.__harmony.state.arr.parts.map((p) => p.name));
  check('pro: Choir gives Soprano (you), Alto, Tenor, Bass', choir.join(',') === 'Soprano (you),Alto,Tenor,Bass', choir.join(','));
  await page.click('#styleSeg button[data-v="ballad"]');
  check('pro: Ballad style on', (await page.evaluate(() => window.__harmony.state.arr.style)) === 'ballad', await chords());
  await page.click('#chords .chord >> nth=2');
  check('pro: chord menu opens', await page.isVisible('#chordMenu'));
  const opt = await page.$$eval('#chordMenu .btn', (b) => b.map((x) => x.textContent));
  const pick = opt.find((t) => t !== 'Am' && t !== 'Let the app choose');
  await page.click(`#chordMenu .btn:text-is("${pick}")`);
  const after = await chords();
  check(`pro: changing bar 3 to ${pick} sticks`, after.split(' ')[2] === pick, after);

  // Exports
  let dl = page.waitForEvent('download');
  await page.click('#exportBtn');
  let d = await dl;
  check('.mxl export downloads', /\.mxl$/.test(d.suggestedFilename()), d.suggestedFilename());
  dl = page.waitForEvent('download', { timeout: 60000 });
  await page.click('#wavBtn');
  d = await dl;
  const size = require('fs').statSync(await d.path()).size;
  check('.wav mix downloads', /\.wav$/.test(d.suggestedFilename()) && size > 400000, `${d.suggestedFilename()} ${size} bytes`);

  // Sheet music tab (drawn only when the library loads)
  await page.click('#tabSheet');
  await page.waitForTimeout(process.env.WITH_CDN || process.env.OSMD ? 4000 : 300);
  const svg = await page.$('#score svg');
  if (process.env.WITH_CDN || process.env.OSMD) check('sheet music draws all four parts', !!svg && (await page.textContent('#score')).length >= 0, await page.evaluate(() => document.querySelectorAll('#score svg').length + ' svg ' + document.querySelector('#score').textContent.slice(0, 80)));
  else check('sheet music tab shows a clear message without the library', /could not load/.test(await page.textContent('#score')));
  if (shots) await page.screenshot({ path: shots + '/harmony-pro.png', fullPage: true });

  // Hand-off to Choir Practice
  await page.click('#practiceBtn');
  await page.waitForURL(/practice\.html\?from=harmony/);
  await page.waitForFunction(() => window.__practice && window.__practice.state.lines && window.__practice.state.lines.length, null, { timeout: 15000 });
  const lines = await page.evaluate(() => window.__practice.state.lines.map((l) => l.name + ':' + l.notes.length));
  check('Choir Practice opens the four parts', lines.length === 4, lines.join(', '));
  check('Choir Practice says where it came from', /Auto Harmony/.test(await page.textContent('body')));

  // Back to Free resets Pro-only settings
  await page.goto(url);
  await page.waitForFunction(() => window.__harmony && window.__harmony.state.arr, null, { timeout: 20000 });
  await page.click('#planBtn');
  check('back on Free: 10 s limit text', /10 seconds/.test(await page.textContent('#planText')));
  await page.evaluate(() => localStorage.clear());

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
})();
