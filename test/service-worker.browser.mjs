import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { diagnoseBrowserFailure } from './browser-diagnostics.js';
import { launchTestBrowser } from './browser-launch.js';

const source = await readFile(new URL('../dist-browser/sw.js', import.meta.url), 'utf8');
const buildVersion = source.match(/^const BUILD = '([a-f0-9]{12})';$/m)?.[1];
assert(buildVersion);
const assetsLine = source.match(/^const ASSETS = (\[.*\]);$/m);
assert(assetsLine);
const builtAsset = JSON.parse(assetsLine[1]).find(path => /^assets\/index-.+\.js$/.test(path));
assert(builtAsset);
const builds = [
  { version: '000000000000', asset: '/assets/app-AaAaAaAa.js' },
  { version: buildVersion, asset: '/' + builtAsset },
  { version: '222222222222', asset: '/assets/app-CcCcCcCc.js' },
  { version: '333333333333', asset: '/assets/app-DdDdDdDd.js' }
];
const oldVersion = '111111111111';
const legacyCache = version => 'contratos-web-assets-' + version;
const scopedCache = (version, path = '/') =>
  `contratos-web-scoped-assets-${encodeURIComponent(origin + path)}-${version}`;
const legacy = legacyCache(builds[0].version);
const obsoleteCache = legacyCache(oldVersion);
const otherCaches = ['cache-de-outro-projeto', 'contratos-web-assets-outro-projeto'];
const otherAsset = '/assets/outro-XxXxXxXx.js';
const unhashed = '/assets/sem-hash.js';
const uncached = '/assets/ausente-NnNnNnNn.js';
const lateAsset = '/assets/antigo-LlLlLlLl.js';
const blockedAsset = '/blocked/assets/app-BbBbBbBb.js';
const preScope = '/pre/';
const preAsset = preScope + 'assets/app-FfFfFfFf.js';
const prePrevious = preScope + 'assets/app-PpPpPpPp.js';
const preUpdated = preScope + 'assets/app-UuUuUuUu.js';
const blockedStorage = `const caches = {
  keys: async () => { throw new Error('Armazenamento bloqueado'); },
  match: async () => { throw new Error('Armazenamento bloqueado'); },
  open: async () => { throw new Error('Armazenamento bloqueado'); }
};\n`;
const legacySource = scope => `
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !new URL(request.url).pathname.startsWith('${scope}assets/')) return;
  event.respondWith((async () => {
    const cache = await caches.open('${legacy}');
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.status === 200 && response.type === 'basic') await cache.put(request, response.clone());
    return response;
  })());
});`;
const workerSource = (version, asset) =>
  source
    .replace(`const BUILD = '${buildVersion}';`, `const BUILD = '${version}';`)
    .replace(assetsLine[0], `const ASSETS = ${JSON.stringify([asset])};`);
let version = 0;
let preVersion = 0;
const requests = new Map();
const body = path => 'resposta de rede: ' + path;
const server = http.createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const build = builds[version];
  requests.set(path, (requests.get(path) || 0) + 1);
  response.setHeader('Cache-Control', 'no-store');
  if (path === '/sw.js' || path === '/blocked/sw.js' || path === preScope + 'sw.js') {
    response.setHeader('Content-Type', 'text/javascript');
    if (path.startsWith('/blocked/')) {
      response.end(blockedStorage + workerSource(builds[2].version, blockedAsset.slice('/blocked/'.length)));
    } else if (path.startsWith(preScope)) {
      const build = preVersion === 1 ? builds[0] : builds[1];
      const asset = preVersion === 1 ? preAsset : preUpdated;
      response.end(preVersion ? workerSource(build.version, asset.slice(preScope.length)) : legacySource(preScope));
    } else {
      response.end(
        version === 0 ? legacySource('/') : version === 1 ? source : workerSource(build.version, build.asset.slice(1))
      );
    }
  } else if (path === '/' || path === '/blocked/' || path === preScope) {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><title>Build ${version}</title><body data-asset="${build.asset}">`);
  } else if (
    path === build.asset ||
    path === blockedAsset ||
    path === '/config.json' ||
    (version === 0 && [otherAsset, unhashed].includes(path)) ||
    (version <= 1 && path === lateAsset) ||
    (!preVersion && [preAsset, prePrevious].includes(path)) ||
    (preVersion === 2 && path === preUpdated)
  ) {
    response.setHeader('Content-Type', 'text/plain');
    response.end(body(path));
  } else {
    response.writeHead(404);
    response.end('ausente');
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await launchTestBrowser();
const waitForWorker = page =>
  page.waitForFunction(() => {
    const worker = navigator.serviceWorker.controller;
    return worker && worker !== window.previousWorker && worker.state === 'activated';
  });
async function register(page, path) {
  await page.evaluate(async path => {
    window.previousWorker = navigator.serviceWorker.controller;
    await navigator.serviceWorker.register(path, { updateViaCache: 'none' });
  }, path);
  await waitForWorker(page);
}
async function update(page) {
  await page.evaluate(async () => {
    window.previousWorker = navigator.serviceWorker.controller;
    await (await navigator.serviceWorker.getRegistration()).update();
  });
  await waitForWorker(page);
}
const pathsIn = (page, name) =>
  page.evaluate(
    async name => (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname).sort(),
    name
  );
const load = (page, ...paths) =>
  page.evaluate(
    paths =>
      Promise.all(
        paths.map(async path => {
          const response = await fetch(path || document.body.dataset.asset);
          return [response.status, await response.text()];
        })
      ),
    paths
  );
const ok = path => [200, body(path)];
const missing = [404, 'ausente'];

try {
  const context = await browser.newContext(),
    page = await context.newPage(),
    prePage = await context.newPage(),
    errors = [];
  page.on('pageerror', error => errors.push(error.message));
  prePage.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/');
  await page.evaluate(
    async ([obsolete, foreign, asset, legacy, prePrevious, release]) => {
      const prior = await caches.open(obsolete);
      await prior.addAll([asset, prePrevious]);
      const current = await caches.open(legacy);
      await current.put(release, new Response(null, { headers: { sequence: '5', 'previous-cache': obsolete } }));
      for (const name of foreign) await (await caches.open(name)).add(asset);
    },
    [obsoleteCache, otherCaches, otherAsset, legacy, prePrevious, preScope + 'sw.js']
  );
  await register(page, '/sw.js');
  await prePage.goto(origin + preScope);
  await register(prePage, preScope + 'sw.js');
  assert.deepEqual(await load(prePage, preAsset), [ok(preAsset)]);
  const assertCaches = async (...names) => {
    const expected = [...otherCaches, legacy, obsoleteCache, ...names];
    assert.deepEqual((await page.evaluate(() => caches.keys())).sort(), expected.sort());
  };
  async function deploy(next) {
    version = next;
    await update(page);
  }

  const oldAsset = builds[0].asset;
  assert.deepEqual(await load(page, undefined), [ok(oldAsset)]);
  assert.deepEqual(await load(page, undefined, unhashed), [ok(oldAsset), ok(unhashed)]);
  assert.equal(requests.get(oldAsset), 1);
  await assertCaches();

  await deploy(1);
  const rootPrevious = scopedCache(builds[0].version);
  const rootCurrent = scopedCache(buildVersion);
  await assertCaches(rootPrevious, rootCurrent);
  assert.deepEqual(await pathsIn(page, legacy), [preAsset, preScope + 'sw.js'].sort());
  assert.deepEqual(await pathsIn(page, obsoleteCache), [prePrevious]);
  assert.deepEqual(await load(prePage, preAsset), [ok(preAsset)]);
  assert.equal(requests.get(preAsset), 1);
  assert.equal((await fetch(origin + oldAsset)).status, 404);
  const newPage = await context.newPage();
  newPage.on('pageerror', error => errors.push(error.message));
  await newPage.goto(origin + '/');
  const newAsset = builds[1].asset;
  assert.deepEqual(await Promise.all([load(page, undefined, undefined, newAsset), load(newPage, undefined)]), [
    [ok(oldAsset), ok(oldAsset), ok(newAsset)],
    [ok(newAsset)]
  ]);
  assert.equal(requests.get(oldAsset), 2);
  const newRequests = requests.get(newAsset);
  assert.deepEqual(await load(page, newAsset), [ok(newAsset)]);
  assert.equal(requests.get(newAsset), newRequests);
  assert.deepEqual(await load(page, unhashed, otherAsset, uncached, uncached), [missing, missing, missing, missing]);
  assert.equal(requests.get(uncached), 2);
  assert.deepEqual(await load(page, lateAsset, lateAsset, '/config.json', '/config.json'), [
    ok(lateAsset),
    ok(lateAsset),
    ok('/config.json'),
    ok('/config.json')
  ]);
  assert.equal(requests.get(lateAsset), 2);
  assert.equal(requests.get('/config.json'), 2);
  assert.deepEqual(await pathsIn(page, rootCurrent), [newAsset, '/sw.js'].sort());

  // A atualização apenas do script da instalação em /pre/ mantém seu predecessor legado.
  preVersion = 1;
  await update(prePage);
  const preInitialCache = scopedCache(builds[0].version, preScope);
  const prePreviousCache = scopedCache(oldVersion, preScope);
  await assertCaches(rootPrevious, rootCurrent, preInitialCache, prePreviousCache);
  assert.deepEqual(await load(prePage, preAsset, prePrevious), [ok(preAsset), ok(prePrevious)]);
  assert.deepEqual(await pathsIn(page, legacy), []);
  assert.deepEqual(await pathsIn(page, obsoleteCache), []);
  assert.deepEqual(await load(page, oldAsset), [ok(oldAsset)]);

  preVersion = 2;
  await update(prePage);
  const preCurrentCache = scopedCache(buildVersion, preScope);
  await assertCaches(rootPrevious, rootCurrent, preInitialCache, preCurrentCache);
  assert.deepEqual(await load(prePage, preAsset, prePrevious, preUpdated), [ok(preAsset), missing, ok(preUpdated)]);

  await deploy(2);
  const rootSecond = scopedCache(builds[2].version);
  await assertCaches(rootCurrent, rootSecond, preInitialCache, preCurrentCache);
  assert.deepEqual(await load(page, oldAsset, newAsset, lateAsset), [missing, ok(newAsset), missing]);
  assert.deepEqual(await load(page, builds[2].asset), [ok(builds[2].asset)]);
  assert.deepEqual(await load(prePage, preAsset, preUpdated), [ok(preAsset), ok(preUpdated)]);

  await deploy(1);
  await assertCaches(rootCurrent, rootSecond, preInitialCache, preCurrentCache);
  assert.deepEqual(await load(newPage, undefined, builds[2].asset), [ok(newAsset), ok(builds[2].asset)]);
  await deploy(3);
  await assertCaches(rootCurrent, scopedCache(builds[3].version), preInitialCache, preCurrentCache);
  assert.deepEqual(await load(newPage, undefined, builds[2].asset), [ok(newAsset), missing]);

  const blocked = await browser.newContext(),
    blockedPage = await blocked.newPage();
  blockedPage.on('pageerror', error => errors.push(error.message));
  await blockedPage.goto(origin + '/blocked/');
  await register(blockedPage, '/blocked/sw.js');
  assert.deepEqual(await load(blockedPage, blockedAsset, blockedAsset), [ok(blockedAsset), ok(blockedAsset)]);
  assert.equal(requests.get(blockedAsset), 2);
  assert.deepEqual(errors, []);
  console.log('PASS Service Worker: atualização de abas, isolamento por escopo, rollback e armazenamento bloqueado');
} catch (error) {
  await diagnoseBrowserFailure(error);
  throw error;
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
