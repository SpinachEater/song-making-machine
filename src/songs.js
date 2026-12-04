// My songs: one library of songs shared by every page, kept in the browser (IndexedDB).
// Pages hand music to each other through it, so a page can pass along a big score or a
// whole recording, and Choir Practice can list everything you have sent or opened.
//
//   Songs.save({ name, from, xml?, audio?, sr? }) -> id      (the same score saved twice is kept once)
//   Songs.get(id) -> song | null
//   Songs.list() -> [{ id, name, from, created, updated, hasXml, hasAudio, seconds }]  newest first
//   Songs.remove(id)
//   Songs.send(song, page) -> saves it, then opens page?song=id   (throws if it can't be saved)
//   Songs.idFromUrl() -> the ?song= id of this page, or null
//
// `from` says which page made it: 'hum', 'harmony', 'photo', 'file' or 'example'.
// Recordings are big, so only the latest 5 are kept.
// If the browser won't keep data (some private windows), one score at a time is passed
// through localStorage instead, as the pages did before.
(function (root) {
  'use strict';
  const DB = 'song-making-machine', STORE = 'songs', FALLBACK = 'smm-song-fallback';
  const KEEP_RECORDINGS = 5;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      let req;
      try { req = root.indexedDB.open(DB, 1); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        s.createIndex('key', 'key', { unique: false });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
    dbp.catch(() => { dbp = null; });
    return dbp;
  }
  function tx(mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const s = t.objectStore(STORE);
      let out;
      Promise.resolve(fn(s, (v) => { out = v; })).catch(reject);
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('aborted'));
    }));
  }
  const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

  // A short fingerprint of a score, so saving the same music again doesn't add a copy
  function keyOf(song) {
    if (!song.xml) return null;
    const s = song.xml;
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + '.' + s.length.toString(36);
  }

  const lsGet = () => { try { return JSON.parse(root.localStorage.getItem(FALLBACK) || 'null'); } catch (e) { return null; } };

  async function save(song) {
    const now = Date.now();
    const rec = { name: song.name || 'Untitled', from: song.from || 'file', xml: song.xml || null, audio: song.audio || null, sr: song.sr || null, key: keyOf(song), created: now, updated: now };
    try {
      return await tx('readwrite', async (s, done) => {
        if (rec.key) {
          const same = await req(s.index('key').getAll(rec.key));
          const hit = same.find((x) => x.xml === rec.xml);
          if (hit) { hit.updated = now; if (song.name) hit.name = song.name; hit.from = rec.from; s.put(hit); done(hit.id); return; }
        }
        done(await req(s.add(rec)));
        // Recordings are big: keep only the latest few
        if (rec.audio) {
          const all = (await req(s.getAll())).filter((x) => x.audio).sort((a, b) => b.updated - a.updated);
          all.slice(KEEP_RECORDINGS).forEach((x) => s.delete(x.id));
        }
      });
    } catch (e) {
      // No IndexedDB here: pass one score along through localStorage
      if (rec.audio) throw new Error('This browser won’t keep recordings between pages.');
      try { root.localStorage.setItem(FALLBACK, JSON.stringify(Object.assign(rec, { id: 'local' }))); } catch (e2) { throw new Error('This song is too big to pass along in this browser. Export it as .mxl and open the file instead.'); }
      return 'local';
    }
  }

  async function get(id) {
    if (id == null) return null;
    if (id === 'local') return lsGet();
    const n = Number(id);
    if (!Number.isFinite(n)) return null;
    try { return (await tx('readonly', async (s, done) => done(await req(s.get(n))))) || null; } catch (e) { return null; }
  }

  async function list() {
    let all = [];
    try { all = await tx('readonly', async (s, done) => done(await req(s.getAll()))); } catch (e) { const l = lsGet(); all = l ? [l] : []; }
    return all
      .map((x) => ({ id: x.id, name: x.name, from: x.from, created: x.created, updated: x.updated, hasXml: !!x.xml, hasAudio: !!x.audio, seconds: x.audio && x.sr ? x.audio.length / x.sr : 0 }))
      .sort((a, b) => b.updated - a.updated);
  }

  async function remove(id) {
    if (id === 'local') { try { root.localStorage.removeItem(FALLBACK); } catch (e) {} return; }
    try { await tx('readwrite', (s) => { s.delete(Number(id)); }); } catch (e) {}
  }

  async function send(song, page) {
    const id = await save(song);
    root.location.href = page + (page.includes('?') ? '&' : '?') + 'song=' + encodeURIComponent(id);
    return id;
  }

  function idFromUrl() {
    try { return new URLSearchParams(root.location.search).get('song'); } catch (e) { return null; }
  }

  const api = { save, get, list, remove, send, idFromUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Songs = api;
})(typeof window !== 'undefined' ? window : globalThis);
