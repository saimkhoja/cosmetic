// QS Intelligence service worker: shows "your change is live" notifications, and keeps the app shell so the app
// opens quickly. Questions themselves always need the internet.
const CACHE = 'assist-shell-v3';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/icon.svg', '/manifest.webmanifest'])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && !k.startsWith('assist-speech')).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') {
    // the page: fresh when online, the saved one when not
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); void caches.open(CACHE).then((c) => c.put('/', copy)); return r; })
      .catch(() => caches.match('/')));
  } else if (url.pathname.startsWith('/assets/')) {
    // built files never change under the same name
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => { const copy = r.clone(); void caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })));
  }
});

self.addEventListener('push', (e) => {
  let m = { title: 'QS Intelligence', body: '', tag: 'assist' };
  try { m = { ...m, ...e.data.json() }; } catch { /* a plain message */ }
  e.waitUntil(self.registration.showNotification(m.title, { body: m.body, tag: m.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('/');
  }));
});
