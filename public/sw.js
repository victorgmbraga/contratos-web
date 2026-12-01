const BUILD = 'v1';
const ASSETS = [];
const assetsPrefix = new URL('./assets/', self.registration.scope).pathname;
const assets = new Set(ASSETS.map(path => new URL(path, self.registration.scope).pathname));
const releaseKey = new URL('./sw.js', self.registration.scope).href;
const scopePrefix = `contratos-web-scoped-assets-${encodeURIComponent(self.registration.scope)}-`;
const CACHE = scopePrefix + BUILD;
const legacyCache = /^contratos-web-assets-([a-f0-9]{12}|v1)$/;
const ownedCache = key => key.startsWith(scopePrefix) && /^(?:[a-f0-9]{12}|v1)$/.test(key.slice(scopePrefix.length));
const versionedAsset = /^[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const cacheable = response => response?.status === 200 && response.type === 'basic';

function scopedAsset(url) {
  if (url.origin !== self.location.origin || !url.pathname.startsWith(assetsPrefix)) return '';
  const filename = url.pathname.slice(assetsPrefix.length);
  return !filename.includes('/') ? filename : '';
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        const scoped = keys.filter(ownedCache);
        const legacy = await legacyEntries(keys);
        const candidates = [
          ...legacy,
          ...(await Promise.all(
            scoped.map(async name => ({ name, state: await caches.match(releaseKey, { cacheName: name }) }))
          ))
        ];
        let latest,
          latestSequence = 0;
        // A ordem de criação identifica o cache legado e a sequência acompanha ativações após rollback.
        for (const candidate of candidates) {
          const sequence = Number(candidate.state?.headers.get('sequence')) || 0;
          if (sequence < latestSequence) continue;
          latest = candidate;
          latestSequence = sequence;
        }
        let prior = latest?.name;
        if (prior === CACHE) {
          prior = latest.state?.headers.get('previous-cache');
          const legacyVersion = legacyCache.exec(prior || '')?.[1];
          if (legacyVersion) prior = scopePrefix + legacyVersion;
        }
        const previous = prior !== CACHE && candidates.some(entry => entry.name === prior) ? prior : '';
        for (const entry of legacy) if (entry.name === CACHE || entry.name === previous) await migrateAssets(entry);
        const current = await caches.open(CACHE);
        await current.put(
          releaseKey,
          new Response(null, { headers: { sequence: String(latestSequence + 1), 'previous-cache': previous } })
        );
        await Promise.all(scoped.filter(key => key !== CACHE && key !== previous).map(key => caches.delete(key)));
        // Os caches antigos podem conter entradas de várias instalações na mesma origem.
        for (const { cache, requests } of legacy) {
          await cache.delete(releaseKey);
          for (const request of requests) await cache.delete(request);
        }
      } catch {
        /* A ativação continua mesmo sem acesso ao cache. */
      }
      await self.clients.claim();
    })()
  );
});

async function legacyEntries(keys) {
  const entries = [];
  for (const key of keys) {
    const version = legacyCache.exec(key)?.[1];
    if (!version) continue;
    const cache = await caches.open(key);
    const state = await cache.match(releaseKey);
    const requests = (await cache.keys()).filter(request => scopedAsset(new URL(request.url)));
    if (requests.length || state) entries.push({ name: scopePrefix + version, cache, state, requests });
  }
  return entries;
}

async function migrateAssets({ name, cache, requests }) {
  const target = await caches.open(name);
  for (const request of requests) {
    const url = new URL(request.url);
    if (url.search || !versionedAsset.test(scopedAsset(url)) || (await target.match(request))) continue;
    const response = await cache.match(request);
    if (cacheable(response)) await target.put(request, response);
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.search || !versionedAsset.test(scopedAsset(url))) return;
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
        if (previous && previous !== CACHE && ownedCache(previous)) {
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
