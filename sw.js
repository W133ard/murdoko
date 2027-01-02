// Keeps Murdoko working offline. Tries the network first, so new uploads show up straight away.
// Change the number with each release.
const PREFIX = 'murdoko-app-', CACHE = PREFIX + 'v13';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'scan.js', 'clues.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
// The text reader for clue pages is up to 7 MB, so it is only fetched when somebody first reads a clue page, then kept for
// offline use and through later releases. Raise this number only when one of these files changes.
const READER = PREFIX + 'reader-1', BIG = ['tesseract-lib.js', 'tesseract-core.wasm', 'reader-english.txt'];

const full = f => new URL(f, self.registration.scope).href, LARGE = new Set(BIG.map(full));
const KNOWN = new Set(FILES.map(full));
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Only this app's old copies: other sites on the same github.io address share this storage.
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE && k !== READER).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method === 'GET' && LARGE.has(e.request.url)) return e.respondWith((async () => {
    const cache = await caches.open(READER), had = await cache.match(e.request.url); if (had) return had;
    const r = await fetch(e.request); if (r.ok) await cache.put(e.request.url, r.clone()); return r;
  })());
  if (e.request.method !== 'GET' || !KNOWN.has(e.request.url.split(/[?#]/)[0])) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (r.ok) await cache.put(e.request.url.split(/[?#]/)[0], r.clone());
      return r;
    } catch (err) {
      return (await cache.match(e.request, { ignoreSearch: true })) || Response.error();
    }
  })());
});
