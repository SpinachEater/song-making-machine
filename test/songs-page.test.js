// My songs: pages hand music to each other through one shared library (src/songs.js).
//   node build.js && node test/songs-page.test.js
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
const url = (f) => 'file://' + path.join(__dirname, '..', 'docs', f);
const fx = (f) => path.join(__dirname, 'fixtures', f);

(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/jsdelivr|googleapis|gstatic/, (r) => r.abort());
  const songs = () => page.evaluate(() => window.Songs.list());

  await page.goto(url('index.html'));
  await page.evaluate(() => { localStorage.clear(); return new Promise((r) => { const q = indexedDB.deleteDatabase('song-making-machine'); q.onsuccess = q.onerror = q.onblocked = () => r(); }); });
  await page.reload();

  // 1. Hum to Piano -> Choir Practice
  await page.click('#sampleBtn');
  await page.waitForFunction(() => document.querySelectorAll('#notes li').length > 3, null, { timeout: 20000 });
  await Promise.all([page.waitForURL(/practice\.html\?song=\d+/), page.click('#practiseBtn')]);
  await page.waitForFunction(() => window.__practice && window.__practice.state.lines.length, null, { timeout: 15000 });
  const tune = await page.evaluate(() => ({ lines: window.__practice.state.lines.map((l) => l.notes.length), status: document.getElementById('musicStatus').textContent }));
  check('Hum to Piano: "Practise it" opens the tune in Choir Practice', tune.lines.length === 1 && tune.lines[0] >= 10 && /Hum to Piano/.test(tune.status), JSON.stringify(tune));
  check('the tune is listed in My songs', (await page.$$eval('#songs li', (els) => els.map((e) => e.textContent))).some((t) => /Twinkle/.test(t) && /Hum to Piano/.test(t)));

  // 2. Hum to Piano -> Auto Harmony, with the recording itself
  await page.goto(url('index.html'));
  await page.click('#sampleBtn');
  await page.waitForFunction(() => document.querySelectorAll('#notes li').length > 3, null, { timeout: 20000 });
  await Promise.all([page.waitForURL(/harmony\.html\?song=\d+/), page.click('#harmonyBtn')]);
  await page.waitForFunction(() => window.__harmony && window.__harmony.state.arr && /Hum to Piano/.test(document.getElementById('status').textContent), null, { timeout: 20000 });
  const h = await page.evaluate(() => ({ chords: window.__harmony.state.arr.parts.length, src: window.__harmony.state.source, secs: window.__harmony.state.samples.length / 16000 }));
  check('Hum to Piano: "Add harmony" harmonizes your own recording', h.chords >= 3 && /Twinkle/.test(h.src) && h.secs > 3, JSON.stringify(h));

  // 3. Opening a file in Choir Practice adds it once, and it can be removed
  await page.goto(url('practice.html'));
  const before = (await songs()).length;
  for (let i = 0; i < 2; i++) {
    await page.setInputFiles('#fileIn', fx('twinkle.mxl'));
    await page.waitForFunction(() => /Opened twinkle/.test(document.getElementById('musicStatus').textContent));
  }
  check('opening the same file twice keeps one copy', (await songs()).length === before + 1, `${before} -> ${(await songs()).length}`);
  await page.reload();
  await page.waitForSelector('#mix .mix-row');
  check('Choir Practice reopens the last song', /from last time/.test(await page.textContent('#musicStatus')));
  const n = (await songs()).length;
  await page.click('#songs li:last-child button:has-text("Remove")');
  await page.waitForFunction((n) => document.querySelectorAll('#songs li').length === n - 1, n);
  check('Remove takes a song out of My songs', (await songs()).length === n - 1);

  // 4. Big scores, which the old hand-off couldn't pass along (browser memory holds about 5 MB)
  const big = await page.evaluate(async () => {
    const xml = '<score-partwise>' + 'x'.repeat(12 * 1024 * 1024) + '</score-partwise>';
    const id = await window.Songs.save({ name: 'Big', xml, from: 'photo' });
    const back = await window.Songs.get(id);
    await window.Songs.remove(id);
    return back && back.xml.length === xml.length;
  });
  check('a 12 MB score is kept whole', big);

  // 4b. Only the latest 5 recordings are kept
  const recs = await page.evaluate(async () => {
    for (let i = 0; i < 7; i++) await window.Songs.save({ name: 'Take ' + i, audio: new Float32Array(16000), sr: 16000, from: 'hum' });
    return (await window.Songs.list()).filter((s) => s.hasAudio).map((s) => s.name);
  });
  check('only the latest 5 recordings are kept', recs.length === 5 && recs[0] === 'Take 6', recs.join(', '));

  // 5. A score saved by the older version moves into My songs
  await page.evaluate((x) => { localStorage.removeItem('smm-practice-last'); localStorage.setItem('smm-practice-score', JSON.stringify({ xml: x, name: 'Old chorale' })); }, fs.readFileSync(fx('bach-bwv66.6.musicxml'), 'utf8'));
  await page.reload();
  await page.waitForSelector('#mix .mix-row');
  const moved = await page.evaluate(async () => ({ left: localStorage.getItem('smm-practice-score'), names: (await window.Songs.list()).map((s) => s.name) }));
  check('an older saved score opens and moves into My songs', moved.left === null && moved.names.length >= 2, JSON.stringify(moved));

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nAll My songs checks passed');
  process.exit(failed ? 1 : 0);
})();
