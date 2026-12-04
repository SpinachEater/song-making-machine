# Song Making Machine

Make songs with your voice. Four modules so far:

- **Hum to Piano** (`docs/index.html`): hum a tune for up to 10 seconds, see each note you hummed, and hear it played back on piano.
- **Auto Harmony** (`docs/harmony.html`): sing a melody, and the app picks pop chords for it and writes harmony parts around your voice (a high and a low backing vocal plus bass, or a four-part choir arrangement), then plays them with your recording. Change any chord, export all parts as `.mxl`, download the mix as `.wav`, or send the parts to Choir Practice to learn one.
- **Photo to Sheet Music** (`docs/photo.html`): photograph the pages of a score (or open a PDF of it; each PDF page is drawn as an image in the browser with PDF.js and read the same way), see them as sheet music pages, read the notes into MusicXML (export as `.mxl`), and play them back on piano. Playback is a full-version feature; until store purchases exist, a free "preview" switch unlocks it.
- **Choir Practice** (`docs/practice.html`): open a MusicXML or `.mxl` score (or send one from Photo to Sheet Music), pick your part, set how loud each part plays, and sing along. The app plays the choir on piano, shows your pitch live against your part, and scores how in tune and on time you are. Works without the sheet music reader server.

## Try it

Open `docs/index.html` in Chrome, Safari or Firefox (or turn on GitHub Pages for the `docs/` folder to get a link you can open on your phone).

Photo to Sheet Music needs the sheet music reader server running somewhere the page can reach (see below). Opening a MusicXML file works without it.

## The sheet music reader (server)

Reading notes from a photo (optical music recognition) is too heavy for a web page, so `server/omr_server.py` does it. It runs the free [homr](https://github.com/liebharc/homr) reader (AGPL-3.0) as a separate, unmodified program and returns MusicXML. The engine is swappable (`ENGINES` in the server), so a hosted service such as Flat's OMR API can be added later.

```
python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
PATH=.venv/bin:$PATH python3 server/omr_server.py     # http://localhost:8765
```

The first run downloads homr's models. A page takes about 5 to 15 seconds on a laptop CPU. The page looks for the reader at `http://localhost:8765`; change it under "Sheet music reader", or open the page with `?server=https://your-reader.example`. Settings: `OMR_PORT`, `OMR_HOST` (use `0.0.0.0` on a hosted server), `OMR_ALLOWED_ORIGINS` (for example `https://spinacheater.github.io`), `OMR_MAX_PAGES`.

**On a Windows computer.** Put `server/omr_server.py` in the same folder as `server/windows/Start sheet music reader.bat`, then double-click the .bat file. The first run installs homr (about 5 minutes). After that it starts the reader and opens the live Photo to Sheet Music page, which finds the reader at `http://localhost:8765`.

**Hosting.** `server/Dockerfile` packs the reader into a container. On every PR that touches `server/`, the "Sheet music reader" GitHub workflow builds it and checks that it reads `test/fixtures/twinkle-photo.jpg` correctly. Run the workflow by hand from the Actions tab to publish it to a Hugging Face Space. That needs the repository secret `HF_TOKEN` and a Hugging Face PRO plan ($9/month), because Docker Spaces are no longer free. A page read uses about 1.5 GB of memory, so small free hosts (512 MB) are too small.

Known limits of homr: it reads pitch and rhythm on treble and bass clef, not dynamics, articulations or lyrics. Hymn-style choir music (two staves) reads well; open scores with four separate choir staves get paired into two piano-style grand staves, so their timing comes out wrong. Handwritten music is not supported.

## How it works

- `src/engine.js` finds the pitch of your voice every 10 ms (pYIN candidates and a best-path search), from the lowest bass notes (about F#1) up to the whistle notes of the highest voices (G7), and keeps following a rough or creaky voice where a tune sits low. Very high notes (above about 1 kHz) are checked again at twice the sample rate, so they stay exact and do not slip an octave. It then groups those pitches into notes the way vocal editors do: scoops, slides and vibrato stay inside their note, and a singer who is a bit sharp or flat overall, or drifts, still gets the notes they meant. The Clean up strength (off, gentle, natural, tight, hard) sets how readily quick wobbles count as notes of their own. `src/tune.js` then corrects the pitch line and retunes the recording itself.
- `src/notation.js` turns those notes into written music: it estimates the tempo, picks the key signature, rounds each note to a note length (eighth, quarter, dotted quarter, half and so on), fills bars and ties notes across barlines.
- `src/musicxml.js` writes that music as MusicXML and packs it into a compressed `.mxl` file for MuseScore, Finale, Sibelius, Dorico and other notation apps. Very high passages (whistle notes, from around G6 up) go under an 8va line, as engravers write them, instead of climbing seven ledger lines; the notes keep their true pitches, so playback and other apps hear them as sung.
- `app/index.html` is the page: recording, two views (pitch over time, and sheet music drawn with [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org) from the same MusicXML the export writes), and a small piano synthesizer built with the Web Audio API.
- `src/piano.js` is the small piano synthesizer built with the Web Audio API, shared by both modules.
- `src/score.js` reads MusicXML (and compressed `.mxl`) into timed notes for playback, with ties, chords, several voices and staves, pickup bars and tempo marks.
- `app/photo.html` is the Photo to Sheet Music page: camera and photo input, a page view with a cleaner "scan look", the reader call, the score drawn with [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org), `.mxl` export, and playback with a speed control and per-line on/off so a singer can hear just their part.
- `src/songs.js` is My songs: one library of scores and recordings in the browser (IndexedDB), shared by every page. Pages hand music to each other through it (`practice.html?song=3`), so big scores and whole recordings pass along, and Choir Practice lists everything you have sent or opened. Hum to Piano's "Add harmony" sends the recording to Auto Harmony; "Practise it" sends the notes to Choir Practice.
- `src/level.js` is the microphone level meter shared by the pages that listen to you: while you sing it warns, in plain words, when your voice is too quiet, so loud that it distorts, or buried in background noise, and after a recording or an upload it adds the same tip to the result.
- `src/plan.js` is the one Free/Pro switch every page asks (until store purchases exist it is a "Try Pro" preview kept in the browser; purchases will plug in here).
- `src/practice.js` is the Choir Practice logic: it splits a score into singable lines (a staff with two voices, or a voice written as chords, becomes two lines), names them soprano, alto, tenor and bass from the part names or their ranges, finds the pitch of your voice live from the microphone (with the same pitch finder as the other modules, `HumEngine.liveDetector`: pYIN candidates on the latest 50 ms of sound, its own noise floor, and the best path run forwards one step at a time, F#1 to G7 like the others), and scores each note: in tune (full marks within 25 cents, any octave), on time (full marks within 80 ms of the beat), and sung or missed. It sums a run into an overall mark, a mark per bar, the hardest bars and plain-words tips (flat, sharp, sinking over the song, high notes flat, early, late).
- `app/practice.html` is the Choir Practice page: part picker with volume and solo per part, three listening modes (my part loud, blend, others only), speed, repeat a section, count-in and metronome, a timing allowance for Bluetooth headphones, a moving lane of your notes with your voice drawn over it, the sheet music with a cursor, and the results.
- `src/harmony.js` is the Auto Harmony logic: it cuts the song into chord slots (half bars in 4/4 and 6/8), scores each chord of the key by how well your notes fit it, adds how likely each chord step is in pop music (I–V–vi–IV, vi–IV–I–V, ii–V–I…) and picks the best run of chords with the Viterbi method. Then it writes the voices: pop harmonies (a third above and below you, landing on chord notes, plus a bass on the roots) or SATB (your melody as soprano, or tenor for a low voice, with smooth voice leading, root-position bass and no parallel fifths or octaves). `MusicXML.toScoreXML` writes all parts with chord symbols.
- `app/harmony.html` is the Auto Harmony page: recording, chord buttons (tap to change one), a piano roll of all parts, sheet music drawn with OpenSheetMusicDisplay, a mixer, "ooh" choir voices and a piano accompaniment made with the Web Audio API, and the exports.
- `docs/vendor/` holds the two libraries the pages use (OpenSheetMusicDisplay and PDF.js), so the pages need no CDN, work offline once loaded, and can be packed into a phone app. The `dist/` copies (Claude Artifacts, one file each) load the same versions from jsDelivr instead.
- `build.js` puts them together into `docs/index.html`, `docs/photo.html` (standalone) and `dist/` (page bodies).

## Develop

```
node test/all.js             # every test below, with a summary (the "Tests" GitHub workflow runs this on each pull request)
node test/plan-page.test.js  # one Pro switch shared by all pages (needs Playwright, run node build.js first)
node test/songs-page.test.js # My songs and the hand-offs between pages (needs Playwright, run node build.js first)
node test/hum-page.test.js   # Hum to Piano's sheet music, and every page working without a CDN (needs Playwright, run node build.js first)
node test/engine.test.js     # synthetic hum tests
node test/notation.test.js   # rhythm, key and bar tests
node test/messy.test.js      # messy human-like humming at each clean-up level
node test/long.test.js       # 2- and 5-minute songs that drift flat (Pro plan): accuracy and speed
node test/musicxml.test.js tmp-mxl && python3 test/check_mxl.py tmp-mxl   # .mxl export, checked with music21
node test/score.test.js     # MusicXML reading, checked against music21 (needs Playwright)
python3 test/omr_server.test.py   # reader server request checks and page merging
node test/practice.test.js        # live pitch detection and scoring with synthetic singing
node test/level.test.js           # microphone level tips: too quiet, too loud, noisy
node test/harmony.test.js          # chords and harmony voices on known tunes
node test/harmony-page.test.js     # Auto Harmony in a browser (needs Playwright, run node build.js first)
node test/practice-page.test.js   # Choir Practice in a browser with a simulated singer as the microphone (needs Playwright, run node build.js first)
node build.js              # rebuild the pages
```

## Plans

- **Free**: records or uploads up to 10 seconds.
- **Pro**: whole songs up to 5 minutes. Long songs are analysed in the background with a progress bar, the piano roll scrolls, the sheet music follows playback, and tuning follows a singer who drifts flat or sharp over the song.

In Choir Practice, Free covers the whole practice: any part, mix, speed, repeat a section, live feedback and an overall mark (in tune, on time, notes sung). Pro adds the bar-by-bar marks with one-tap repeat of the hard bars, tips, the speed trainer (repeat a section from 70% speed, 5% faster each time round) and a history of your scores per song and part.

For now the page has a "Try Pro" switch for testing. Real purchases will come with the app store version.
