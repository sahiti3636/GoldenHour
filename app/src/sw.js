// GoldenHour's service worker: the installed app opens with no signal, and picks up new versions by
// itself when there is one. build.mjs copies this file to dist/sw.js and fills in BUILD.
//
// Only this site's own files are kept. Sign-in, shared plans, sun checks and address search go
// straight to AWS every time and are never answered from a saved copy.
const BUILD = '__BUILD__';
const CACHE = 'goldenhour-' + BUILD;
const CORE = ['./', './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png'];
/** On a weak signal, the saved page is shown after this long while the new one still loads in the background. */
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(CORE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  // Older versions' saved copies are removed; this version takes over open pages at once.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('goldenhour-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Saves a good response for next time. */
function keep(key, response) {
  if (response.ok && response.type === 'basic') {
    const copy = response.clone();
    caches.open(CACHE).then((cache) => cache.put(key, copy));
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate' && !url.pathname.endsWith('GoldenHour-Walk.html')) {
    // The app's page: the newest from the server when there is a signal (checked, never stale), the
    // saved copy when there is none, or when the signal is too weak to load it in time. An invite link
    // (?join=…) opens the same page.
    const fresh = fetch(request, { cache: 'no-cache' }).then((response) => keep('./', response));
    event.respondWith(
      caches.match('./').then((saved) => {
        if (!saved) return fresh;
        const slow = new Promise((resolve) => setTimeout(() => resolve(saved), PATIENCE_MS));
        return Promise.race([fresh.catch(() => saved), slow]);
      }),
    );
    event.waitUntil(fresh.catch(() => {}));
    return;
  }

  // Everything else of this site's own (icons, the manifest, the immersive walk once opened): the saved
  // copy first, then the network, saved for next time.
  event.respondWith(caches.match(request).then((saved) => saved || fetch(request).then((response) => keep(request, response))));
});
