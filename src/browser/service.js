import { PROTOCOL_VERSION } from './protocol.js';

/** @param {any} config Configuração pública, promessa ou função que a resolve. */
export function createWorkerService(
  config,
  {
    workerFactory = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
    startupTimeout = 15000
  } = {}
) {
  let worker,
    ready,
    configPromise = null,
    configAbort = null,
    failed = false,
    disposed = false,
    serial = 0,
    abortStartup = null;
  const pending = new Map();
  const cancelled = () => new DOMException('Operação cancelada.', 'AbortError');
  const unavailableError = () =>
    Object.assign(new Error('O serviço de navegador foi interrompido. Tente novamente.'), {
      code: 'WORKER_UNAVAILABLE',
      retryable: true
    });
  function loadConfig() {
    if (typeof config !== 'function') return Promise.resolve(config);
    if (!configPromise) {
      const abort = (configAbort = new AbortController());
      const pendingConfig = Promise.resolve()
        .then(() => config({ signal: abort.signal }))
        .then(value => {
          if (configAbort === abort) configAbort = null;
          return value;
        });
      configPromise = pendingConfig;
      pendingConfig.catch(() => {
        if (configPromise === pendingConfig) configPromise = configAbort = null;
      });
    }
    return configPromise;
  }
  function failure(error) {
    failed = true;
    worker?.terminate();
    if (configAbort) {
      const abort = configAbort;
      configPromise = configAbort = null;
      abort.abort();
    }
    // Encerra também uma inicialização que ainda aguarda a configuração.
    abortStartup?.(error);
    abortStartup = null;
    for (const task of pending.values()) {
      task.cleanup();
      task.reject(error);
    }
    pending.clear();
  }
  function send(message, options = {}) {
    const id = String(++serial);
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        try {
          worker.postMessage({ type: 'cancel', id });
        } catch {
        } finally {
          reject(cancelled());
        }
      };
      const cleanup = () => options.signal?.removeEventListener('abort', abort);
      if (options.signal?.aborted) {
        reject(cancelled());
        return;
      }
      pending.set(id, { resolve, reject, cleanup, onProgress: options.onProgress });
      options.signal?.addEventListener('abort', abort, { once: true });
      try {
        worker.postMessage({ ...message, id });
      } catch (error) {
        pending.delete(id);
        cleanup();
        reject(error);
      }
    });
  }
  function start() {
    failed = false;
    let instance;
    try {
      instance = workerFactory();
    } catch (error) {
      failed = true;
      ready = Promise.reject(error);
      ready.catch(() => {});
      return;
    }
    worker = instance;
    instance.addEventListener('message', ({ data }) => {
      if (worker !== instance) return;
      const task = pending.get(data.id);
      if (!task) return;
      if (data.progress) {
        task.onProgress?.(data.progress);
        return;
      }
      pending.delete(data.id);
      task.cleanup();
      if (data.error) {
        const error = Object.assign(new Error(data.error.message), data.error);
        task.reject(error);
      } else task.resolve(data.result);
    });
    const unavailable = event => {
      if (worker !== instance) return;
      event.preventDefault?.();
      failure(unavailableError());
    };
    instance.addEventListener('error', unavailable);
    instance.addEventListener('messageerror', unavailable);
    const startupFailed = new Promise((_resolve, reject) => {
      abortStartup = reject;
    });
    const timer = setTimeout(
      () =>
        failure(Object.assign(new Error('Tempo de inicialização do navegador esgotado.'), { code: 'WORKER_TIMEOUT' })),
      startupTimeout
    );
    // O Worker começa a carregar imediatamente; a configuração pode chegar depois (promessa).
    // O prazo de inicialização e falhas do Worker também valem durante a espera pela configuração.
    ready = Promise.race([loadConfig(), startupFailed])
      .then(value => {
        if (worker !== instance || failed) throw unavailableError();
        return send({ type: 'init', config: value, version: PROTOCOL_VERSION });
      })
      .then(result => {
        if (result.version !== PROTOCOL_VERSION) throw new Error('Versão do Worker incompatível.');
      })
      .catch(error => {
        if (worker === instance) failure(error);
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        if (worker === instance) abortStartup = null;
      });
    ready.catch(() => {});
  }
  start();
  return {
    async call(method, payload = {}, options = {}) {
      if (disposed) throw new DOMException('Aplicação encerrada.', 'AbortError');
      if (options.signal?.aborted) throw cancelled();
      if (failed) start();
      const currentReady = ready,
        currentWorker = worker;
      if (options.signal) {
        let abort;
        await new Promise((resolve, reject) => {
          abort = () => reject(cancelled());
          options.signal.addEventListener('abort', abort, { once: true });
          currentReady.then(resolve, reject);
        }).finally(() => options.signal.removeEventListener('abort', abort));
      } else {
        await currentReady;
      }
      if (disposed) throw new DOMException('Aplicação encerrada.', 'AbortError');
      if (options.signal?.aborted) throw cancelled();
      if (failed || worker !== currentWorker) throw unavailableError();
      return send({ method, payload }, options);
    },
    close() {
      disposed = true;
      failure(new DOMException('Aplicação encerrada.', 'AbortError'));
    }
  };
}
