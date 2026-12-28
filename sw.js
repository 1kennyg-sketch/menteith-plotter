// App files work offline. Map tiles are kept only as you view them (no bulk download).
const APP = 'app-v1', TILES = 'tiles-v1';
const FILES = ['./', 'index.html', 'app.js', 'leaflet.js', 'leaflet.css', 'manifest.webmanifest', 'icon-192.png', 'images/layers.png', 'images/layers-2x.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(APP).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => { if (r.ok) { const k = r.clone(); caches.open(APP).then(c => c.put(e.request, k)); } return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true })));
  } else if (/tile\.openstreetmap|arcgisonline/.test(u.host)) {
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok) { await c.put(e.request, r.clone()); const ks = await c.keys(); if (ks.length > 800) await c.delete(ks[0]); }
      return r;
    }));
  }
});
