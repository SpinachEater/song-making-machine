// Runs every test and lists which passed. Used by the "Tests" GitHub workflow.
//   node build.js && node test/all.js
// Needs Playwright (with Chromium) for the browser tests and music21 for the .mxl check.
const { spawnSync } = require('child_process');
const path = require('path');
const root = path.join(__dirname, '..');

const suites = [
  ['Pitch finder', 'node', ['test/engine.test.js']],
  ['Realistic singers', 'node', ['test/pitch.test.js']],
  ['Pitch correction and retuning', 'node', ['test/tune.test.js']],
  ['Rhythm, key and bars', 'node', ['test/notation.test.js']],
  ['Messy humming', 'node', ['test/messy.test.js']],
  ['Long songs (Pro)', 'node', ['test/long.test.js']],
  ['.mxl export', 'node', ['test/musicxml.test.js', 'tmp-mxl']],
  ['.mxl export checked with music21', 'python3', ['test/check_mxl.py', 'tmp-mxl']],
  ['Reading MusicXML', 'node', ['test/score.test.js']],
  ['Choir Practice scoring', 'node', ['test/practice.test.js']],
  ['Microphone level tips', 'node', ['test/level.test.js']],
  ['Chords and harmony', 'node', ['test/harmony.test.js', 'tmp-harmony']],
  ['Sheet music reader server', 'python3', ['test/omr_server.test.py']],
  ['Hum to Piano page', 'node', ['test/hum-page.test.js']],
  ['Choir Practice page', 'node', ['test/practice-page.test.js']],
  ['Auto Harmony page', 'node', ['test/harmony-page.test.js']],
  ['One Pro switch', 'node', ['test/plan-page.test.js']],
  ['My songs and hand-offs', 'node', ['test/songs-page.test.js']],
];

const only = process.argv.slice(2).map((s) => s.toLowerCase());
const results = [];
for (const [name, cmd, args] of suites) {
  if (only.length && !only.some((o) => name.toLowerCase().includes(o) || args[0].includes(o))) continue;
  console.log(`\n=== ${name} (${[cmd, ...args].join(' ')})`);
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', timeout: 15 * 60 * 1000 });
  results.push({ name, ok: r.status === 0, sec: ((Date.now() - t0) / 1000).toFixed(1) });
}
console.log('\n=== Summary');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.sec} s)`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} of ${results.length} test groups failed` : `\nAll ${results.length} test groups passed`);
process.exit(failed ? 1 : 0);
