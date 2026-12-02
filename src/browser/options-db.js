const DB_NAME = 'contratos-web-options';
const STORE = 'entries';
const VERSION = 1;

/**
 * @param {Pick<IDBFactory, 'open'> | undefined} [indexedDB]
 * @param {{timeoutMs?: number, onClose?: () => void, signal?: AbortSignal}} [options]
 * @returns {Promise<import('../../types/contracts.js').OptionsDatabase | null>}
 */
export function openOptionsDatabase(indexedDB = globalThis.indexedDB, { timeoutMs = 5000, onClose, signal } = {}) {
  if (!indexedDB?.open || signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    let settled = false,
      created = false;
    /** @type {IDBOpenDBRequest} */
    let request;
    try {
      request = indexedDB.open(DB_NAME, VERSION);
    } catch {
      resolve(null);
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', unavailable);
    };
    const unavailable = () => {
      if (settled) return;
      settled = true;
      stop();
      resolve(null);
    };
    const timer = setTimeout(unavailable, timeoutMs);
    signal?.addEventListener('abort', unavailable, { once: true });
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
        created = true;
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      stop();
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      if (!created && !db.objectStoreNames?.contains?.(STORE)) {
        db.close();
        resolve(null);
        return;
      }
      db.onversionchange = () => {
        db.close();
        onClose?.();
      };
      db.onclose = () => onClose?.();
      /** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest} action @param {(value: any, store: IDBObjectStore) => void} [onSuccess] @returns {Promise<unknown>} */
      const run = (mode, action, onSuccess) =>
        new Promise((done, fail) => {
          const tx = db.transaction(STORE, mode);
          const store = tx.objectStore(STORE);
          const query = action(store);
          /** @type {unknown} */
          let result;
          query.onsuccess = () => {
            try {
              if (onSuccess) onSuccess(query.result, store);
              else result = query.result;
            } catch (error) {
              fail(error);
            }
          };
          query.onerror = () => fail(query.error ?? new Error('Falha ao acessar as opções em cache.'));
          tx.oncomplete = () => done(result);
          tx.onerror = () => fail(tx.error ?? new Error('Falha na transação de opções.'));
          tx.onabort = () => fail(tx.error ?? new DOMException('Transação de opções cancelada.', 'AbortError'));
        });
      resolve({
        async get(key) {
          return (await run('readonly', store => store.get(key))) ?? null;
        },
        async set(key, value) {
          await run('readwrite', store => store.put(value, key));
        },
        async delete(key, match) {
          await run(
            'readwrite',
            store => (match ? store.get(key) : store.delete(key)),
            match &&
              ((value, store) => {
                if (match(value)) store.delete(key);
              })
          );
        },
        async prune(expired) {
          await run(
            'readwrite',
            store => store.openCursor(),
            cursor => {
              if (!cursor) return;
              if (expired(cursor.value)) cursor.delete();
              cursor.continue();
            }
          );
        },
        close() {
          db.close();
        }
      });
    };
    request.onerror = unavailable;
    request.onblocked = unavailable;
  });
}
