// One Pro switch for the whole app: turning Pro on or off in any page reaches every page.
//   node build.js && node test/plan-page.test.js
const path = require('path');
const { chromium } = require('playwright');

let failed = 0;
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failed++;
}
const url = (f) => 'file://' + path.join(__dirname, '..', 'docs', f);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(); // pages in one browser profile share its memory
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/jsdelivr|googleapis|gstatic/, (r) => r.abort());
  const open = async (f) => { await page.goto(url(f)); await page.waitForLoadState('load'); };
  const pro = () => page.evaluate(() => window.ProPlan.isPro());

  await open('index.html');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  check('starts on Free', (await page.textContent('#planBadge')) === 'Free');

  // On in Hum to Piano -> on everywhere
  await page.click('#planBtn');
  check('Hum to Piano: Try Pro turns Pro on', (await page.textContent('#planBadge')) === 'Pro' && await pro());
  await open('photo.html');
  check('Photo to Sheet Music: playback unlocked', !(await page.$eval('#playPanel', (e) => e.classList.contains('locked'))));
  await open('harmony.html');
  check('Auto Harmony: shows Pro', (await page.textContent('#planBadge')) === 'Pro');
  await open('practice.html');
  check('Choir Practice: Pro tools unlocked', !(await page.$eval('#app', (e) => e.classList.contains('locked'))));

  // Off in Photo to Sheet Music -> off everywhere
  await open('photo.html');
  await page.evaluate(() => document.getElementById('fullOffBtn').click());
  check('Photo to Sheet Music: switching off locks playback', await page.$eval('#playPanel', (e) => e.classList.contains('locked')));
  await open('index.html');
  check('Hum to Piano: back on Free', (await page.textContent('#planBadge')) === 'Free' && !(await pro()));
  await open('harmony.html');
  check('Auto Harmony: back on Free', (await page.textContent('#planBadge')) === 'Free');

  // Switches saved by the older pages still count, and are moved to the shared one
  for (const [k, v] of [['plan', 'pro'], ['smm-full-preview', '1']]) {
    await page.evaluate(([k, v]) => { localStorage.clear(); localStorage.setItem(k, v); }, [k, v]);
    await open('index.html');
    const left = await page.evaluate(() => [localStorage.getItem('plan'), localStorage.getItem('smm-full-preview'), localStorage.getItem('smm-plan')]);
    check(`older switch "${k}" still means Pro`, (await page.textContent('#planBadge')) === 'Pro' && left.join() === ',,pro', left.join());
  }

  // A change in another tab reaches an open page
  const other = await ctx.newPage();
  await other.route(/jsdelivr|googleapis|gstatic/, (r) => r.abort());
  await other.goto(url('harmony.html'));
  await page.goto(url('index.html'));
  await other.click('#planBtn'); // Pro -> Free in the other tab
  await page.waitForFunction(() => document.getElementById('planBadge').textContent === 'Free', null, { timeout: 3000 }).catch(() => {});
  check('a change in another tab shows up at once', (await page.textContent('#planBadge')) === 'Free');

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} failed` : '\nAll plan checks passed');
  process.exit(failed ? 1 : 0);
})();
