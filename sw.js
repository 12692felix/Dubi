// DUBI service worker: lets the app shell open offline. Never touches the API, sockets or media.
const VERSION = 'dubi-shell-v19';
const SHELL = ['./', 'index.html', 'style.css', 'net.js', 'crypto.js', 'media.js', 'panels.js', 'groups.js', 'rgroups.js', 'status.js', 'rstatus.js', 'calls.js', 'rtc.js', 'app.js', 'a11y.js', 'pwa.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(VERSION).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
    e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
    const req = e.request, url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== location.origin) return;                // fonts etc: browser default
    if (url.pathname.startsWith('/call/') || url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname === '/healthz') return;   // private data is never cached
    // network first (so updates arrive immediately), cache as the offline fallback
    e.respondWith(
        fetch(req).then(res => {
            if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
            return res;
        }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())))
    );
});

// Push: a content-free wake-up. Show a generic notice unless the person is already looking at DUBI.
self.addEventListener('push', (e) => {
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
        if (list.some(c => c.visibilityState === 'visible' && c.focused)) return;
        return self.registration.showNotification('DUBI', { body: 'New message', tag: 'dubi-wake', renotify: true, icon: 'icon-192.png', badge: 'icon-192.png' });
    }));
});
self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
        const c = list.find(x => 'focus' in x); return c ? c.focus() : self.clients.openWindow('./');
    }));
});