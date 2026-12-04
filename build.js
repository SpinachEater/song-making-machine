// Builds single-file pages from the app/ templates with the src/ modules inlined.
//   docs/index.html  + dist/hum-to-piano.html            Hum to Piano
//   docs/harmony.html + dist/auto-harmony.html           Auto Harmony
//   docs/photo.html  + dist/photo-to-sheet-music.html    Photo to Sheet Music
//   docs/practice.html + dist/choir-practice.html        Choir Practice
// docs/ pages are full standalone pages (open in any browser, or host on GitHub Pages);
// dist/ pages are the page body only (for publishing as a Claude Artifact).
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const inline = {
  '/*ENGINE*/': () => read('src/engine.js'),
  '/*TUNE*/': () => read('src/tune.js'),
  '/*NOTATION*/': () => read('src/notation.js'),
  '/*MUSICXML*/': () => read('src/musicxml.js'),
  '/*PIANO*/': () => read('src/piano.js'),
  '/*SCORE*/': () => read('src/score.js'),
  '/*PRACTICE*/': () => read('src/practice.js'),
  '/*HARMONY*/': () => read('src/harmony.js'),
  '/*PLAN*/': () => read('src/plan.js'),
  '/*SONGS*/': () => read('src/songs.js'),
  '/*LEVEL*/': () => read('src/level.js'),
  '/*MIDI*/': () => read('src/midi.js'),
  '/*EXAMPLE_SCORE*/': () => JSON.stringify(read('test/fixtures/bach-bwv66.6.musicxml')),
  '/*EXAMPLE_PHOTO*/': () => 'data:image/jpeg;base64,' + fs.readFileSync(path.join(__dirname, 'app/assets/example-photo.jpg')).toString('base64'),
};
// Libraries: the docs/ pages load the copies in docs/vendor/ (works offline and in a phone
// app); the dist/ pages (Claude Artifacts, a single file each) load the same versions from jsDelivr.
const LIBS = {
  '/*LIB:OSMD*/': { docs: 'vendor/opensheetmusicdisplay-2.2.1/opensheetmusicdisplay.min.js', dist: 'https://cdn.jsdelivr.net/npm/opensheetmusicdisplay@2.2.1/build/opensheetmusicdisplay.min.js' },
  '/*LIB:PDFJS*/': { docs: 'vendor/pdfjs-3.11.174/', dist: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/' },
};
const libs = (body, target) => Object.entries(LIBS).reduce((b, [marker, url]) => b.split(marker).join(url[target]), body);
const pages = [
  { src: 'app/index.html', docs: 'docs/index.html', dist: 'dist/hum-to-piano.html' },
  { src: 'app/harmony.html', docs: 'docs/harmony.html', dist: 'dist/auto-harmony.html' },
  { src: 'app/photo.html', docs: 'docs/photo.html', dist: 'dist/photo-to-sheet-music.html' },
  { src: 'app/practice.html', docs: 'docs/practice.html', dist: 'dist/choir-practice.html' },
];
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.mkdirSync(path.join(__dirname, 'docs'), { recursive: true });
for (const p of pages) {
  let body = read(p.src);
  for (const [marker, get] of Object.entries(inline)) if (body.includes(marker)) { const v = get(); body = body.replace(marker, () => v); }
  fs.writeFileSync(path.join(__dirname, p.dist), libs(body, 'dist'));
  body = libs(body, 'docs');
  fs.writeFileSync(path.join(__dirname, p.docs), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
</head>
<body>
${body}
</body>
</html>
`);
  console.log(`Built ${p.docs} and ${p.dist}`);
}
