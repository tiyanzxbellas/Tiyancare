const CACHE_VERSION = 'v6';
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

  // Same-origin artwork only. Third-party images (Photon/NekoPoi/CDN) are left
  // to the browser's HTTP cache: an opaque cross-origin response has status 0,
  // so a 403/429 error would otherwise be cached as if it were a valid image
  // and every poster would stay broken forever.
  if (request.destination === 'image') {
    const sameOrigin = new URL(request.url).origin === self.location.origin;
    if (!sameOrigin) return;

    event.respondWith(
      caches.open(IMAGE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (response && response.ok) {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        } catch (error) {
          return (await cache.match(request)) || Response.error();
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

  // Same-origin static assets: network-first. Serving a cached bundle first
  // kept users on an old build after every deploy ("the fix isn't there yet"),
  // so always try the network and fall back to the cache only when it fails
  // or takes too long.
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
        .catch(() => cached || Response.error());
      if (!cached) return network;
      // Slow connections: don't leave the UI waiting on a stalled request.
      const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), 2500));
      return Promise.race([network, timeout]);
    })
  );
});
