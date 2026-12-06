/* GlobalRadio service worker
 * All paths are relative so the app also works from a GitHub Pages subpath
 * such as https://<user>.github.io/GlobalRadio/
 */
const CACHE = 'aihua-radio-shell-v31';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './stations.js',
  './vendor/hls.min.js',
  './vendor/dash.all.min.js',
  './playlists.json',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/feedback-qr.jpg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Live radio metadata must stay fresh: never cache API responses or audio.
  if (!sameOrigin) return;

  // The APK and its landing page must be served byte-for-byte from the network.
  // Otherwise an offline fallback could hand the browser index.html as an .apk.
  if (url.pathname.endsWith('.apk') || url.pathname.endsWith('/download.html')) return;

  // Audio is streamed with Range requests; caching partial responses breaks
  // playback and bloats the shell cache, so let the browser handle it alone.
  if (url.pathname.indexOf('/audio/') >= 0) return;

  // Navigations (including ?tab= shortcuts) always go to the network first.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(function () { return caches.match('./index.html'); }));
    return;
  }

  // App shell: cache first, fall back to network, keep cache warm.
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) {
        fetch(req).then((res) => {
          if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        }).catch(() => {});
        return cached;
      }
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
