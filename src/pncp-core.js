import { parseExactJson as parse, isExactJsonNumber } from './exact-json.js';
import { AppError, assert, fail } from './errors.js';
import {
  unpadSequence,
  scalarText,
  itemSituation,
  decimalText,
  isPlainObject,
  documentPortalLink,
  secretZero
} from './adapter.js';
import { domainAliases, catalogDomains, referenceDomains, partialDomains } from './filter-domains.js';
import { relatedResources, projectRelated } from './related.js';
import {
  resourcesFor,
  nativeDocumentPath,
  projectDocument,
  projectIrpItem,
  recordFields,
  controlLink
} from './document-details.js';

import { planDetails, planRow } from './pca.js';
import { delay } from './operation.js';
import { itemNumberKey } from './validation.js';
export { delay, operation } from './operation.js';
export const UNPAGED_CACHE_TTL = 30_000;
export const UNPAGED_CACHE_MAX_BYTES = 10 * 1024 * 1024;
const MAX_RETRY_AFTER_MS = 300_000;
const childSequenceFields = {
  termos: 'sequencialTermoContrato',
  empenhos: 'sequencialEmpenho',
  instrumentocobranca: 'sequencialInstrumentoCobranca'
};
const countedResources = ['arquivos', 'historico', 'termos', 'unidades', 'itens'];
const isContractHistory = (document, resource) => document.type === 'contrato' && resource === 'historico';
function checkResource(document, resource) {
  assert(resourcesFor(document)?.includes(resource), 'NOT_FOUND', 'Listagem não disponível para este documento.', 404);
}
function listingPath(document, resource, base, count = false) {
  const path = nativeDocumentPath(document, base);
  if (resource === 'unidades') return path + (count ? '/quantidade' : '/consolidado/unidades');
  if (resource === 'categorias') return path + '/valorescategoriaitem';
  return path + '/' + resource + (count ? '/quantidade' : '');
}
function checkSequence(record, field, expected) {
  assert(
    record == null || !Object.hasOwn(record, field) || itemNumberKey(record[field]) === expected,
    'INVALID_UPSTREAM',
    'Sequencial inválido ou divergente na resposta do PNCP.',
    502,
    { field }
  );
}

export function serializeSearch(query, page, size) {
  const params = new URLSearchParams({
    tipos_documento: query.document_type,
    status: query.status,
    ordenacao: query.order,
    pagina: String(page),
    tam_pagina: String(size)
  });
  if (query.q !== '') params.set('q', query.q);
  for (const [key, value] of Object.entries(query.pncp_filters))
    params.set(key, Array.isArray(value) ? value.join('|') : String(value));
  return params;
}
function integer(value, name) {
  const text = scalarText(value);
  assert(
    text !== null && /^\d+$/.test(text) && Number.isSafeInteger(Number(text)),
    'INVALID_UPSTREAM',
    `${name} inválido na resposta PNCP.`,
    502
  );
  return Number(text);
}
export function normalizeOptions(value, domain = null) {
  const list = Array.isArray(value) ? value : value?.items;
  if (!Array.isArray(list)) return [];
  return list
    .map(option => {
      if (isPlainObject(option)) {
        const id = scalarText(domain === 'anos' ? (option.ano ?? option.id) : option.id);
        return {
          id,
          label:
            scalarText(option.nome ?? option.name ?? option.label ?? option.text ?? option.descricao ?? option.title) ??
            id
        };
      }
      const s = scalarText(option);
      return s === null ? null : { id: s, label: s };
    })
    .filter(option => option && option.id !== null && option.id !== '');
}
export function normalizeCatalog(value) {
  assert(Array.isArray(value), 'INVALID_UPSTREAM', 'Catálogo PNCP não retornou uma lista.', 502);
  return value.map(option => {
    assert(isPlainObject(option), 'INVALID_UPSTREAM', 'Opção de catálogo PNCP inválida.', 502);
    const id = scalarText(option.id),
      label = scalarText(option.nome);
    assert(
      id && label && (option.statusAtivo === undefined || typeof option.statusAtivo === 'boolean'),
      'INVALID_UPSTREAM',
      'Identidade, nome ou estado da opção PNCP inválido.',
      502
    );
    return { id, label, ...(option.statusAtivo === undefined ? {} : { active: option.statusAtivo }) };
  });
}
// Um item de registro de preços tem um resultado por fornecedor classificado; o limite só barra
// respostas anômalas.
export const MAX_ITEM_RESULTS = 500;
const resultText = (record, field) => {
  const value = record[field];
  assert(
    value == null || typeof value === 'string' || typeof value === 'number' || isExactJsonNumber(value),
    'INVALID_UPSTREAM',
    `Campo ${field} do resultado com tipo incompatível no PNCP.`,
    502,
    { field }
  );
  const text = scalarText(value)?.trim();
  return text ? text : null;
};
const resultName = (record, field) => {
  const value = record[field];
  if (isPlainObject(value)) return resultText(value, 'nome');
  return resultText(record, field);
};
/** Resultado homologado de um item: valores decimais como texto exato, sem conversão. */
export function projectItemResult(record) {
  const text = field => resultText(record, field),
    decimal = field => decimalText(record[field]);
  return {
    sequencial: text('sequencialResultado'),
    situacao: text('situacaoCompraItemResultadoNome'),
    fornecedor: text('nomeRazaoSocialFornecedor'),
    fornecedor_ni: text('niFornecedor'),
    tipo_pessoa: text('tipoPessoa'),
    porte: text('porteFornecedorNome'),
    ordem_classificacao_srp: text('ordemClassificacaoSrp'),
    quantidade_homologada: decimal('quantidadeHomologada'),
    valor_unitario_homologado: decimal('valorUnitarioHomologado'),
    valor_total_homologado: decimal('valorTotalHomologado'),
    percentual_desconto: decimal('percentualDesconto'),
    moeda_estrangeira: resultName(record, 'moedaEstrangeira'),
    valor_nominal_moeda_estrangeira: decimal('valorNominalMoedaEstrangeira'),
    data_resultado: text('dataResultado'),
    data_cancelamento: text('dataCancelamento'),
    motivo_cancelamento: text('motivoCancelamento')
  };
}
export class PncpClient {
  /**
   * @param {any} config
   * @param {{fetcher: (url: string, init?: RequestInit) => Promise<Response>, logger?: (entry: Record<string, any>) => void, fetchOptions?: RequestInit}} options
   */
  constructor(config, { fetcher, logger = () => {}, fetchOptions = {} }) {
    assert(typeof fetcher === 'function', 'INVALID_CONFIG', 'Transporte PNCP não configurado.');
    this.config = config;
    this.logger = logger;
    this.active = 0;
    this.queue = [];
    this.nextSlot = 0;
    this.slotTimer = null;
    this.lastCall = null;
    this.fetcher = fetcher;
    this.fetchOptions = fetchOptions;
    this.unpagedCache = new Map();
  }
  async acquire(signal, priority = 'foreground', start = null) {
    if (signal.aborted) throw signal.reason;
    const rateLimited = Boolean(start);
    const run = now => {
      if (!start) {
        this.active++;
        return undefined;
      }
      return start(now, () => {
        this.active++;
        this.nextSlot = now + 1000 / this.config.PNCP_REQUESTS_PER_SECOND;
      });
    };
    const now = Date.now();
    if (
      !this.queue.length &&
      this.active < this.config.PNCP_MAX_CONCURRENT_REQUESTS &&
      (!rateLimited || now >= this.nextSlot)
    )
      return run(now);
    return new Promise((resolve, reject) => {
      const waiter = {
        priority,
        rateLimited,
        admit: at => {
          signal.removeEventListener('abort', abort);
          try {
            resolve(run(at));
          } catch (error) {
            reject(error);
          }
        }
      };
      const abort = () => {
        this.queue = this.queue.filter(w => w !== waiter);
        if (!this.queue.length && this.slotTimer) {
          clearTimeout(this.slotTimer);
          this.slotTimer = null;
        } else this.dispatch();
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      this.queue.push(waiter);
      this.dispatch();
    });
  }
  dispatch() {
    while (this.queue.length && this.active < this.config.PNCP_MAX_CONCURRENT_REQUESTS) {
      // Foreground work preempts background prefetches; FIFO within each class.
      let index = this.queue.findIndex(waiter => waiter.priority === 'foreground');
      if (index < 0) index = 0;
      const next = this.queue[index],
        now = Date.now(),
        wait = next.rateLimited ? this.nextSlot - now : 0;
      if (wait > 0) {
        if (!this.slotTimer) {
          this.slotTimer = setTimeout(() => {
            this.slotTimer = null;
            this.dispatch();
          }, wait);
        }
        return;
      }
      this.queue.splice(index, 1);
      next.admit(now);
    }
  }
  release() {
    this.active--;
    this.dispatch();
  }
  async readBody(response, op, signal = op.signal) {
    const reader = response.body?.getReader();
    if (!reader) return '';
    const decoder = new TextDecoder('utf-8', { fatal: true }),
      chunks = [];
    const decode = (value, stream) => {
      try {
        return decoder.decode(value, { stream });
      } catch {
        fail('INVALID_UPSTREAM', 'PNCP retornou JSON inválido.', 502);
      }
    };
    const abort = () => {
      reader.cancel(signal.reason).catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      for (;;) {
        op.check();
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        op.check();
        signal.throwIfAborted();
        if (done) break;
        op.budget?.consumeBytes(value.byteLength);
        op.bytes += value.byteLength;
        assert(
          op.bytes <= this.config.PNCP_MAX_OPERATION_BYTES,
          'OPERATION_BYTES_LIMIT',
          'Limite de volume da operação excedido. Delimite a pesquisa.',
          422
        );
        chunks.push(decode(value, true));
      }
      chunks.push(decode(undefined, false));
      return chunks.join('');
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
      reader.releaseLock();
    }
  }
  /** @returns {Promise<any>} */
  async get(url, op, allowNoContent = false, readTimeout = this.config.PNCP_READ_TIMEOUT_SECONDS) {
    const origin = new URL(url).origin;
    const reserve = () => {
      op.check();
      assert(
        ++op.requests <= this.config.PNCP_MAX_REQUESTS_PER_OPERATION,
        'REQUEST_BUDGET',
        'Limite de chamadas da operação excedido.',
        422
      );
      op.budget?.reserveRequest();
    };
    const send = (target, signal) =>
      this.fetcher(target, {
        ...this.fetchOptions,
        signal,
        redirect: this.fetchOptions.redirect ?? 'manual',
        headers: { Accept: 'application/json', ...this.fetchOptions.headers }
      });
    for (let attempt = 0; attempt <= this.config.PNCP_MAX_RETRIES; attempt++) {
      op.check();
      let retryDelay = 0;
      const initial = await this.acquire(op.signal, op.priority, (now, commit) => {
        reserve();
        const signal = AbortSignal.any([op.signal, AbortSignal.timeout(readTimeout * 1000)]);
        commit();
        let response;
        try {
          response = Promise.resolve(send(url, signal));
        } catch (error) {
          response = Promise.reject(error);
        }
        response.catch(() => {});
        return { signal, started: now, response };
      });
      const { signal, started } = initial;
      let status = null;
      try {
        let current = url;
        let response;
        for (let redirects = 0; redirects <= 3; redirects++) {
          if (redirects > 0) {
            reserve();
            response = await send(current, signal);
          } else response = await initial.response;
          if (response.type === 'opaque' || response.type === 'opaqueredirect' || response.status === 0) {
            await response.body?.cancel();
            fail(
              'PNCP_TRANSPORT_ERROR',
              'A resposta do PNCP não pôde ser lida pelo navegador.',
              503,
              { origin: 'pncp' },
              true
            );
          }
          status = response.status;
          if (![301, 302, 303, 307, 308].includes(status)) break;
          await response.body?.cancel();
          const location = response.headers.get('location')?.trim();
          let next = null;
          if (location)
            try {
              next = new URL(location, current);
            } catch {}
          assert(
            next &&
              next.origin === origin &&
              next.protocol === 'https:' &&
              !next.username &&
              !next.password &&
              redirects < 3,
            'UNSAFE_REDIRECT',
            'Redirecionamento PNCP para origem não autorizada.',
            502
          );
          current = next.href;
        }
        if ([429, 502, 503, 504].includes(status)) {
          const after = response.headers.get('retry-after')?.trim();
          const seconds =
            after && /^\d+(?:\.\d+)?$/.test(after)
              ? Number(after) * 1000
              : after
                ? Math.max(0, Date.parse(after) - Date.now())
                : 0;
          const bounded = Number.isFinite(seconds) ? Math.min(seconds, MAX_RETRY_AFTER_MS) : 0;
          retryDelay = Math.max(bounded, 500 * 2 ** attempt + Math.random() * 200);
          if (status === 429) {
            this.nextSlot = Math.max(this.nextSlot, Date.now() + retryDelay);
            if (this.slotTimer) {
              clearTimeout(this.slotTimer);
              this.slotTimer = null;
              this.dispatch();
            }
          }
          await response.body?.cancel();
          if (attempt === this.config.PNCP_MAX_RETRIES)
            fail(
              'PNCP_UNAVAILABLE',
              'PNCP indisponível ou limitando requisições. Tente novamente.',
              503,
              { origin: 'pncp', upstream_status: status, retry_after_seconds: Math.ceil(retryDelay / 1000) },
              true
            );
        } else {
          if (status === 204) {
            if (allowNoContent) return null;
            fail('INVALID_UPSTREAM', 'Resposta PNCP retornou 204 sem conteúdo; não foi interpretada como vazia.', 502);
          }
          if (status < 200 || status >= 300) {
            await response.body?.cancel();
            fail('PNCP_HTTP_ERROR', `PNCP retornou HTTP ${status}.`, 502, { upstream_status: status, origin: 'pncp' });
          }
          if (!(response.headers.get('content-type') || '').toLowerCase().includes('json')) {
            await response.body?.cancel();
            fail('INVALID_UPSTREAM', 'PNCP retornou conteúdo diferente de JSON.', 502);
          }
          const body = await this.readBody(response, op, signal);
          let result;
          try {
            result = parse(body, { maxDepth: 64 });
          } catch {
            fail('INVALID_UPSTREAM', 'PNCP retornou JSON inválido.', 502);
          }
          op.check();
          assert(result !== null, 'INVALID_UPSTREAM', 'PNCP retornou JSON nulo.', 502);
          return result;
        }
      } catch (error) {
        if (op.signal.aborted) throw op.signal.reason;
        if (error instanceof AppError) throw error;
        if (attempt < this.config.PNCP_MAX_RETRIES) {
          retryDelay = 500 * 2 ** attempt + Math.random() * 200;
        } else {
          const timeout =
            error.name === 'TimeoutError' ||
            (typeof error.cause?.code === 'string' && error.cause.code.includes('TIMEOUT'));
          fail(
            timeout ? 'PNCP_TIMEOUT' : 'PNCP_TRANSPORT_ERROR',
            'Não foi possível concluir a chamada ao PNCP.',
            timeout ? 504 : 503,
            { origin: 'pncp' },
            true
          );
        }
      } finally {
        this.release();
        this.lastCall = {
          at: new Date().toISOString(),
          status,
          elapsed_ms: Date.now() - started,
          endpoint: new URL(url).pathname
        };
        this.logger({ event: 'upstream', request_id: op.id, ...this.lastCall, attempt });
      }
      if (retryDelay) await delay(retryDelay, op.signal);
    }
  }
  async search(query, page, size, op) {
    const result = await this.get(`${this.config.PNCP_SEARCH_BASE_URL}?${serializeSearch(query, page, size)}`, op);
    assert(
      isPlainObject(result) && Array.isArray(result.items) && result.items.every(isPlainObject),
      'INVALID_UPSTREAM',
      'Resposta da busca PNCP não contém items válidos.',
      502
    );
    const total = integer(result.total, 'total');
    assert(
      result.items.length <= size,
      'INVALID_UPSTREAM',
      'Busca PNCP retornou mais documentos do que o tamanho solicitado.',
      502,
      { requested_size: size, received_size: result.items.length }
    );
    // doc_type is search-index metadata (e.g. "_doc"), not the business type.
    assert(
      result.items.every(v => v.document_type === query.document_type),
      'INVALID_UPSTREAM',
      'Busca PNCP retornou document_type incompatível com o tipo solicitado.',
      502,
      {
        field: 'document_type',
        expected_document_type: query.document_type,
        received_document_types: [...new Set(result.items.map(v => scalarText(v.document_type)))].slice(0, 20)
      }
    );
    return { items: result.items, total };
  }
  async domains(type, normatives, op, field = null) {
    if (Object.hasOwn(referenceDomains, field))
      return {
        filters: { [field]: referenceDomains[field].map(o => ({ ...o })) },
        warnings: [],
        partial_domains: [],
        domain_source: 'reference'
      };
    if (Object.hasOwn(catalogDomains, field)) {
      const result = await this.get(`${this.config.PNCP_DETAIL_BASE_URL}/${catalogDomains[field]}`, op);
      const domain = domainAliases[field] || field;
      return { filters: { [domain]: normalizeCatalog(result) }, warnings: [], partial_domains: [] };
    }
    const params = new URLSearchParams({ tipos_documento: type });
    if (normatives) params.set('normativos_base', normatives.join('|'));
    const result = await this.get(`${this.config.PNCP_SEARCH_BASE_URL}/filters?${params}`, op);
    assert(isPlainObject(result?.filters), 'INVALID_UPSTREAM', 'PNCP não retornou o objeto filters.', 502);
    const filters = Object.fromEntries(Object.entries(result.filters).map(([k, v]) => [k, normalizeOptions(v, k)]));
    return { filters, warnings: [], partial_domains: partialDomains };
  }
  async suggest(type, field, q, size, op) {
    const params = new URLSearchParams({ tipos_documento: type, campo: field, q, tam_pagina: String(size) });
    const result = await this.get(`${this.config.PNCP_SEARCH_BASE_URL}/suggest?${params}`, op);
    assert(Array.isArray(result?.items), 'INVALID_UPSTREAM', 'PNCP não retornou sugestões válidas.', 502);
    return { items: normalizeOptions(result.items, field).slice(0, size) };
  }
  async itemQuantity(purchase, op) {
    const result = await this.get(
      `${this.config.PNCP_DETAIL_BASE_URL}/orgaos/${purchase.cnpj}/compras/${purchase.ano}/${purchase.sequencial}/itens/quantidade`,
      op
    );
    return integer(result, 'Quantidade de itens');
  }
  async itemPage(purchase, page, size, op) {
    const params = new URLSearchParams({ pagina: String(page), tamanhoPagina: String(size) });
    const result = await this.get(
      `${this.config.PNCP_DETAIL_BASE_URL}/orgaos/${purchase.cnpj}/compras/${purchase.ano}/${purchase.sequencial}/itens?${params}`,
      op,
      true
    );
    assert(
      result === null || (Array.isArray(result) && result.every(isPlainObject)),
      'INVALID_UPSTREAM',
      'Serviço de itens retornou formato inesperado.',
      502
    );
    const items = result || [];
    op.itemCount += items.length;
    assert(
      op.itemCount <= this.config.PNCP_MAX_DETAIL_ITEMS,
      'DETAIL_ITEM_LIMIT',
      'Limite de itens da operação excedido.',
      422
    );
    for (const item of items) {
      itemSituation(item);
      for (const field of ['materialOuServico', 'descricao', 'situacaoCompraItemNome'])
        assert(
          item[field] == null || typeof item[field] === 'string',
          'INVALID_UPSTREAM',
          `Campo ${field} com tipo incompatível no PNCP.`,
          502,
          { field }
        );
      assert(
        item.catalogo == null || isPlainObject(item.catalogo),
        'INVALID_UPSTREAM',
        'Catálogo do item com tipo incompatível no PNCP.',
        502
      );
      // A interface e a exportação só consultam resultados quando o indicador é o booleano true.
      assert(
        item.temResultado == null || typeof item.temResultado === 'boolean',
        'INVALID_UPSTREAM',
        'Campo temResultado com tipo incompatível no PNCP.',
        502,
        { field: 'temResultado' }
      );
    }
    return items;
  }
  // Resultados (valores homologados) de um item; o PNCP devolve a lista inteira, sem paginação,
  // e 204 para item sem resultado.
  async itemResults(purchase, item, op) {
    const result = await this.get(
      `${this.config.PNCP_DETAIL_BASE_URL}/orgaos/${purchase.cnpj}/compras/${purchase.ano}/${purchase.sequencial}/itens/${item}/resultados`,
      op,
      true
    );
    assert(
      result === null || (Array.isArray(result) && result.length <= MAX_ITEM_RESULTS && result.every(isPlainObject)),
      'INVALID_UPSTREAM',
      'Serviço de resultados do item retornou formato inesperado.',
      502
    );
    const sequences = new Set();
    return (result || []).map(record => {
      checkSequence(record, 'numeroItem', String(item));
      const projected = projectItemResult(record);
      if (Object.hasOwn(record, 'sequencialResultado') && record.sequencialResultado != null) {
        const sequence = itemNumberKey(projected.sequencial);
        assert(
          sequence && !sequences.has(sequence),
          'INVALID_UPSTREAM',
          sequence ? 'Resultado homologado duplicado.' : 'Sequencial de resultado inválido.',
          502,
          { field: 'sequencialResultado' }
        );
        sequences.add(sequence);
      }
      return projected;
    });
  }
  async relatedPage(purchase, resource, page, size, op) {
    assert(relatedResources.includes(resource), 'NOT_FOUND', 'Listagem não encontrada.', 404);
    const base = `${this.config.PNCP_DETAIL_BASE_URL}/orgaos/${purchase.cnpj}`;
    const path =
      resource === 'contratos'
        ? `${base}/contratos/contratacao/${purchase.ano}/${purchase.sequencial}`
        : `${base}/compras/${purchase.ano}/${purchase.sequencial}/${resource}`;
    const counted = countedResources.includes(resource);
    let total = counted ? integer(await this.get(`${path}/quantidade`, op), 'Quantidade de registros') : null;
    if (counted)
      assert(page <= Math.max(1, Math.ceil(total / size)), 'PAGE_OUT_OF_RANGE', 'Página além da listagem atual.', 422, {
        last_page: Math.max(1, Math.ceil(total / size))
      });
    const params = new URLSearchParams({ pagina: String(page), tamanhoPagina: String(size) });
    let result;
    try {
      result = total === 0 ? [] : await this.get(`${path}?${params}`, op, true);
    } catch (error) {
      if (
        resource !== 'contratos' ||
        !(error instanceof AppError) ||
        error.code !== 'PNCP_HTTP_ERROR' ||
        error.details.upstream_status !== 404
      )
        throw error;
      result = null;
    }
    const data = counted ? result || [] : result === null ? [] : result?.data;
    if (!counted) total = result === null ? 0 : integer(result?.totalRegistros, 'Total de registros');
    assert(
      Array.isArray(data) && data.every(isPlainObject),
      'INVALID_UPSTREAM',
      'Listagem PNCP retornou formato inesperado.',
      502
    );
    op.itemCount += data.length;
    assert(
      op.itemCount <= this.config.PNCP_MAX_DETAIL_ITEMS,
      'DETAIL_ITEM_LIMIT',
      'Limite de registros da operação excedido.',
      422
    );
    const pages = Math.max(1, Math.ceil(total / size));
    assert(page <= pages, 'PAGE_OUT_OF_RANGE', 'Página além da listagem atual.', 422, { last_page: pages });
    if (!counted && result !== null && result.numeroPagina != null)
      assert(
        integer(result.numeroPagina, 'Número da página') === page,
        'INVALID_UPSTREAM',
        'PNCP retornou outra página da listagem.',
        502
      );
    assert(
      data.length === Math.min(size, Math.max(0, total - (page - 1) * size)),
      'SOURCE_CHANGED',
      'A página não corresponde ao total informado pelo PNCP. Repita a consulta.',
      409,
      {},
      true
    );
    return {
      data: data.map(record => projectRelated(resource, record, purchase)),
      total,
      total_pages: pages,
      pagination_source: 'pncp'
    };
  }
  // O histórico de contratos usa uma sondagem própria porque sua contagem pode ser imprecisa.
  async relatedQuantity(document, resource, op) {
    checkResource(document, resource);
    if (!countedResources.includes(resource) || isContractHistory(document, resource)) return null;
    const path = listingPath(document, resource, this.config.PNCP_DETAIL_BASE_URL, true);
    const timeout =
      document.type === 'irp' && resource === 'historico' ? this.config.PNCP_IRP_HISTORY_TIMEOUT_SECONDS : undefined;
    return integer(await this.get(path, op, false, timeout), 'Quantidade de registros');
  }
  async document(document, op) {
    if (document.type === 'pcaorgao') {
      const path = nativeDocumentPath(document, this.config.PNCP_DETAIL_BASE_URL);
      return planDetails(document, await this.get(path + '/consolidado', op));
    }
    assert(
      ['edital', 'ata', 'contrato', 'irp'].includes(document.type),
      'NOT_FOUND',
      'Tipo de detalhe não disponível.',
      404
    );
    const base = document.type === 'edital' ? this.config.PNCP_CONSULTATION_BASE_URL : this.config.PNCP_DETAIL_BASE_URL;
    const record = await this.get(nativeDocumentPath(document, base), op);
    assert(
      isPlainObject(record) && controlLink(record.numeroControlePNCP) === documentPortalLink(document),
      'INVALID_UPSTREAM',
      'PNCP retornou detalhes de outro documento ou sem identidade válida.',
      502
    );
    if (document.type === 'irp') {
      checkSequence(record, 'sequencialIrp', unpadSequence(document.sequencial));
      assert(
        scalarText(record.anoIrp) === document.ano && record.orgaoEntidade?.cnpj === document.cnpj,
        'INVALID_UPSTREAM',
        'IRP de outro órgão ou exercício.',
        502
      );
    }
    // Compra totalmente sigilosa e sem resultado: o zero do valor estimado substitui o valor real.
    if (
      secretZero(
        scalarText(record.orcamentoSigilosoCodigo) === '3' && !record.existeResultado,
        record.valorTotalEstimado
      )
    )
      record.valorTotalEstimado = null;
    return projectDocument(document.type, record);
  }
  async documentRelatedPage(document, resource, page, size, op, paginationMode, unpagedCache = undefined) {
    checkResource(document, resource);
    if (document.type === 'edital') return this.relatedPage(document, resource, page, size, op);
    const path = listingPath(document, resource, this.config.PNCP_DETAIL_BASE_URL);
    const counted = countedResources.includes(resource),
      unpaged = resource === 'instrumentocobranca' || resource === 'categorias',
      contractHistory = isContractHistory(document, resource);
    const irpHistory = document.type === 'irp' && resource === 'historico';
    const params = new URLSearchParams({ pagina: String(page), tamanhoPagina: String(size) });
    let total = null,
      result;
    if (irpHistory) {
      // As duas rotas de histórico de IRP podem demorar mais de 40 s cada.
      try {
        [total, result] = await Promise.all([
          this.relatedQuantity(document, resource, op),
          this.get(`${path}?${params}`, op, true, this.config.PNCP_IRP_HISTORY_TIMEOUT_SECONDS)
        ]);
      } catch (error) {
        op.cancel(error);
        throw error;
      }
    } else if (counted && paginationMode !== 'until_empty') {
      total = integer(
        await this.get(listingPath(document, resource, this.config.PNCP_DETAIL_BASE_URL, true), op),
        'Quantidade de registros'
      );
    }
    if (counted && !contractHistory)
      assert(page <= Math.max(1, Math.ceil(total / size)), 'PAGE_OUT_OF_RANGE', 'Página além da listagem atual.', 422, {
        last_page: Math.max(1, Math.ceil(total / size))
      });
    const cache = unpagedCache ?? this.unpagedCache;
    const purge = () => {
      const now = Date.now();
      for (const [key, item] of cache) if (now - item.at >= UNPAGED_CACHE_TTL) cache.delete(key);
    };
    if (unpaged && !unpagedCache) purge();
    const cached = unpaged ? cache.get(path) : undefined;
    const bytesBefore = op.bytes;
    // Contract history counts can underreport even zero; always inspect the requested page.
    if (!cached && !irpHistory) {
      try {
        result = total === 0 && !contractHistory ? [] : await this.get(unpaged ? path : `${path}?${params}`, op, true);
      } catch (error) {
        if (
          document.type !== 'contrato' ||
          !['empenhos', 'instrumentocobranca'].includes(resource) ||
          !(error instanceof AppError) ||
          error.code !== 'PNCP_HTTP_ERROR' ||
          error.details.upstream_status !== 404
        )
          throw error;
        result = null;
      }
    }
    const records = cached ? cached.data : result === null ? [] : counted || unpaged ? result : result?.data;
    assert(
      Array.isArray(records) && records.every(isPlainObject),
      'INVALID_UPSTREAM',
      'Listagem PNCP retornou formato inesperado.',
      502
    );
    if (!counted)
      total = unpaged ? records.length : result === null ? 0 : integer(result?.totalRegistros, 'Total de registros');
    assert(
      !contractHistory || records.length <= size,
      'INVALID_UPSTREAM',
      'Histórico PNCP retornou mais registros que o tamanho solicitado.',
      502
    );
    const pages = total === null ? null : Math.max(1, Math.ceil(total / size));
    if (!counted && !unpaged && result !== null && result.numeroPagina != null)
      assert(
        integer(result.numeroPagina, 'Número da página') === page,
        'INVALID_UPSTREAM',
        'PNCP retornou outra página da listagem.',
        502
      );
    // A lista não paginada é contabilizada integralmente quando baixada.
    if (!cached) op.itemCount += records.length;
    assert(
      Math.max(records.length, op.itemCount) <= this.config.PNCP_MAX_DETAIL_ITEMS,
      'DETAIL_ITEM_LIMIT',
      'Limite de registros da operação excedido.',
      422
    );
    const data = unpaged ? records.slice((page - 1) * size, page * size) : records;
    const matches = total !== null && data.length === Math.min(size, Math.max(0, total - (page - 1) * size));
    const unknownTotal = contractHistory && (paginationMode === 'until_empty' || page > pages || !matches);
    if (!unknownTotal) {
      assert(page <= pages, 'PAGE_OUT_OF_RANGE', 'Página além da listagem atual.', 422, { last_page: pages });
      assert(
        matches,
        'SOURCE_CHANGED',
        'A página não corresponde ao total informado pelo PNCP. Repita a consulta.',
        409,
        {},
        true
      );
    }
    let projected;
    try {
      projected = data.map(record => {
        if (document.type === 'irp' && resource === 'itens') return projectIrpItem(record);
        if (document.type === 'pcaorgao') return planRow(document, resource, record);
        if (resource === 'partesenvolvidas') return { fields: recordFields(resource, record) };
        if (Object.hasOwn(childSequenceFields, resource)) {
          const sequence = scalarText(record[childSequenceFields[resource]]);
          return {
            fields: recordFields(resource, record),
            sequencial: /^\d+$/.test(sequence || '') && BigInt(sequence) > 0n ? sequence : null
          };
        }
        return projectRelated(resource, record, document);
      });
    } catch (error) {
      if (cached) cache.delete(path);
      throw error;
    }
    op.check();
    if (unpaged && !cached) {
      const bytes = op.bytes - bytesBefore;
      if (unpagedCache) cache.set(path, { at: Date.now(), data: records, bytes });
      else {
        purge();
        const limit = Math.min(UNPAGED_CACHE_MAX_BYTES, this.config.PNCP_MAX_OPERATION_BYTES);
        if (!cache.has(path) && bytes <= limit) {
          cache.set(path, { at: Date.now(), data: records, bytes });
          let totalBytes = 0;
          for (const item of cache.values()) totalBytes += item.bytes;
          while (cache.size > 20 || totalBytes > limit) {
            const [oldKey, oldItem] = cache.entries().next().value;
            cache.delete(oldKey);
            totalBytes -= oldItem.bytes;
          }
        }
      }
    }
    return {
      data: projected,
      total: unknownTotal ? null : total,
      total_pages: unknownTotal ? null : pages,
      pagination_source: unpaged ? 'local_slice' : 'pncp',
      ...(unknownTotal
        ? {
            pagination_mode: 'until_empty',
            has_more: data.length > 0,
            complete: data.length === 0,
            // Contagem lida nesta consulta e descartada por divergir da página.
            ...(total !== null ? { declared_total: total } : {})
          }
        : {})
    };
  }
  async contractChild(document, resource, sequence, op) {
    assert(
      document.type === 'contrato' &&
        Object.keys(childSequenceFields).includes(resource) &&
        typeof sequence === 'string' &&
        sequence.length <= 256 &&
        /^\d+$/.test(sequence) &&
        BigInt(sequence) > 0n,
      'NOT_FOUND',
      'Detalhe não encontrado.',
      404
    );
    const path = `${nativeDocumentPath(document, this.config.PNCP_DETAIL_BASE_URL)}/${resource}/${sequence}`;
    if (resource === 'termos') {
      let files;
      try {
        files = await this.get(`${path}/arquivos`, op, true);
      } catch (error) {
        // Termo sem documentos: o PNCP responde 404 na lista e 0 na quantidade.
        if (
          error?.code !== 'PNCP_HTTP_ERROR' ||
          error.details?.upstream_status !== 404 ||
          integer(await this.get(`${path}/arquivos/quantidade`, op), 'Quantidade de arquivos') !== 0
        )
          throw error;
        files = [];
      }
      assert(
        files === null || (Array.isArray(files) && files.every(isPlainObject)),
        'INVALID_UPSTREAM',
        'Arquivos do termo retornaram formato inesperado.',
        502
      );
      assert(
        (files?.length ?? 0) <= this.config.PNCP_MAX_DETAIL_ITEMS,
        'DETAIL_ITEM_LIMIT',
        'Limite de arquivos da operação excedido.',
        422
      );
      return { files: (files || []).map(record => projectRelated('arquivos', record, document)) };
    }
    const record = await this.get(path, op);
    checkSequence(record, childSequenceFields[resource], sequence.replace(/^0+/, ''));
    return { fields: recordFields(resource, record) };
  }
  async close() {}
}
