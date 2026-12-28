const CACHE_VERSION = 'bokilla-shell-v11';
const RUNTIME_CACHE = 'bokilla-cdn-v1';

const SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css?v=11',
  './assets/icon.svg',
  './assets/icon-180.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-192.png',
  './assets/icon-maskable-512.png',
  './js/normalize.js?v=11',
  './js/covers.js?v=11',
  './js/sync.js?v=11',
  './js/vibes.js?v=11',
  './js/wheel.js?v=11',
  './js/insights.js?v=11',
  './js/charts.js?v=11',
  './js/lookup.js?v=11',
  './js/app.js?v=11',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_VERSION && k !== RUNTIME_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((resp) => {
      if (resp && (resp.ok || resp.type === 'opaque')) {
        cache.put(request, resp.clone());
      }
      return resp;
    })
    .catch(() => null);
  return cached || (await networkPromise) || Response.error();
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (
    url.hostname.includes('script.google.com') ||
    url.hostname.includes('script.googleusercontent.com') ||
    url.pathname.endsWith('local-preview.json')
  ) {
    return;
  }

  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(staleWhileRevalidate(request, RUNTIME_CACHE));
    return;
  }

  // Same-origin shell: revalidate HTML/manifest past GitHub Pages' 10-min max-age when online
  if (url.origin === self.location.origin) {
    const isNavOrManifest =
      request.mode === 'navigate' ||
      url.pathname.endsWith('.webmanifest') ||
      url.pathname.endsWith('.html');
    const timeoutMs = isNavOrManifest ? 4500 : 2500;

    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_VERSION);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const fetchReq = isNavOrManifest ? new Request(request, { cache: 'no-store' }) : request;
          const resp = await fetch(fetchReq, { signal: ctrl.signal });
          clearTimeout(timer);
          if (resp && resp.ok) {
            cache.put(request, resp.clone());
            return resp;
          }
        } catch {
          clearTimeout(timer);
        }
        return (
          (await cache.match(request)) ||
          (!/\.(?:js|css)$/i.test(url.pathname) ? await cache.match(request, { ignoreSearch: true }) : null) ||
          (request.mode === 'navigate' ? await cache.match('./index.html') : null) ||
          Response.error()
        );
      })()
    );
  }
});
