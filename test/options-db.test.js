import test from 'node:test';
import assert from 'node:assert/strict';
import { openOptionsDatabase } from '../src/browser/options-db.js';
import { createFilterOptionsCache } from '../src/browser/filter-options-cache.js';
import { schema } from '../src/schema.js';
import { config } from './helpers.js';

function fixture() {
  const state = { mode: 'success', closed: 0, created: 0, values: new Map(), request: null };
  const db = {
    objectStoreNames: { contains: () => false },
    createObjectStore() {
      state.created++;
    },
    close() {
      state.closed++;
    },
    transaction() {
      if (state.mode === 'throw') throw new Error('Banco fechado');
      let pending = 0;
      const writes = [];
      const tx = {
        error: null,
        objectStore() {
          const run = (kind, key, value) => {
            pending++;
            const request = { error: null };
            queueMicrotask(() => {
              if (state.mode === 'request-error') {
                request.error = new Error('Falha no request');
                request.onerror?.();
                return;
              }
              request.result = kind === 'get' ? state.values.get(key) : key;
              if (kind === 'put') writes.push(() => state.values.set(key, value));
              if (kind === 'delete') writes.push(() => state.values.delete(key));
              request.onsuccess?.();
              queueMicrotask(() => {
                if (--pending > 0) return;
                if (state.mode === 'abort') {
                  tx.onabort();
                  return;
                }
                if (state.mode === 'transaction-error') {
                  tx.error = new Error('Falha na transação');
                  tx.onerror();
                  return;
                }
                for (const apply of writes) apply();
                tx.oncomplete();
              });
            });
            return request;
          };
          return {
            get: key => run('get', key),
            put: (value, key) => run('put', key, value),
            delete: key => run('delete', key),
            openCursor() {
              const entries = [...state.values.entries()];
              let index = 0;
              const request = { error: null };
              const step = () => {
                queueMicrotask(() => {
                  if (index >= entries.length) {
                    request.result = null;
                    request.onsuccess();
                    queueMicrotask(() => tx.oncomplete());
                    return;
                  }
                  const [k, v] = entries[index++];
                  request.result = {
                    key: k,
                    value: v,
                    delete: () => state.values.delete(k),
                    continue: step
                  };
                  request.onsuccess();
                });
              };
              step();
              return request;
            }
          };
        }
      };
      return tx;
    }
  };
  const indexedDB = {
    open() {
      const request = { result: db };
      state.request = request;
      queueMicrotask(() => {
        request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    }
  };
  return { state, db, indexedDB };
}

test('OPTIONS-DB-01: leitura, escrita e exclusão só confirmam após a transação concluir', async () => {
  const f = fixture(),
    db = await openOptionsDatabase(f.indexedDB);
  assert.equal(f.state.created, 1);
  assert.equal(await db.get('missing'), null);
  await db.set('key', { filters: {} });
  assert.deepEqual(await db.get('key'), { filters: {} });
  await db.delete('key');
  assert.equal(await db.get('key'), null);
  f.db.onversionchange();
  assert.equal(f.state.closed, 1);
  db.close();
  assert.equal(f.state.closed, 2);
});

test('OPTIONS-DB-02: abortos sem erro de request rejeitam get, set e delete sem confirmar dados', async () => {
  const f = fixture(),
    db = await openOptionsDatabase(f.indexedDB);
  f.state.mode = 'abort';
  for (const action of [() => db.get('key'), () => db.set('key', 'value'), () => db.delete('key')])
    await assert.rejects(action(), e => e.name === 'AbortError');
  assert.equal(f.state.values.size, 0);
});

test('OPTIONS-DB-03: erros de request, transação e acesso síncrono não deixam promessas pendentes', async () => {
  const f = fixture(),
    db = await openOptionsDatabase(f.indexedDB);
  for (const mode of ['request-error', 'transaction-error', 'throw']) {
    f.state.mode = mode;
    await assert.rejects(db.set('key', 'value'), Error);
  }
});

test('OPTIONS-DB-04: abertura indisponível e conexão tardia são descartadas', async () => {
  assert.equal(await openOptionsDatabase({}), null);
  assert.equal(
    await openOptionsDatabase({
      open() {
        throw new Error('bloqueado');
      }
    }),
    null
  );
  for (const event of ['onerror', 'onblocked']) {
    const request = {
      result: {
        close() {
          this.closed = true;
        }
      }
    };
    const pending = openOptionsDatabase({
      open() {
        queueMicrotask(() => request[event]());
        return request;
      }
    });
    assert.equal(await pending, null);
    request.onsuccess();
    assert.equal(request.result.closed, true);
  }
});

test('OPTIONS-DB-05: falha de persistência libera a fila do cache e preserva o fallback em memória', async () => {
  const f = fixture();
  f.state.mode = 'abort';
  let calls = 0;
  const cache = createFilterOptionsCache(
    {
      async call() {
        calls++;
        return { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } };
      }
    },
    schema(config()),
    { getStorage: () => null, indexedDB: f.indexedDB }
  );
  try {
    for (const type of ['edital', 'ata', 'contrato']) assert.equal((await cache.get({ type })).filters.ufs[0].id, 'SP');
    assert.equal(calls, 3);
    await cache.get({ type: 'edital' });
    assert.equal(calls, 3);
  } finally {
    cache.close();
  }
});

test('OPTIONS-DB-08: encontra opções no IndexedDB quando nenhuma chave cabe no localStorage', async () => {
  const { indexedDB } = fixture();
  const storage = {
    getItem: () => null,
    removeItem() {},
    setItem() {
      throw new DOMException('Sem espaço', 'QuotaExceededError');
    }
  };
  const settings = { getStorage: () => storage, indexedDB },
    catalog = schema(config()),
    request = { type: 'edital' },
    value = { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] }, warnings: [], partial_domains: [] };
  const writer = createFilterOptionsCache({ call: async () => value }, catalog, settings);
  assert.deepEqual(await writer.get(request), value);
  writer.close();
  const reader = createFilterOptionsCache(
    {
      call: async () => {
        throw new Error('PNCP indisponível');
      }
    },
    catalog,
    settings
  );
  try {
    assert.deepEqual(await reader.get(request), value);
  } finally {
    reader.close();
  }
});

test('OPTIONS-DB-09: encerrar durante a abertura do banco fecha a conexão sem iniciar leitura', async () => {
  let reads = 0,
    closed = 0;
  const request = {
    result: {
      objectStoreNames: { contains: () => true },
      close() {
        closed++;
      },
      transaction() {
        reads++;
        throw new Error('Leitura depois do encerramento');
      }
    }
  };
  const cache = createFilterOptionsCache(
    { call: async () => assert.fail('Consulta após encerrar') },
    schema(config()),
    {
      getStorage: () => null,
      indexedDB: { open: () => request }
    }
  );
  const pending = cache.get({ type: 'edital' });
  cache.close();
  request.onsuccess();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(reads, 0);
  assert.equal(closed, 1);
});

test('OPTIONS-DB-11: o cache reabre o banco após uma falha temporária de abertura', async () => {
  const f = fixture();
  const value = { filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] }, warnings: [], partial_domains: [] };
  let opens = 0;
  const cache = createFilterOptionsCache({ call: async () => value }, schema(config()), {
    getStorage: () => null,
    indexedDB: {
      open() {
        if (++opens > 1) return f.indexedDB.open();
        const request = {};
        queueMicrotask(() => request.onblocked());
        return request;
      }
    }
  });
  try {
    const initial = await Promise.all([cache.get({ type: 'edital' }), cache.get({ type: 'ata' })]);
    assert.deepEqual(initial, [value, value]);
    assert.equal(opens, 1);
    assert.equal(f.state.values.size, 0);

    assert.deepEqual(await cache.get({ type: 'contrato' }), value);
    assert.equal(opens, 2);
    assert.deepEqual(
      [...f.state.values.values()].map(entry => entry.value),
      [value]
    );
  } finally {
    cache.close();
  }
});

test('OPTIONS-DB-06: timeout, objectStore ausente e reabertura após onversionchange', async () => {
  const late = {
    result: {
      objectStoreNames: { contains: () => true },
      close() {
        this.closed = true;
      }
    }
  };
  const timedOut = await openOptionsDatabase({ open: () => late }, { timeoutMs: 5 });
  assert.equal(timedOut, null);
  late.onsuccess();
  assert.equal(late.result.closed, true);

  const missingStoreDb = {
    objectStoreNames: { contains: () => false },
    close() {
      this.closed = true;
    }
  };
  const missing = await openOptionsDatabase({
    open() {
      const req = { result: missingStoreDb };
      queueMicrotask(() => req.onsuccess());
      return req;
    }
  });
  assert.equal(missing, null);
  assert.equal(missingStoreDb.closed, true);

  let opens = 0,
    lastDb;
  const values = new Map();
  const indexedDB = {
    open() {
      opens++;
      const db = {
        objectStoreNames: { contains: () => true },
        close() {},
        transaction() {
          const tx = {
            objectStore: () => ({
              get(key) {
                const req = {};
                queueMicrotask(() => {
                  req.result = values.get(key);
                  req.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return req;
              },
              put(val, key) {
                const req = {};
                queueMicrotask(() => {
                  values.set(key, val);
                  req.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return req;
              },
              delete(key) {
                const req = {};
                queueMicrotask(() => {
                  values.delete(key);
                  req.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return req;
              },
              openCursor() {
                const req = {};
                queueMicrotask(() => {
                  req.result = null;
                  req.onsuccess();
                  queueMicrotask(() => tx.oncomplete());
                });
                return req;
              }
            })
          };
          return tx;
        }
      };
      lastDb = db;
      const req = { result: db };
      queueMicrotask(() => req.onsuccess());
      return req;
    }
  };
  const cache = createFilterOptionsCache(
    { call: async () => ({ filters: { ufs: [{ id: 'SP', label: 'São Paulo' }] } }) },
    schema(config()),
    { getStorage: () => null, indexedDB }
  );
  try {
    await cache.get({ type: 'edital' });
    assert.equal(opens, 1);
    lastDb.onversionchange();
    await cache.get({ type: 'ata' });
    assert.equal(opens, 2);
  } finally {
    cache.close();
  }
});

test('OPTIONS-DB-10: localStorage vencido cai para IndexedDB, abertura travada respeita aborto e vencidos são podados', async () => {
  const f = fixture();
  let time = 1000;
  const fresh = { filters: { ufs: [{ id: 'DF', label: 'Distrito Federal' }] }, warnings: [], partial_domains: [] };
  const expired = { filters: { ufs: [{ id: 'SP', label: 'Antigo' }] }, warnings: [], partial_domains: [] };
  const catalog = schema(config());
  const storage = {
    data: new Map(),
    getItem(k) {
      return this.data.get(k) ?? null;
    },
    setItem(k, v) {
      this.data.set(k, v);
    },
    removeItem(k) {
      this.data.delete(k);
    }
  };
  // Grava uma entrada antiga no localStorage e outra vigente no IndexedDB.
  const writer = createFilterOptionsCache({ call: async () => expired }, catalog, {
    getStorage: () => storage,
    now: () => time
  });
  await writer.get({ type: 'edital' });
  const [editalKey] = [...storage.data.keys()];
  writer.close();

  time += 4 * 60 * 60 * 1000;
  const dbWriter = createFilterOptionsCache({ call: async () => fresh }, catalog, {
    getStorage: () => null,
    now: () => time,
    indexedDB: f.indexedDB
  });
  await dbWriter.get({ type: 'edital' });
  dbWriter.close();

  // Ao ler, o localStorage vencido deve ser removido e o IndexedDB vigente reutilizado sem chamar o PNCP.
  const reader = createFilterOptionsCache(
    { call: async () => assert.fail('Não deveria consultar o PNCP com IndexedDB vigente') },
    catalog,
    { getStorage: () => storage, now: () => time, indexedDB: f.indexedDB }
  );
  try {
    assert.deepEqual(await reader.get({ type: 'edital' }), fresh);
    assert.equal(storage.getItem(editalKey), null);
  } finally {
    reader.close();
  }

  // Ao gravar nova entrada no IndexedDB após vencer a anterior, a entrada vencida é podada.
  time += 4 * 60 * 60 * 1000;
  const pruner = createFilterOptionsCache({ call: async () => fresh }, catalog, {
    getStorage: () => null,
    now: () => time,
    indexedDB: f.indexedDB
  });
  try {
    await pruner.get({ type: 'ata' });
    assert.equal(f.state.values.has(editalKey), false);
    assert.equal(f.state.values.size, 1);
  } finally {
    pruner.close();
  }

  // Abertura travada no IndexedDB cancela imediatamente no aborto do chamador e no close().
  const stalledOpen = { open: () => ({}) };
  const stalledCache = createFilterOptionsCache(
    { call: async () => assert.fail('Não deveria consultar o PNCP') },
    catalog,
    { getStorage: () => null, indexedDB: stalledOpen }
  );
  const caller = new AbortController();
  const bySignal = stalledCache.get({ type: 'edital' }, { signal: caller.signal });
  caller.abort(new DOMException('Cancelado', 'AbortError'));
  await assert.rejects(bySignal, { name: 'AbortError' });

  const byClose = stalledCache.get({ type: 'edital' });
  stalledCache.close();
  await assert.rejects(byClose, { name: 'AbortError' });

  // S9: exclusão condicional no IndexedDB não apaga entrada nova gravada por outra aba após a leitura vencida.
  const race = fixture(),
    raceTime = 10000;
  const expiredEntry = {
    version: 1,
    fetched_at: 1000,
    expires_at: 1000 + 4 * 60 * 60 * 1000,
    value: expired
  };
  const freshEntry = {
    version: 1,
    fetched_at: raceTime,
    expires_at: raceTime + 4 * 60 * 60 * 1000,
    value: fresh
  };
  const db = await openOptionsDatabase(race.indexedDB);
  await db.set(editalKey, expiredEntry);
  // Intercepta a leitura vencida: antes do delete condicional rodar, outra aba grava a entrada vigente.
  let reads = 0;
  const racingDb = {
    open() {
      const req = race.indexedDB.open();
      const origTx = race.db.transaction.bind(race.db);
      race.db.transaction = (storeName, mode) => {
        const tx = origTx(storeName, mode);
        if (mode === 'readonly') {
          const origStore = tx.objectStore.bind(tx);
          tx.objectStore = () => {
            const s = origStore();
            const origGet = s.get.bind(s);
            s.get = k => {
              const r = origGet(k);
              if (++reads === 1) {
                const origComplete = () => {
                  race.state.values.set(editalKey, freshEntry);
                };
                queueMicrotask(origComplete);
              }
              return r;
            };
            return s;
          };
        }
        return tx;
      };
      return req;
    }
  };
  // `raceTime + 4h - 1` vence `expiredEntry` (expires_at = 1000 + 4h) mas NÃO vence `freshEntry` (expires_at = 10000 + 4h).
  const racingTime = raceTime + 4 * 60 * 60 * 1000 - 1;
  const racing = createFilterOptionsCache(
    {
      call: async () => {
        throw new Error('PNCP indisponível');
      }
    },
    catalog,
    { getStorage: () => null, now: () => racingTime, indexedDB: racingDb }
  );
  try {
    await assert.rejects(racing.get({ type: 'edital' }), /PNCP indisponível/);
    assert.deepEqual(race.state.values.get(editalKey), freshEntry);
  } finally {
    racing.close();
    db.close();
  }

  // S13: valores com BigInt ou referência circular no IndexedDB são removidos sem lançar erro
  // e não apagam uma entrada válida gravada por outra aba durante a verificação.
  const corrupt = fixture(),
    nowVal = 10000;
  const cyclic = { version: 1, fetched_at: nowVal, expires_at: nowVal + 4 * 60 * 60 * 1000, value: {} };
  cyclic.value.self = cyclic;
  const withBigInt = { version: 1, fetched_at: nowVal, expires_at: nowVal + 4 * 60 * 60 * 1000, value: { n: 1n } };
  const validNow = { version: 1, fetched_at: nowVal, expires_at: nowVal + 4 * 60 * 60 * 1000, value: fresh };
  const corruptDb = await openOptionsDatabase(corrupt.indexedDB);
  for (const bad of [withBigInt, cyclic]) {
    await corruptDb.set(editalKey, bad);
    const readerBad = createFilterOptionsCache(
      {
        call: async () => {
          throw new Error('PNCP indisponível');
        }
      },
      catalog,
      { getStorage: () => null, now: () => nowVal, indexedDB: corrupt.indexedDB }
    );
    try {
      await assert.rejects(readerBad.get({ type: 'edital' }), /PNCP indisponível/);
      assert.equal(corrupt.state.values.has(editalKey), false);
    } finally {
      readerBad.close();
    }
  }
  // Quando outra aba substitui o BigInt por uma entrada válida no mesmo instante, a entrada válida é preservada.
  await corruptDb.set(editalKey, withBigInt);
  let badReads = 0;
  const swapDb = {
    open() {
      const req = corrupt.indexedDB.open();
      const origTx = corrupt.db.transaction.bind(corrupt.db);
      corrupt.db.transaction = (storeName, mode) => {
        const tx = origTx(storeName, mode);
        if (mode === 'readonly') {
          const origStore = tx.objectStore.bind(tx);
          tx.objectStore = () => {
            const s = origStore();
            const origGet = s.get.bind(s);
            s.get = k => {
              const r = origGet(k);
              if (++badReads === 1) queueMicrotask(() => corrupt.state.values.set(editalKey, validNow));
              return r;
            };
            return s;
          };
        }
        return tx;
      };
      return req;
    }
  };
  const swapReader = createFilterOptionsCache(
    {
      call: async () => {
        throw new Error('PNCP indisponível');
      }
    },
    catalog,
    { getStorage: () => null, now: () => nowVal, indexedDB: swapDb }
  );
  try {
    await assert.rejects(swapReader.get({ type: 'edital' }), /PNCP indisponível/);
    assert.deepEqual(corrupt.state.values.get(editalKey), validNow);
  } finally {
    swapReader.close();
    corruptDb.close();
  }
});
