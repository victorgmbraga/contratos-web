const CACHE = 'contratos-web-assets-v1';
const ASSETS = [];
const assetsPrefix = new URL('./assets/', self.registration.scope).pathname;
const assets = new Set(ASSETS.map(path => new URL(path, self.registration.scope).pathname));
const releaseKey = new URL('./sw.js', self.registration.scope).href;
const ownedCache = /^contratos-web-assets-(?:[a-f0-9]{12}|v1)$/;
const versionedAsset = /^[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const cacheable = response => response?.status === 200 && response.type === 'basic';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      try {
        const keys = (await caches.keys()).filter(key => ownedCache.test(key));
        let latest,
          latestState,
          latestSequence = 0;
        // A ordem de criação identifica o cache legado e a sequência acompanha ativações após rollback.
        for (const key of keys) {
          const state = await caches.match(releaseKey, { cacheName: key });
          const sequence = Number(state?.headers.get('sequence')) || 0;
          if (sequence < latestSequence) continue;
          latest = key;
          latestState = state;
          latestSequence = sequence;
        }
        const prior = latest === CACHE ? latestState?.headers.get('previous-cache') : latest;
        const previous = prior !== CACHE && keys.includes(prior) ? prior : '';
        const current = await caches.open(CACHE);
        await current.put(
          releaseKey,
          new Response(null, { headers: { sequence: String(latestSequence + 1), 'previous-cache': previous } })
        );
        await Promise.all(keys.filter(key => key !== CACHE && key !== previous).map(key => caches.delete(key)));
      } catch {
        /* A ativação continua mesmo sem acesso ao cache. */
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || !url.pathname.startsWith(assetsPrefix)) return;
  if (!versionedAsset.test(url.pathname.slice(assetsPrefix.length))) return;
  const isCurrent = assets.has(url.pathname);
  event.respondWith(
    (async () => {
      let response;
      try {
        if (isCurrent) {
          const cached = await caches.match(request, { cacheName: CACHE });
          if (cacheable(cached)) return cached;
        }
        const state = await caches.match(releaseKey, { cacheName: CACHE });
        const previous = state?.headers.get('previous-cache');
        if (previous && previous !== CACHE && ownedCache.test(previous)) {
          const cached = await caches.match(request, { cacheName: previous });
          if (cacheable(cached)) response = cached;
        }
      } catch {
        /* Cache indisponível: segue para a rede. */
      }
      response ??= await fetch(request);
      if (isCurrent && cacheable(response)) {
        try {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
        } catch {
          /* Quota ou cache bloqueado não impedem a resposta. */
        }
      }
      return response;
    })()
  );
});
