import { assert } from '../errors.js';
import { openOptionsDatabase } from './options-db.js';

export const FILTER_OPTIONS_TTL = 4 * 60 * 60 * 1000;
export const FILTER_OPTIONS_PREFIX = 'contratos-web:filter-options:v1:';
const COMPRESSION_THRESHOLD = 64 * 1024;
const MAX_MEMORY = 64;
const isExpired = (entry, time) => !Number.isSafeInteger(entry?.expires_at) || entry.expires_at <= time;
const validWindow = (entry, time) =>
  entry?.version === 1 &&
  Number.isSafeInteger(entry.fetched_at) &&
  entry.fetched_at >= 0 &&
  entry.fetched_at <= time &&
  entry.expires_at === entry.fetched_at + FILTER_OPTIONS_TTL &&
  time < entry.expires_at;
const hasOmittedYears = value =>
  value.warnings.some(warning => warning.code === 'INVALID_DOMAIN_OPTIONS' && warning.domain === 'anos');

async function encodeEntry(entry) {
  const text = JSON.stringify(entry.value);
  if (
    text.length < COMPRESSION_THRESHOLD ||
    typeof CompressionStream !== 'function' ||
    typeof DecompressionStream !== 'function'
  )
    return entry;
  const bytes = new Uint8Array(
    await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  );
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return { ...entry, encoding: 'gzip-base64', value: btoa(binary) };
}

async function decodeValue(entry) {
  if (entry.encoding === undefined) return normalizeResult(entry.value);
  assert(
    entry.encoding === 'gzip-base64' && typeof entry.value === 'string' && typeof DecompressionStream === 'function',
    'INVALID_UPSTREAM',
    'Formato de cache de opções inválido.'
  );
  const bytes = Uint8Array.from(atob(entry.value), character => character.charCodeAt(0));
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return normalizeResult(JSON.parse(text));
}

function normalizeResult(result) {
  const filters = result?.filters;
  assert(
    filters && typeof filters === 'object' && !Array.isArray(filters) && Object.keys(filters).length > 0,
    'INVALID_UPSTREAM',
    'O PNCP não forneceu listas válidas de opções.'
  );
  for (const options of Object.values(filters)) {
    assert(
      Array.isArray(options) &&
        options.every(
          option =>
            option &&
            typeof option.id === 'string' &&
            option.id !== '' &&
            typeof option.label === 'string' &&
            (option.active === undefined || typeof option.active === 'boolean')
        ),
      'INVALID_UPSTREAM',
      'Opções de filtro inválidas.'
    );
  }
  const warnings = result.warnings ?? [],
    partial = result.partial_domains ?? [];
  assert(
    Array.isArray(warnings) &&
      warnings.every(warning => warning && typeof warning.message === 'string') &&
      Array.isArray(partial) &&
      partial.every(name => typeof name === 'string') &&
      (result.domain_source === undefined || typeof result.domain_source === 'string'),
    'INVALID_UPSTREAM',
    'Metadados de opções inválidos.'
  );
  // Keep only normalized lists and presentation metadata, not duplicate raw responses.
  // O chamador recebe uma cópia isolada em get(); aqui evitamos uma segunda clonagem.
  return {
    filters,
    warnings,
    partial_domains: partial,
    ...(result.domain_source ? { domain_source: result.domain_source } : {})
  };
}

function waitFor(promise, signal, onAbort) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => {
      onAbort?.();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}

export function createFilterOptionsCache(
  service,
  schema,
  { getStorage = () => globalThis.localStorage, now = Date.now, indexedDB = globalThis.indexedDB } = {}
) {
  let storage;
  try {
    storage = getStorage();
  } catch {
    /* Storage may be blocked by the browser. */
  }
  let databasePromise,
    databaseOpeningFailed = false;
  function databaseReady() {
    if (!databasePromise) {
      const opening = openOptionsDatabase(indexedDB, {
        onClose: () => {
          if (databasePromise === opening) databasePromise = undefined;
        },
        signal: controller.signal
      })
        .catch(() => null)
        .then(db => {
          if (db === null && databasePromise === opening) databaseOpeningFailed = true;
          return db;
        });
      databasePromise = opening;
    }
    return databasePromise;
  }
  const prefix = `${FILTER_OPTIONS_PREFIX}${schema.source}:${schema.api_version}:`;
  const memory = new Map(),
    pending = new Map(),
    queue = [],
    controller = new AbortController();
  const remember = (key, entry) => {
    memory.delete(key);
    memory.set(key, entry);
    if (memory.size > MAX_MEMORY) memory.delete(memory.keys().next().value);
  };
  // Um pedido em primeiro plano pode correr ao lado de uma pré-carga, sem esperar por ela.
  let active = 0,
    foreground = false;

  function describe({ type, field = null, normatives }, priority = 'background') {
    assert(
      schema.document_types.some(document => document.enabled && document.id === type),
      'INVALID_DOMAIN',
      'Tipo de documento inválido para opções.'
    );
    const cap =
      field === null
        ? null
        : schema.capabilities.find(
            capability =>
              capability.name === field &&
              capability.domain &&
              capability.documents.includes(type) &&
              !capability.reserved
          );
    assert(field === null || cap, 'INVALID_DOMAIN', 'Filtro incompatível com o documento.');
    const provider = cap?.domain_source ?? 'search';
    const dependent = provider === 'search' && (field === null || field === 'amparos_legais');
    assert(
      normatives === undefined ||
        (Array.isArray(normatives) && normatives.every(id => typeof id === 'string' && /^\d+$/.test(id))),
      'INVALID_DOMAIN',
      'Normativos inválidos.'
    );
    const selected = dependent ? [...new Set(normatives ?? [])].sort() : [];
    const key =
      prefix +
      encodeURIComponent(JSON.stringify(provider === 'search' ? [provider, type, selected] : [provider, field]));
    const domain = priority === 'foreground' && cap && cap.domain_kind !== 'suggest' && cap.domain;
    return {
      key,
      domain,
      payload: {
        type,
        field: selected.length ? 'amparos_legais' : domain || provider !== 'search' ? field : null,
        ...(selected.length ? { normatives: selected } : {}),
        priority
      }
    };
  }

  function pruneExpiredStorage() {
    if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return;
    const keys = [];
    for (let i = 0; i < storage.length; i++) {
      const storedKey = storage.key(i);
      if (storedKey?.startsWith(FILTER_OPTIONS_PREFIX)) keys.push(storedKey);
    }
    const time = now();
    for (const storedKey of keys) {
      try {
        const parsed = JSON.parse(storage.getItem(storedKey) || '');
        if (isExpired(parsed, time)) storage.removeItem?.(storedKey);
      } catch {
        try {
          storage.removeItem?.(storedKey);
        } catch {}
      }
    }
  }
  async function persist(key, entry) {
    controller.signal.throwIfAborted();
    if (storage) {
      let encoded;
      try {
        encoded = JSON.stringify(await encodeEntry(entry));
      } catch {}
      controller.signal.throwIfAborted();
      if (encoded !== undefined) {
        try {
          storage.setItem(key, encoded);
          return;
        } catch {
          pruneExpiredStorage();
          try {
            storage.setItem(key, encoded);
            return;
          } catch {
            try {
              storage.removeItem?.(key);
            } catch {}
          }
        }
      }
    }
    controller.signal.throwIfAborted();
    try {
      const db = await databaseReady();
      if (!controller.signal.aborted && db) {
        const time = now();
        await db.prune(stored => isExpired(stored, time)).catch(() => {});
        if (!controller.signal.aborted) await db.set(key, entry);
      }
    } catch {
      /* The in-memory cache still works. */
    }
  }
  async function validateEntry(key, entry, text) {
    assert(validWindow(entry, now()), 'EXPIRED_OPTIONS', 'Opções expiradas.');
    const value = await decodeValue(entry);
    assert(!hasOmittedYears(value), 'EXPIRED_OPTIONS', 'Atualize as opções de ano fornecidas pelo PNCP.');
    const normalized = { version: 1, fetched_at: entry.fetched_at, expires_at: entry.expires_at, value };
    // Upgrade large legacy localStorage entries without querying PNCP or extending their TTL.
    if (text && entry.encoding === undefined && JSON.stringify(value).length >= COMPRESSION_THRESHOLD)
      await persist(key, normalized);
    assert(now() < entry.expires_at, 'EXPIRED_OPTIONS', 'Opções expiradas.');
    remember(key, normalized);
    return value;
  }
  async function read(key) {
    const cached = memory.get(key);
    if (validWindow(cached, now()) && !hasOmittedYears(cached.value)) {
      remember(key, cached);
      return cached.value;
    }
    memory.delete(key);
    if (storage) {
      let text;
      try {
        text = storage.getItem(key);
      } catch {
        storage = null;
      }
      if (text) {
        try {
          return await validateEntry(key, JSON.parse(text), text);
        } catch {
          controller.signal.throwIfAborted();
          try {
            if (storage?.getItem(key) === text) storage.removeItem?.(key);
          } catch {}
        }
      }
    }
    let db, entry;
    try {
      db = await databaseReady();
      controller.signal.throwIfAborted();
      entry = await db?.get(key);
      if (entry == null) return null;
      return await validateEntry(key, entry);
    } catch {
      controller.signal.throwIfAborted();
      if (entry != null) {
        await db
          ?.delete(key, current => {
            if (current === undefined) return false;
            if (!validWindow(current, now())) return true;
            let serialized;
            try {
              serialized = JSON.stringify(current);
            } catch {
              return true;
            }
            try {
              return (
                current.fetched_at === entry?.fetched_at &&
                current.expires_at === entry?.expires_at &&
                serialized === JSON.stringify(entry)
              );
            } catch {
              return false;
            }
          })
          .catch(() => {});
      }
      return null;
    }
  }
  function pump() {
    if (!queue.length || controller.signal.aborted) return;
    let index = queue.findIndex(item => item.priority === 'foreground');
    if (active && (index < 0 || foreground || active > 1)) return;
    if (index < 0) index = 0;
    const job = queue.splice(index, 1)[0],
      first = job.priority === 'foreground';
    active++;
    if (first) foreground = true;
    Promise.resolve()
      .then(job.run)
      .then(job.resolve, job.reject)
      .finally(() => {
        active--;
        if (first) foreground = false;
        pump();
      });
  }
  function load(key, payload, priority, signal) {
    signal?.throwIfAborted();
    let existing = pending.get(key);
    if (existing) {
      if (priority === 'foreground') existing.job.priority = existing.payload.priority = 'foreground';
    } else {
      let job;
      const promise = new Promise((resolve, reject) => {
        job = {
          priority,
          resolve,
          reject,
          async run() {
            controller.signal.throwIfAborted();
            const value = normalizeResult(await service.call('domains', payload, { signal: controller.signal }));
            controller.signal.throwIfAborted();
            const fetched = now(),
              entry = { version: 1, fetched_at: fetched, expires_at: fetched + FILTER_OPTIONS_TTL, value };
            await persist(key, entry);
            controller.signal.throwIfAborted();
            remember(key, entry);
            return value;
          }
        };
        queue.push(job);
      });
      existing = { promise, job, payload, waiters: 0 };
      const clear = () => {
        if (pending.get(key) === existing) pending.delete(key);
      };
      promise.then(clear, clear);
      pending.set(key, existing);
    }
    existing.waiters++;
    pump();
    return waitFor(existing.promise, signal, () => {
      if (--existing.waiters > 0) return;
      const index = queue.indexOf(existing.job);
      if (index < 0) return;
      queue.splice(index, 1);
      if (pending.get(key) === existing) pending.delete(key);
      existing.job.reject(signal.reason);
    });
  }
  async function getValue(payload, signal = undefined, priority = 'background') {
    signal?.throwIfAborted();
    controller.signal.throwIfAborted();
    // A leitura e a gravação compartilham a abertura. Uma consulta seguinte pode tentar de novo.
    if (databaseOpeningFailed) {
      databaseOpeningFailed = false;
      databasePromise = undefined;
    }
    const { key, domain, payload: request } = describe(payload, priority),
      cached = await waitFor(read(key), signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
    signal?.throwIfAborted();
    controller.signal.throwIfAborted();
    if (cached && (!domain || cached.filters[domain]?.length)) return cached;
    for (;;) {
      const joined = pending.get(key);
      const result = await load(key, request, priority, signal);
      if (!domain || !joined || joined.payload.field === request.field || result.filters[domain]?.length) return result;
      signal?.throwIfAborted();
      controller.signal.throwIfAborted();
    }
  }
  /**
   * @param {any} payload
   * @param {{signal?: AbortSignal, priority?: 'foreground' | 'background'}} [options]
   */
  async function get(payload, { signal, priority } = {}) {
    const value = await getValue(payload, signal, priority);
    signal?.throwIfAborted();
    return structuredClone(value);
  }
  async function preload() {
    const documents = schema.document_types.filter(document => document.enabled);
    // Carregue as opções de PCA e IRP sob demanda para evitar chamadas extras na inicialização.
    const requests = documents
      .filter(document => !['pcaorgao', 'irp'].includes(document.id))
      .map(document => ({ type: document.id }));
    for (const cap of schema.capabilities.filter(
      cap => cap.domain && !cap.reserved && ['catalog', 'reference'].includes(cap.domain_source)
    )) {
      const document = documents.find(document => cap.documents.includes(document.id));
      if (document) requests.push({ type: document.id, field: cap.name });
    }
    const results = [];
    // Migrate cached entries before loading the next type, freeing storage quota.
    for (const request of requests)
      results.push(...(await Promise.allSettled([getValue(request).then(() => undefined)])));
    return results;
  }
  function close() {
    controller.abort(new DOMException('Carregamento de opções encerrado.', 'AbortError'));
    for (const job of queue.splice(0)) job.reject(controller.signal.reason);
    void databasePromise?.then(db => db?.close());
  }
  return { get, preload, close };
}
