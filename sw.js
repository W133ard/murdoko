// Keeps Murdoko working offline. Tries the network first, so new uploads show up straight away.
// Change the number with each release.
const PREFIX = 'murdoko-app-', CACHE = PREFIX + 'v10';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'scan.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

const KNOWN = new Set(FILES.map(f => new URL(f, self.registration.scope).href));
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Only this app's old copies: other sites on the same github.io address share this storage.
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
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
