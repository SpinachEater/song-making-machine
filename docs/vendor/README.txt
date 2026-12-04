Libraries the pages use, kept here so the app works without downloading them from a
CDN each time (and offline, and inside a phone app). Unmodified copies from npm.

  opensheetmusicdisplay-2.2.1/   OpenSheetMusicDisplay 2.2.1 (BSD-3-Clause), draws sheet music
  pdfjs-3.11.174/                PDF.js 3.11.174 from pdfjs-dist (Apache-2.0), opens PDFs

To update one, replace its folder with the new version's files and change the version in
LIBS in build.js. The Claude Artifact copies in dist/ load the same versions from jsDelivr.
