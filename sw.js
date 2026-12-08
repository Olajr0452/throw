/* Keeps a copy of the site on the device so it opens like an app, even
   before the network answers. Files themselves never pass through here.
   Bump V with every release, alongside BUILD in app.js. */
const V = 10;
const CACHE = 'throw-' + V;
const SHELL = [
  './',
  'styles.css?v=' + V,
  'app.js?v=' + V,
  'vendor/peerjs.min.js',
  'vendor/qrcode.js',
  'fonts/inter-latin-wght-normal.woff2',
  'icons/icon.svg',
  'icons/icon-192.png',
  'manifest.webmanifest',
];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.endsWith('version.json')) return;

  // The page itself always comes fresh when there is a network, so a new
  // release is picked up straight away; the stored copy is for when there isn't.
  if (req.mode === 'navigate') {
    ev.respondWith(fetch(req).catch(() => caches.match('./', { ignoreSearch: true })));
    return;
  }
  // Everything else is named by version, so a stored copy is always the right one.
  ev.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    })),
  );
});
