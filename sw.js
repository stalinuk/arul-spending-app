// Offline support: always try the network first (bypassing the HTTP cache) so updates show up
// straight away, and fall back to the cached copy when offline.
const CACHE = 'arul-spending-v57';
const SHELL = ['./', 'index.html', 'css/styles.css', 'js/app.js', 'js/logic.js', 'js/auth.js', 'js/crypto.js', 'js/merge.js', 'js/sync.js', 'js/xlsx.js', 'js/importer.js', 'js/statement.js', 'js/pdfstatement.js', 'js/pdftext.js', 'js/rules.js', 'js/vault.js', 'manifest.webmanifest', 'icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request, { cache: 'no-cache' });
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch {
      return (await cache.match(e.request)) || (await cache.match('index.html')) || Response.error();
    }
  })());
});
