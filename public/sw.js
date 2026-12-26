// Offline shell: the app's own files and the lake search index are saved so IceBuddy opens without signal.
// Lake tiles are fetched with range requests and are left to the browser's HTTP cache.
const CACHE = 'icebuddy-v3';
const FILES = /*FILES*/[];   // this build's scripts, styles and fonts, filled in by vite.config.js
const here = p => new URL(p, self.registration.scope).href;
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', 'data/mn/lake_index.json', 'data/mn/borders.json', ...FILES])));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    // Scripts and styles from earlier builds are never asked for again.
    const c = await caches.open(CACHE), keep = new Set(FILES.map(here));
    if (FILES.length) for (const r of await c.keys()) if (r.url.startsWith(here('assets/')) && !keep.has(r.url)) await c.delete(r);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || e.request.headers.has('range') || u.pathname.endsWith('.pmtiles')) return;
  // A file in assets/ never changes under the same name, so a saved copy is always right.
  if (e.request.url.startsWith(here('assets/'))) {
    e.respondWith(caches.match(e.request).then(m => m || fetch(e.request)));
    return;
  }
  // Everything else: network first, falling back to the saved copy when offline. Only a page falls back to the app itself.
  e.respondWith(fetch(e.request).then(r => {
    if (r.status === 200) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request).then(m => m || (e.request.mode === 'navigate' ? caches.match(here('./')) : null) || Response.error())));
});

// "Notify me" alerts arrive as Web Push messages.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'IceBuddy', {
    body: d.body || 'New ice report', tag: d.tag, renotify: !!d.tag,
    icon: new URL('icons/icon-192.png', self.registration.scope).href,
    badge: new URL('icons/icon-192.png', self.registration.scope).href,
    data: { url: d.url || self.registration.scope },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data && e.notification.data.url || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) if ('focus' in c) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
