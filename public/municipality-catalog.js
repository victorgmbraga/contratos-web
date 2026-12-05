// Relação oficial de municípios do IBGE, usada nos filtros de município em vez das sugestões do
// PNCP: o PNCP só sugere a partir de três caracteres, e estes filtros usam o código IBGE.
// A relação é um asset com hash (cache longo e Service Worker), baixada só quando um filtro de
// município é usado; a busca local fica em municipality-search.js.
import { parseMunicipalityCatalog, searchMunicipalities } from './municipality-search.js';

/** Filtros cujo identificador é o código IBGE do município. */
export const MUNICIPALITY_FIELDS = ['municipios', 'municipios_fornecedor'];

/** @typedef {import('./municipality-search.js').Municipality} Municipality */

/**
 * Carrega a relação uma única vez por página; uma falha permite tentar de novo.
 * @param {() => Promise<unknown>} loadData
 */
export function createMunicipalityCatalog(loadData) {
  /** @type {Promise<Municipality[]> | null} */
  let pending = null;
  /** @type {Map<string, Municipality> | null} */
  let byId = null;
  /** @type {Municipality[] | null} */
  let list = null;
  return {
    load() {
      pending ??= Promise.resolve()
        .then(loadData)
        .then(data => {
          const items = parseMunicipalityCatalog(data);
          list = items;
          byId = new Map(items.map(item => [item.id, item]));
          return items;
        })
        .catch(error => {
          pending = null;
          throw error;
        });
      return pending;
    },
    /** Lista já carregada, ou null. */
    get list() {
      return list;
    },
    /** @param {string} id */
    get(id) {
      return byId?.get(id);
    },
    /**
     * Busca na relação já carregada (ver searchMunicipalities).
     * @param {string} query
     * @param {{ ufs?: string[], limit?: number }} [options]
     */
    search(query, options) {
      return list ? searchMunicipalities(list, query, options) : { total: 0, items: [] };
    }
  };
}

/** Busca na relação carregada pelo navegador, a partir do arquivo publicado com a aplicação. */
export function fetchMunicipalityCatalog(fetcher = globalThis.fetch, timeoutMs = 15000) {
  return async () => {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetcher(new URL('./municipios-ibge.json', import.meta.url), { signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Não foi possível carregar a relação de municípios.');
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        response.body?.cancel(signal.reason).catch(() => {});
        reject(signal.reason);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve()
        .then(() => response.json())
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', onAbort));
    });
  };
}
