import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import {
  createFilterOptionsCache,
  FILTER_OPTIONS_TTL,
  FILTER_OPTIONS_PREFIX
} from '../src/browser/filter-options-cache.js';
import { schema } from '../src/schema.js';
import { config, memoryStorage } from './helpers.js';

const catalog = schema(config());
function fixture({ storage = memoryStorage(), now = () => 1000, handler, definition = catalog } = {}) {
  const calls = [];
  const service = {
    async call(method, payload, options) {
      calls.push(payload);
      assert.equal(method, 'domains');
      if (handler) return handler(payload, options);
      const caps = definition.capabilities.filter(
        cap =>
          cap.domain &&
          cap.documents.includes(payload.type) &&
          !cap.reserved &&
          (payload.field ? cap.name === payload.field : cap.domain_source === 'search')
      );
      return {
        filters: Object.fromEntries(
          caps.map(cap => [cap.domain, [{ id: '0001', label: `${payload.type}: ${cap.name}`, active: false }]])
        ),
        warnings: [],
        partial_domains: ['orgaos'],
        raw: { secret: 'not stored' }
      };
    }
  };
  const cache = createFilterOptionsCache(service, definition, { getStorage: () => storage, now });
  return { cache, calls, storage };
}

test('OPTIONS-01: pré-carrega os três tipos, quatro catálogos e referência sem clonar as opções', async t => {
  const clone = t.mock.method(globalThis, 'structuredClone');
  const f = fixture(),
    results = await f.cache.preload();
  assert.deepEqual(
    results,
    Array.from({ length: 8 }, () => ({ status: 'fulfilled', value: undefined }))
  );
  assert.equal(clone.mock.callCount(), 0);
  assert.equal(f.calls.length, 8);
  assert.deepEqual(
    f.calls.filter(call => call.field === null).map(call => call.type),
    ['edital', 'ata', 'contrato']
  );
  for (const field of [
    'paises_fornecedor',
    'portes_fornecedor',
    'naturezas_juridicas',
    'situacoes_resultado',
    'reservas_remanescentes'
  ])
    assert.equal(f.calls.filter(call => call.field === field).length, 1);
  await f.cache.preload();
  for (const cap of catalog.capabilities.filter(cap => cap.domain && !cap.reserved))
    for (const type of ['edital', 'ata', 'contrato'].filter(type => cap.documents.includes(type)))
      await f.cache.get({ type, field: cap.name });
  assert.equal(f.calls.length, 8);
  assert.equal(f.storage.data.size, 8);
  for (const value of f.storage.data.values()) {
    const entry = JSON.parse(value);
    assert.equal(entry.expires_at - entry.fetched_at, FILTER_OPTIONS_TTL);
    assert(!Object.hasOwn(entry.value, 'raw'));
    assert(!value.includes('not stored'));
  }
});

test('OPTIONS-02: reutiliza localStorage após reabrir e expira exatamente em quatro horas, sem renovar leituras', async () => {
  const storage = memoryStorage();
  let time = 1000;
  const first = fixture({ storage, now: () => time });
  await first.cache.preload();
  const before = [...storage.data.values()];
  time += FILTER_OPTIONS_TTL - 1;
  const restored = fixture({ storage, now: () => time });
  await restored.cache.preload();
  assert.equal(restored.calls.length, 0);
  assert.deepEqual([...storage.data.values()], before);
  time++;
  await restored.cache.get({ type: 'edital', field: 'ufs' });
  assert.equal(restored.calls.length, 1);
  const expired = fixture({ storage, now: () => time });
  await expired.cache.preload();
  assert.equal(expired.calls.length, 7);
});

test('OPTIONS-03: a memória também expira e uma falha de atualização não reusa listas vencidas', async () => {
  let time = 1000,
    failed = false;
  const f = fixture({
    now: () => time,
    handler: () => {
      if (failed) throw new Error('PNCP indisponível');
      return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
    }
  });
  await f.cache.get({ type: 'edital' });
  time += FILTER_OPTIONS_TTL;
  failed = true;
  await assert.rejects(f.cache.get({ type: 'edital' }), /PNCP indisponível/);
  assert.equal(f.storage.data.size, 0);
  failed = false;
  await f.cache.get({ type: 'edital' });
  assert.equal(f.calls.length, 3);
});

test('OPTIONS-04: entradas corrompidas, futuras ou de outra versão são descartadas sem limpar dados alheios', async () => {
  const storage = memoryStorage(),
    valid = fixture({ storage });
  await valid.cache.get({ type: 'edital' });
  const [key, text] = [...storage.data.entries()][0],
    entry = JSON.parse(text);
  storage.setItem('user-preference', 'preservar');
  for (const bad of [
    'invalid',
    JSON.stringify({ ...entry, version: 2 }),
    JSON.stringify({ ...entry, fetched_at: -1, expires_at: FILTER_OPTIONS_TTL - 1 }),
    JSON.stringify({ ...entry, fetched_at: 2000, expires_at: 2000 + FILTER_OPTIONS_TTL }),
    JSON.stringify({ ...entry, expires_at: entry.expires_at + 1 }),
    JSON.stringify({ ...entry, value: { filters: { ufs: [{ id: 1, label: 'Inválido' }] } } })
  ]) {
    storage.setItem(key, bad);
    const f = fixture({ storage });
    await f.cache.get({ type: 'edital' });
    assert.equal(f.calls.length, 1);
    assert.equal(storage.getItem('user-preference'), 'preservar');
  }
  assert(key.startsWith(FILTER_OPTIONS_PREFIX));
});

test('OPTIONS-05: armazenamento bloqueado ou sem quota mantém cache em memória e filtros funcionais', async () => {
  for (const getStorage of [
    () => {
      throw new Error('SecurityError');
    },
    () => ({
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      }
    }),
    () => ({
      getItem: () => null,
      setItem() {
        throw new Error('QuotaExceededError');
      }
    })
  ]) {
    let calls = 0;
    const cache = createFilterOptionsCache(
      {
        call: async () => {
          calls++;
          return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
        }
      },
      catalog,
      { getStorage }
    );
    assert.equal((await cache.get({ type: 'edital' })).filters.ufs[0].id, 'SP');
    await cache.get({ type: 'edital' });
    assert.equal(calls, 1);
  }
});

test('OPTIONS-06: leitores compartilham a chamada, cancelamento não interrompe pré-carga e valores são isolados', async () => {
  let resolve, signal;
  const f = fixture({
      handler: (_payload, options) => {
        signal = options.signal;
        return new Promise(done => {
          resolve = done;
        });
      }
    }),
    cancel = new AbortController();
  const cancelled = f.cache.get({ type: 'edital', field: 'ufs' }, { signal: cancel.signal }),
    other = f.cache.get({ type: 'edital', field: 'anos' });
  await tick();
  assert.equal(f.calls.length, 1);
  cancel.abort();
  await assert.rejects(cancelled, e => e.name === 'AbortError');
  assert.equal(signal.aborted, false);
  resolve({ filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } });
  const result = await other;
  result.filters.ufs[0].label = 'Modificado';
  assert.equal((await f.cache.get({ type: 'edital' })).filters.ufs[0].label, 'São Paulo');
  assert.equal(f.calls.length, 1);
});

test('Pedidos de domínios fechados recuperam opções ausentes da consulta compartilhada', async () => {
  const list = key => ({ filters: { [key]: [{ id: '1', label: key }] } });
  const pending = Promise.withResolvers();
  const f = fixture({ handler: ({ field }) => (field ? list(field) : pending.promise) });
  const base = f.cache.get({ type: 'edital' });
  await tick();
  const modalities = { type: 'edital', field: 'modalidades' };
  const options = { priority: 'foreground' };
  const first = f.cache.get(modalities, options),
    second = f.cache.get(modalities, options),
    otherField = f.cache.get({ type: 'edital', field: 'situacoes' }, options);
  await tick();
  assert.equal(f.calls.length, 1);
  pending.resolve(list('ufs'));
  assert.deepEqual((await base).filters, list('ufs').filters);
  assert.deepEqual((await first).filters, list('modalidades').filters);
  assert.deepEqual((await second).filters, list('modalidades').filters);
  assert.deepEqual((await otherField).filters, list('situacoes').filters);
  assert.deepEqual(
    f.calls.map(({ field }) => field),
    [null, 'modalidades', 'situacoes']
  );
});

test('Pedidos cancelados ou já específicos não renovam a lista parcial', async () => {
  const partial = { filters: { ufs: [{ id: 'DF', label: 'Distrito Federal' }] } };
  const pending = Promise.withResolvers();
  const f = fixture({ handler: ({ field }) => (field === null ? pending.promise : partial) });
  const base = f.cache.get({ type: 'edital' });
  await tick();
  const payload = { type: 'edital', field: 'modalidades' };
  const controller = new AbortController();
  const request = f.cache.get(payload, { priority: 'foreground', signal: controller.signal });
  await tick();
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  pending.resolve(partial);
  await base;
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await f.cache.get(payload, { priority: 'foreground' })).filters, partial.filters);
  assert.deepEqual(
    f.calls.map(({ field }) => field),
    [null, 'modalidades']
  );
});

test('OPTIONS-07: falhas e formatos inválidos não persistem nem impedem pré-carregar as outras listas', async () => {
  let failed = true;
  const f = fixture({
    handler: payload => {
      if (payload.type === 'ata' && failed) throw new Error('Indisponível');
      return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
    }
  });
  const result = await f.cache.preload();
  assert.equal(result.filter(result => result.status === 'rejected').length, 1);
  assert.equal(f.storage.data.size, 7);
  failed = false;
  await f.cache.get({ type: 'ata' });
  assert.equal(f.calls.length, 9);
  for (const bad of [
    { filters: {} },
    { filters: { ufs: 'invalid' } },
    { filters: { ufs: [{ id: 'SP', label: 3 }] } },
    { filters: { ufs: [] }, warnings: [{}] },
    { filters: { ufs: [] }, partial_domains: [{}] },
    { filters: { ufs: [] }, domain_source: {} }
  ]) {
    const invalid = fixture({ handler: () => bad });
    await assert.rejects(invalid.cache.get({ type: 'edital' }), e => e.code === 'INVALID_UPSTREAM');
    assert.equal(invalid.storage.data.size, 0);
  }
});

test('OPTIONS-08: amparos são separados por tipo e conjunto de normativos, demais campos reusam a lista inicial', async () => {
  const f = fixture();
  await f.cache.preload();
  await f.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['1'] });
  assert.equal(f.calls.length, 9);
  assert.deepEqual(f.calls.at(-1).normatives, ['1']);
  assert.equal(f.calls.at(-1).field, 'amparos_legais');
  await f.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['1'] });
  await f.cache.get({ type: 'edital', field: 'ufs', normatives: ['1'] });
  assert.equal(f.calls.length, 9);
  await f.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['2', '1'] });
  await f.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['1', '2', '1'] });
  assert.equal(f.calls.length, 10);
  await f.cache.get({ type: 'contrato', field: 'amparos_legais', normatives: ['1'] });
  assert.equal(f.calls.length, 11);
});

test('OPTIONS-09: instâncias da mesma fonte compartilham listas e contexto inválido não faz chamada', async () => {
  const storage = memoryStorage(),
    first = fixture({ storage });
  await first.cache.preload();
  const live = fixture({ storage, definition: schema(config()) });
  await live.cache.preload();
  assert.equal(live.calls.length, 0);
  assert.equal(storage.data.size, 8);
  for (const payload of [
    { type: 'unknown' },
    { type: 'ata', field: 'paises_fornecedor' },
    { type: 'edital', field: 'invalid' },
    { type: 'edital', normatives: ['not-an-id'] }
  ])
    await assert.rejects(live.cache.get(payload), e => e.code === 'INVALID_DOMAIN');
  assert.equal(live.calls.length, 0);
});

test('OPTIONS-10: encerramento cancela a chamada ativa e os trabalhos enfileirados sem persistir respostas', async () => {
  const f = fixture({
    handler: (_payload, { signal }) =>
      new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  });
  const first = f.cache.get({ type: 'edital' }),
    second = f.cache.get({ type: 'ata' });
  await tick();
  f.cache.close();
  for (const result of await Promise.allSettled([first, second])) assert.equal(result.reason.name, 'AbortError');
  assert.equal(f.calls.length, 1);
  assert.equal(f.storage.data.size, 0);
});

const largeOptions = () => ({
  filters: {
    orgaos: Array.from({ length: 15000 }, (_, i) => ({
      id: String(i).padStart(14, '0'),
      label: `Órgão público ${i} — unidade de aquisição e contratação`,
      active: i % 2 === 0
    })),
    ufs: [{ id: 'SP', label: 'São Paulo' }]
  },
  warnings: [{ domain: 'orgaos', message: 'Lista parcial' }],
  partial_domains: ['orgaos']
});

test('Encerrar durante a migração de opções antigas preserva a entrada vigente', async () => {
  const first = fixture();
  await first.cache.get({ type: 'edital' });
  const [key, text] = [...first.storage.data.entries()][0];
  const legacy = JSON.stringify({ ...JSON.parse(text), value: largeOptions() });
  first.storage.setItem(key, legacy);
  const { cache, calls } = fixture({ storage: first.storage });
  const reading = cache.get({ type: 'edital' });
  await Promise.resolve();
  cache.close();
  await assert.rejects(reading, { name: 'AbortError' });
  assert.equal(first.storage.getItem(key), legacy);
  assert.equal(calls.length, 0);
});

test('OPTIONS-11: listas grandes comprimidas preservam todas as opções e são reutilizadas após reinicialização', async () => {
  const storage = memoryStorage(),
    value = largeOptions(),
    first = fixture({ storage, handler: () => value });
  assert.deepEqual(await first.cache.get({ type: 'contrato' }), value);
  const [key, text] = [...storage.data.entries()][0],
    entry = JSON.parse(text);
  assert.equal(entry.encoding, 'gzip-base64');
  assert(text.length < JSON.stringify(value).length / 3);
  const restored = fixture({ storage });
  assert.deepEqual(await restored.cache.get({ type: 'contrato', field: 'orgaos' }), value);
  assert.equal(restored.calls.length, 0);
  assert.equal(JSON.parse(storage.getItem(key)).expires_at, entry.expires_at);
});

test('OPTIONS-12: migra listas antigas grandes antes de carregar contrato, sem estender a validade ou exceder a quota', async () => {
  const storage = memoryStorage(),
    value = largeOptions();
  for (const type of ['edital', 'ata'])
    await fixture({ storage, handler: () => ({ filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } }) }).cache.get({
      type
    });
  for (const [key, text] of storage.data) {
    const entry = JSON.parse(text);
    storage.setItem(key, JSON.stringify({ ...entry, value }));
  }
  const limit = [...storage.data.values()].reduce((total, text) => total + text.length, 0),
    quotaStorage = {
      ...storage,
      setItem(key, text) {
        const usage = [...storage.data.entries()].reduce(
          (total, [storedKey, value]) => total + (storedKey === key ? 0 : value.length),
          text.length
        );
        if (usage > limit) throw new Error('QuotaExceededError');
        storage.setItem(key, text);
      }
    };
  let time = 2000;
  const first = fixture({ storage: quotaStorage, now: () => time, handler: () => value });
  await first.cache.preload();
  assert.equal(first.calls.filter(call => call.field === null).length, 1);
  assert.equal(first.calls.find(call => call.field === null).type, 'contrato');
  assert.equal(storage.data.size, 8);
  for (const [key, text] of storage.data) {
    const entry = JSON.parse(text),
      context = JSON.parse(decodeURIComponent(key.slice(key.indexOf('%5B'))));
    assert.equal(entry.encoding, 'gzip-base64');
    if (context[0] === 'search' && ['edital', 'ata'].includes(context[1])) assert.equal(entry.fetched_at, 1000);
  }
  const restored = fixture({ storage: quotaStorage, now: () => time });
  await restored.cache.preload();
  assert.equal(restored.calls.length, 0);
  time = 1000 + FILTER_OPTIONS_TTL;
  await restored.cache.get({ type: 'edital' });
  assert.equal(restored.calls.length, 1);
});

test('OPTIONS-13: cache comprimido corrompido é substituído e mantém a expiração de quatro horas', async () => {
  const storage = memoryStorage();
  let time = 1000;
  const first = fixture({ storage, now: () => time, handler: largeOptions });
  await first.cache.get({ type: 'contrato' });
  const [key, text] = [...storage.data.entries()][0],
    entry = JSON.parse(text);
  for (const bad of [
    { ...entry, encoding: 'unknown' },
    { ...entry, value: 'not-base64!' },
    { ...entry, value: btoa('not gzip') }
  ]) {
    storage.setItem(key, JSON.stringify(bad));
    const restored = fixture({ storage, now: () => time, handler: largeOptions });
    await restored.cache.get({ type: 'contrato' });
    assert.equal(restored.calls.length, 1);
  }
  time += FILTER_OPTIONS_TTL;
  const expired = fixture({ storage, now: () => time, handler: largeOptions });
  await expired.cache.get({ type: 'contrato' });
  assert.equal(expired.calls.length, 1);
});

test('OPTIONS-14: navegador sem compactação nativa mantém opções completas no formato JSON compatível', async () => {
  const original = globalThis.CompressionStream;
  globalThis.CompressionStream = undefined;
  try {
    const storage = memoryStorage(),
      value = largeOptions(),
      first = fixture({ storage, handler: () => value });
    await first.cache.get({ type: 'contrato' });
    assert.equal(JSON.parse([...storage.data.values()][0]).encoding, undefined);
    const restored = fixture({ storage });
    assert.deepEqual(await restored.cache.get({ type: 'contrato' }), value);
    assert.equal(restored.calls.length, 0);
  } finally {
    globalThis.CompressionStream = original;
  }
});

test('OPTIONS-16: IndexedDB é aberto apenas quando o armazenamento local não atende', async () => {
  const storage = memoryStorage(),
    opened = [];
  await fixture({ storage }).cache.get({ type: 'edital' });
  const cache = createFilterOptionsCache(
    {
      async call() {
        return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
      }
    },
    catalog,
    {
      getStorage: () => storage,
      now: () => 1000,
      indexedDB: {
        open() {
          opened.push(true);
          throw new Error('não deveria abrir');
        }
      }
    }
  );
  assert.equal((await cache.get({ type: 'edital' })).filters.ufs[0].label, 'edital: ufs');
  assert.equal(opened.length, 0);
});

test('OPTIONS-18: aba com memória vencida reutiliza opções atualizadas por outra aba', async () => {
  const storage = memoryStorage();
  let time = 1000;
  const first = fixture({
    storage,
    now: () => time,
    handler: () => {
      if (time > 1000) throw new Error('PNCP indisponível');
      return { filters: { ufs: [{ id: 'SP', label: 'Antiga' }] } };
    }
  });
  await first.cache.get({ type: 'edital' });
  time += FILTER_OPTIONS_TTL;
  const second = fixture({ storage, now: () => time });
  const fresh = await second.cache.get({ type: 'edital' });
  assert.deepEqual(await first.cache.get({ type: 'edital' }), fresh);
  assert.equal(first.calls.length, 1);
  const third = fixture({ storage, now: () => time });
  assert.deepEqual(await third.cache.get({ type: 'edital' }), fresh);
  assert.equal(third.calls.length, 0);
});

test('OPTIONS-15: listas que omitiram anos são atualizadas uma vez, inclusive comprimidas, sem descartar outros caches', async () => {
  for (const compressed of [false, true]) {
    const storage = memoryStorage(),
      warning = { code: 'INVALID_DOMAIN_OPTIONS', domain: 'anos', omitted_options: 2, message: 'Anos omitidos.' };
    const old = fixture({
      storage,
      handler: payload => ({
        filters:
          payload.field === null
            ? { ...(compressed ? largeOptions().filters : {}), anos: [{ id: '2026', label: '2026' }] }
            : { opcoes: [{ id: '1', label: 'Opção' }] },
        warnings: payload.field === null ? [warning] : []
      })
    });
    await old.cache.preload();
    storage.setItem('user-preference', 'preservar');
    const preserved = new Map([...storage.data].filter(([key]) => !key.includes('%22search%22')));
    const value = { filters: { anos: ['2026', '20', '20260'].map(id => ({ id, label: id })) }, warnings: [] };
    const updated = fixture({ storage, now: () => 2000, handler: () => value });
    await updated.cache.preload();
    assert.deepEqual(
      updated.calls.map(payload => payload.type),
      ['edital', 'ata', 'contrato']
    );
    for (const [key, text] of preserved) assert.equal(storage.getItem(key), text);
    for (const type of ['edital', 'ata', 'contrato'])
      assert.deepEqual((await updated.cache.get({ type, field: 'anos' })).filters.anos, value.filters.anos);
    const restored = fixture({ storage, now: () => 3000 });
    await restored.cache.preload();
    assert.equal(restored.calls.length, 0);
  }
});

test('OPTIONS-17: JSON corrompido não desativa localStorage e prioridade foreground passa à frente da fila', async () => {
  const storage = memoryStorage(),
    f = fixture({ storage });
  await f.cache.get({ type: 'edital' });
  await f.cache.get({ type: 'ata' });
  const [editalKey] = [...storage.data.keys()];
  storage.setItem(editalKey, '{corrompido');
  const restored = fixture({ storage });
  await restored.cache.get({ type: 'edital' });
  assert.equal(restored.calls.length, 1);
  // A entrada válida de ata continua sendo lida do localStorage sem nova chamada.
  await restored.cache.get({ type: 'ata' });
  assert.equal(restored.calls.length, 1);

  // Prioridade foreground fura fila de pré-carga em segundo plano.
  const order = [];
  let releaseFirst;
  const queued = fixture({
    handler: payload => {
      order.push([payload.type, payload.priority]);
      if (order.length === 1)
        return new Promise(resolve => {
          releaseFirst = () => resolve({ filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } });
        });
      return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
    }
  });
  const p1 = queued.cache.get({ type: 'edital' }, { priority: 'background' });
  const p2 = queued.cache.get({ type: 'ata' }, { priority: 'background' });
  const p3 = queued.cache.get({ type: 'contrato' }, { priority: 'foreground' });
  await tick();
  // O pedido em primeiro plano não espera a pré-carga parada.
  assert.deepEqual(order.at(-1), ['contrato', 'foreground']);
  await p3;
  // Uma pré-carga na fila promovida a primeiro plano também começa sem esperar.
  const p4 = queued.cache.get({ type: 'ata' }, { priority: 'foreground' });
  await tick();
  assert.deepEqual(order.at(-1), ['ata', 'foreground']);
  releaseFirst();
  await Promise.all([p1, p2, p4]);
  assert.deepEqual(order, [
    ['edital', 'background'],
    ['contrato', 'foreground'],
    ['ata', 'foreground']
  ]);
});

test('OPTIONS-19: cancelamento remove trabalho enfileirado sem leitores, revalida memória e limita o cache', async () => {
  const seen = [];
  const firstPending = Promise.withResolvers();
  const f = fixture({
    storage: null,
    handler: payload => {
      seen.push(payload.normatives);
      if (seen.length === 1) return firstPending.promise;
      return { filters: { amparos_legais: [{ id: '1', label: 'Amparo' }] } };
    }
  });
  const c1 = new AbortController(),
    c2a = new AbortController(),
    c2b = new AbortController();
  const p1 = f.cache.get(
    { type: 'edital', field: 'amparos_legais', normatives: ['1'] },
    { priority: 'foreground', signal: c1.signal }
  );
  await tick();
  // Dois chamadores compartilham o trabalho enfileirado ['2']; aguardam entrar na fila antes de abortar.
  const p2a = f.cache.get(
    { type: 'edital', field: 'amparos_legais', normatives: ['2'] },
    { priority: 'foreground', signal: c2a.signal }
  );
  const p2b = f.cache.get(
    { type: 'edital', field: 'amparos_legais', normatives: ['2'] },
    { priority: 'foreground', signal: c2b.signal }
  );
  const p3 = f.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['3'] }, { priority: 'foreground' });
  await tick();
  let secondSettled = false;
  p2b.then(
    () => {
      secondSettled = true;
    },
    () => {
      secondSettled = true;
    }
  );
  c2a.abort();
  await assert.rejects(p2a, { name: 'AbortError' });
  await tick();
  // O segundo chamador continua pendente enquanto o primeiro aborta.
  assert.equal(secondSettled, false);
  c2b.abort();
  await assert.rejects(p2b, { name: 'AbortError' });
  firstPending.resolve({ filters: { amparos_legais: [{ id: '1', label: 'Amparo' }] } });
  await Promise.all([p1, p3]);
  assert.deepEqual(seen, [['1'], ['3']]);

  // Memória também rejeita fetched_at futuro e aviso de anos omitidos (S10).
  let clock = 5000,
    warned = true;
  const mem = fixture({
    storage: null,
    now: () => clock,
    handler: () => ({
      filters: { anos: [{ id: '2026', label: '2026' }] },
      warnings: warned ? [{ code: 'INVALID_DOMAIN_OPTIONS', domain: 'anos', message: 'Anos omitidos.' }] : []
    })
  });
  await mem.cache.get({ type: 'edital' });
  warned = false;
  await mem.cache.get({ type: 'edital' });
  assert.equal(mem.calls.length, 2);
  clock = 4000;
  await mem.cache.get({ type: 'edital' });
  assert.equal(mem.calls.length, 3);

  // Cache em memória é limitado a 64 combinações, descartando as menos recentes.
  const bounded = fixture({
    storage: null,
    handler: () => ({ filters: { amparos_legais: [{ id: '1', label: 'Amparo' }] } })
  });
  for (let i = 1; i <= 65; i++)
    await bounded.cache.get({ type: 'edital', field: 'amparos_legais', normatives: [String(i)] });
  assert.equal(bounded.calls.length, 65);
  await bounded.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['65'] });
  assert.equal(bounded.calls.length, 65);
  await bounded.cache.get({ type: 'edital', field: 'amparos_legais', normatives: ['1'] });
  assert.equal(bounded.calls.length, 66);
});

test('OPTIONS-20: retentativa em primeiro plano exige domínio também para campos de opções como UF', async () => {
  let recovered = false;
  const f = fixture({
    storage: null,
    handler: () =>
      recovered
        ? { filters: { modalidades: [{ id: '6', label: 'Pregão' }], ufs: [{ id: 'DF', label: 'Distrito Federal' }] } }
        : { filters: { modalidades: [{ id: '6', label: 'Pregão' }] } }
  });
  const partial = await f.cache.get({ type: 'edital' }, { priority: 'foreground' });
  assert.equal(partial.filters.ufs, undefined);
  assert.equal(f.calls.length, 1);

  recovered = true;
  const retried = await f.cache.get({ type: 'edital', field: 'ufs' }, { priority: 'foreground' });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].field, 'ufs');
  assert.deepEqual(retried.filters.ufs, [{ id: 'DF', label: 'Distrito Federal' }]);

  // Depois de recuperado, nova leitura em primeiro plano reutiliza o cache sem nova chamada.
  const cached = await f.cache.get({ type: 'edital', field: 'ufs' }, { priority: 'foreground' });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(cached.filters.ufs, [{ id: 'DF', label: 'Distrito Federal' }]);
});
