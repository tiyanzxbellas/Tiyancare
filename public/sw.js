const CACHE_VERSION = 'v3';
const CORE_CACHE = `nekostream-core-${CACHE_VERSION}`;
const IMAGE_CACHE = `nekostream-images-${CACHE_VERSION}`;
const CORE_ASSETS = ['/', '/index.html', '/icon.svg', '/manifest.json'];

// Install Event
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CORE_CACHE)
      .then((cache) => Promise.allSettled(CORE_ASSETS.map((asset) => cache.add(asset))))
      .then(() => self.skipWaiting())
  );
});

// Activate Event
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames.map((cache) => {
            if (cache !== CORE_CACHE && cache !== IMAGE_CACHE) {
              return caches.delete(cache);
            }
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

// Fetch Event
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request.url.startsWith('http')) return;
  if (request.method !== 'GET') return;

  // API calls stay network-only (with an offline cache fallback).
  if (
    request.url.includes('/api-proxy') ||
    request.url.includes('name-neko-api.vercel.app') ||
    request.url.includes('/api/')
  ) {
    event.respondWith(fetch(request).catch(() => caches.match(request)));
    return;
  }

  // Artwork / thumbnails: cache-first, so repeat visits paint instantly.
  if (request.destination === 'image') {
    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && (response.ok || response.type === 'opaque')) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (error) {
          const fallback = await cache.match(request);
          return fallback || Response.error();
        }
      })
    );
    return;
  }

  // Pages: network-first so deployments are picked up immediately.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CORE_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || (await caches.match('/index.html')))
    );
    return;
  }

  // Same-origin static assets: stale-while-revalidate (hashed Vite bundles).
  event.respondWith(
    caches.open(CORE_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
