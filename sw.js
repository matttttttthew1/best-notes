// sw.js: makes Best Notes open instantly and work offline.
// Bump VERSION whenever any file changes so iPads pick up the update on their next launch.
const VERSION = 'best-notes-v8';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/ui.js', 'js/ink.js', 'js/toolbar.js', 'js/editor.js', 'js/library.js', 'js/fingers.js', 'js/backup.js', 'js/overview.js', 'js/shapes.js', 'js/dots.js', 'js/clipboard.js', 'js/samples.js', 'js/palette.js',
  'js/pdf-export.js', 'js/pdf-import.js', 'js/vendor/pdfjs/pdf.min.js', 'js/vendor/pdfjs/pdf.worker.min.js',
  'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Cached files first. Anything else from this site (fonts and decoders pdf.js asks for) is kept after its first use.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok && new URL(req.url).origin === self.location.origin) {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
    }
    return res;
  })));
});
