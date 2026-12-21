import { assert } from './errors.js';
import {
  validateQuery,
  validateDomains,
  validateSuggest,
  validateDocument,
  validateDetailPage,
  itemNumberKey
} from './validation.js';
import { projectCsvRow, projectSearchRow, plain, decimalText, secretZero } from './adapter.js';
import { operation, delay } from './operation.js';
import { csvWriter } from './csv.js';
import { createExportIdentityCheck } from './export-identity.js';
import { catalogDomains, referenceDomains } from './filter-domains.js';
import { columnsFor, filterCapabilities, documentNames } from './schema.js';

/** Aguarda a promessa compartilhada, mas rejeita assim que o sinal deste chamador for abortado. */
function untilAborted(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );
  });
}
export const DOMAIN_VALIDATION_TTL = 4 * 60 * 60 * 1000;
const ownerLimitCodes = new Set([
  'REQUEST_BUDGET',
  'OPERATION_BYTES_LIMIT',
  'OPERATION_TIMEOUT',
  'FULL_EXPORT_REQUEST_LIMIT',
  'FULL_EXPORT_RESPONSE_BYTES_LIMIT'
]);
const hasDomainIds = (options, ids) => ids.every(id => options.some(option => option.id === id));
/**
 * @param {import('../types/contracts.js').SearchResult} result
 * @param {number} rows
 * @param {'all' | 'page'} scope
 * @returns {import('../types/contracts.js').ExportMetadata}
 */
function exportMetadata({ data: _data, ...metadata }, rows, scope) {
  return { ...metadata, exported_rows: rows, export_scope: scope };
}
export class QueryService {
  constructor(config, client) {
    this.config = config;
    this.client = client;
    this.domainValidationCache = new Map();
  }
  /**
   * Domínios compartilhados entre a pré-carga da interface e a validação das consultas.
   * Guarda a promessa para que chamadas simultâneas reutilizem a mesma requisição.
   */
  async validatedDomains(type, normatives, op, field = null, required = []) {
    const ownField = field !== null && (Object.hasOwn(catalogDomains, field) || Object.hasOwn(referenceDomains, field));
    const key = ownField ? `field:${field}` : `search:${type}:${[...(normatives || [])].sort().join('|')}`;
    let refreshed = false;
    for (;;) {
      const now = Date.now(),
        cached = this.domainValidationCache.get(key);
      const entry =
        cached && now - cached.at < DOMAIN_VALIDATION_TTL
          ? cached
          : {
              at: now,
              signal: op.signal,
              promise: this.client.domains(type, normatives, op, ownField ? field : null),
              refreshing: refreshed
            };
      const refreshing = entry.refreshing;
      if (entry !== cached) {
        this.domainValidationCache.set(key, entry);
        if (this.domainValidationCache.size > 64)
          this.domainValidationCache.delete(this.domainValidationCache.keys().next().value);
        entry.promise.then(
          () => {
            entry.refreshing = false;
          },
          () => {
            if (this.domainValidationCache.get(key) === entry) this.domainValidationCache.delete(key);
          }
        );
      }
      try {
        // Quem reaproveita a requisição de outra operação continua respeitando o próprio cancelamento e prazo.
        const domains = await (entry === cached ? untilAborted(entry.promise, op.signal) : entry.promise);
        const missing = required.some(([domain]) => !domains.filters[domain]?.length);
        const refresh =
          entry === cached &&
          !refreshed &&
          !refreshing &&
          (missing ||
            required.some(([domain, ids]) => {
              const options = domains.filters[domain];
              return ids && options?.length && !hasDomainIds(options, ids);
            }));
        if (missing || refresh) {
          if (this.domainValidationCache.get(key) === entry) this.domainValidationCache.delete(key);
        }
        if (refresh) {
          refreshed = true;
          continue;
        }
        return domains;
      } catch (error) {
        // Quem esperava um domínio pode refazer a chamada se o dono foi cancelado ou atingiu um limite próprio.
        if (
          entry === cached &&
          !op.signal.aborted &&
          ((entry.signal.aborted && entry.signal.reason === error) ||
            error?.name === 'AbortError' ||
            error?.code === 'CANCELLED' ||
            ownerLimitCodes.has(error?.code))
        )
          continue;
        throw error;
      }
    }
  }
  async verifyDomains(query, op) {
    const short = filterCapabilities(this.config).filter(
      c => c.domain_kind === 'closed' && Object.hasOwn(query.pncp_filters, c.name)
    );
    if (!short.length) return;
    const requested = cap => {
      const value = query.pncp_filters[cap.name];
      return [cap.domain, cap.cardinality === 'single' ? [value] : value];
    };
    const required = short.filter(c => c.domain_source === 'search').map(requested);
    const search = required.length
      ? await this.validatedDomains(query.document_type, query.pncp_filters.normativos_base, op, null, required)
      : null;
    for (const cap of short) {
      const [domain, ids] = requested(cap),
        domains =
          cap.domain_source === 'search'
            ? search
            : await this.validatedDomains(query.document_type, null, op, cap.name, [[domain, ids]]);
      const options = domains.filters[domain];
      assert(options?.length, 'DOMAIN_UNAVAILABLE', `PNCP não forneceu o domínio necessário para ${cap.name}.`, 409);
      assert(hasDomainIds(options, ids), 'INVALID_DOMAIN', `ID inválido no domínio ${cap.name}.`);
    }
  }
  async *collectPages(query, op) {
    const size = this.config.PNCP_EXPORT_PAGE_SIZE,
      head = await this.client.search(query, 1, size, op),
      limit = this.config.PNCP_MAX_EXPORT_DOCUMENTS;
    const fmt = n => new Intl.NumberFormat('pt-BR').format(n);
    assert(
      head.total <= limit && head.total <= 10000,
      'EXPORT_TOO_BROAD',
      `A busca retornou ${fmt(head.total)} ${documentNames[query.document_type].plural}; o limite de exportação é ${fmt(limit)}. Delimite a pesquisa por ${query.document_type === 'pcaorgao' ? 'ano ou órgão' : 'texto, período de publicação, UF ou órgão'}.`,
      422,
      { source_total: head.total, limit }
    );
    const checkIdentity = createExportIdentityCheck(true),
      pages = Math.max(1, Math.ceil(head.total / size));
    // A próxima página é solicitada enquanto a atual é projetada e codificada,
    // para que a coleta fique limitada pelo ritmo de chamadas e não pela latência.
    const depth = Math.max(1, Math.min(2, this.config.PNCP_MAX_CONCURRENT_REQUESTS)),
      ahead = new Map();
    let requested = 1;
    const fill = () => {
      while (requested < pages && ahead.size < depth) {
        const page = ++requested,
          pending = this.client.search(query, page, size, op);
        pending.catch(() => {});
        ahead.set(page, pending);
      }
    };
    fill();
    for (let page = 1; page <= pages; page++) {
      op.check();
      let current = head;
      if (page > 1) {
        current = await ahead.get(page);
        ahead.delete(page);
        fill();
      }
      assert(
        current.total === head.total,
        'SOURCE_CHANGED',
        'O total do PNCP mudou durante a coleta. Repita a consulta.',
        409,
        {},
        true
      );
      assert(
        current.items.length === Math.min(size, Math.max(0, head.total - (page - 1) * size)),
        'SOURCE_CHANGED',
        'Página incompleta ou inesperadamente vazia na coleta PNCP.',
        409,
        {},
        true
      );
      const documents = current.items.map(projectCsvRow);
      documents.forEach(checkIdentity);
      yield { documents, source_total: head.total, page, pages };
      await delay(0, op.signal);
    }
  }
  // Página da busca conferida com o total, antes da projeção: usada na tabela e no CSV da página.
  async searchPage(query, op) {
    const page = await this.client.search(query, query.page, query.size, op),
      last = Math.max(1, Math.ceil(Math.min(page.total, 10000) / query.size));
    assert(query.page <= last, 'PAGE_OUT_OF_RANGE', 'Página além do resultado atual.', 422, { last_page: last });
    assert(
      page.items.length === Math.min(query.size, Math.max(0, page.total - (query.page - 1) * query.size)),
      'INVALID_UPSTREAM',
      'O PNCP retornou uma página incompatível com o total e o tamanho solicitado.',
      502
    );
    return page;
  }
  async process(query, op) {
    await this.verifyDomains(query, op);
    const page = await this.searchPage(query, op);
    return this.metadata(query, page.items.map(projectSearchRow), page.total, op);
  }
  /** @returns {import('../types/contracts.js').SearchResult} */
  metadata(query, documents, sourceTotal, op, allRows = false) {
    op.check();
    const accessible = Math.min(sourceTotal, 10000),
      lastPage = Math.max(1, Math.ceil(accessible / query.size)),
      warnings = [];
    if (sourceTotal > 10000)
      warnings.push({
        code: 'WINDOW_LIMITED',
        message: 'Refine a pesquisa para acessar todos os resultados. A janela acessível é de 10000 documentos.'
      });
    if (documents.some(d => !d._identity))
      warnings.push({ code: 'MISSING_IDENTITY', message: 'Há documentos sem identidade de negócio na página.' });
    if (documents.some(d => d._identity_conflict))
      warnings.push({
        code: 'IDENTITY_CONFLICT',
        message:
          'Há documentos com identificadores conflitantes no PNCP. Links e detalhes completos estão indisponíveis nesses registros.'
      });
    const now = Date.now();
    return {
      api_version: '2.0',
      document_type: query.document_type,
      source: 'pncp',
      request_id: op.id,
      data: documents,
      page: query.page,
      size: query.size,
      last_page: lastPage,
      last_row: accessible,
      source_total: sourceTotal,
      accessible_total: accessible,
      total: sourceTotal,
      window_limited: sourceTotal > 10000,
      collection_complete: allRows,
      snapshot_guaranteed: false,
      started_at: op.started_at,
      finished_at: new Date(now).toISOString(),
      elapsed_ms: now - op.started,
      upstream_requests: op.requests,
      effective_filters: {
        tipos_documento: query.document_type,
        status: query.status,
        ...(query.q ? { q: query.q } : {}),
        ordenacao: query.order,
        ...query.pncp_filters
      },
      warnings
    };
  }
  /** @returns {Promise<import('../types/contracts.js').SearchResult>} */
  async execute(input, signal, requestId) {
    const query = validateQuery(input, this.config),
      op = operation(this.config, signal, requestId);
    try {
      return await this.process(query, op);
    } finally {
      op.finish();
    }
  }
  /**
   * @param {any} input
   * @param {AbortSignal} signal
   * @param {string} requestId
   * @param {{onProgress?: (progress: Record<string, any>) => void, scope?: string}} [options]
   */
  async export(input, signal, requestId, { onProgress = () => {}, scope = 'all' } = {}) {
    assert(scope === 'all' || scope === 'page', 'INVALID_EXPORT_SCOPE', 'Escopo de exportação inválido.', 422);
    const validated = validateQuery(input, this.config),
      query = scope === 'all' ? { ...validated, page: 1, size: this.config.PNCP_EXPORT_PAGE_SIZE } : validated,
      op = operation(this.config, signal, requestId);
    try {
      await this.verifyDomains(query, op);
      const writer = csvWriter(columnsFor(query.document_type), this.config.PNCP_MAX_EXPORT_BYTES);
      let rows = 0,
        total = 0;
      if (scope === 'page') {
        const current = await this.searchPage(query, op);
        total = current.total;
        const documents = current.items.map(projectCsvRow);
        documents.forEach(createExportIdentityCheck(true));
        for (let offset = 0; offset < documents.length; offset += 25) {
          op.check();
          writer.append(documents.slice(offset, offset + 25));
          await delay(0, op.signal);
        }
        rows = documents.length;
        op.check();
        const metadata = exportMetadata(this.metadata(query, [], total, op, false), rows, 'page');
        return { chunks: writer.chunks, metadata };
      }
      for await (const page of this.collectPages(query, op)) {
        total = page.source_total;
        for (let offset = 0; offset < page.documents.length; offset += 25) {
          op.check();
          writer.append(page.documents.slice(offset, offset + 25));
          await delay(0, op.signal);
        }
        rows += page.documents.length;
        onProgress({ pages: page.page, rows, total, bytes: writer.bytes });
      }
      op.check();
      const metadata = exportMetadata(this.metadata(query, [], total, op, true), rows, 'all');
      return { chunks: writer.chunks, metadata };
    } finally {
      op.finish(true);
    }
  }
  async domains(type, normatives, signal, requestId, field = null, priority = 'foreground') {
    validateDomains(type, normatives, field, this.config);
    const op = operation(this.config, signal, requestId, priority);
    try {
      const cap =
        field && filterCapabilities(this.config).find(c => c.name === field && c.domain && c.domain_kind !== 'suggest');
      return {
        ...(await this.validatedDomains(type, normatives, op, field, cap ? [[cap.domain]] : [])),
        request_id: op.id,
        queried_at: new Date().toISOString()
      };
    } finally {
      op.finish();
    }
  }
  async suggest(type, field, q, size, signal, requestId) {
    validateSuggest(type, field, q, size, this.config);
    const op = operation(this.config, signal, requestId);
    try {
      return {
        ...(await this.client.suggest(type, field, q, size, op)),
        request_id: op.id,
        queried_at: new Date().toISOString()
      };
    } finally {
      op.finish();
    }
  }
  async checkedItemPage(purchase, page, size, total, op, seen = null) {
    const items = total === 0 ? [] : await this.client.itemPage(purchase, page, size, op);
    assert(
      items.length === Math.min(size, total - (page - 1) * size),
      'SOURCE_CHANGED',
      'A página de itens não corresponde à quantidade informada pelo PNCP. Atualize os itens.',
      409,
      {},
      true
    );
    const numbers = seen ?? new Set();
    for (const item of items) {
      const number = itemNumberKey(item.numeroItem);
      if (!number && !seen) continue;
      assert(
        number && !numbers.has(number),
        'SOURCE_CHANGED',
        'O PNCP retornou um item duplicado ou sem número válido. Atualize os itens.',
        409,
        {},
        true
      );
      numbers.add(number);
    }
    const result = plain(items);
    for (const item of result)
      for (const field of ['valorUnitarioEstimado', 'valorTotal'])
        if (secretZero(item.orcamentoSigiloso && !item.temResultado, item[field])) item[field] = null;
    return result;
  }
  async details(purchase, page, size, signal, requestId) {
    validateDocument(purchase, ['edital']);
    validateDetailPage(page, size);
    const op = operation(this.config, signal, requestId);
    try {
      const total = await this.client.itemQuantity(purchase, op),
        pages = Math.max(1, Math.ceil(total / size));
      assert(page <= pages, 'PAGE_OUT_OF_RANGE', 'Página além da quantidade atual de itens.', 422, {
        last_page: pages,
        total_items: total
      });
      const items = (await this.checkedItemPage(purchase, page, size, total, op)).map(item => {
        for (const field of ['quantidade', 'valorUnitarioEstimado', 'valorTotal']) {
          const value = item[field];
          if (value == null) continue;
          if (
            (typeof value !== 'string' && typeof value !== 'number') ||
            (typeof value === 'string' && !value.trim())
          ) {
            item[field] = null;
            continue;
          }
          try {
            item[field] = decimalText(value);
          } catch {}
        }
        return item;
      });
      return {
        api_version: '2.0',
        request_id: op.id,
        source: 'pncp',
        data: items,
        page,
        size,
        total_items: total,
        total_pages: pages,
        has_more: page < pages,
        complete: page === pages,
        snapshot_guaranteed: false,
        queried_at: new Date().toISOString(),
        upstream_requests: op.requests,
        pagination_note: 'Paginação baseada na quantidade de itens informada pelo PNCP nesta consulta.'
      };
    } finally {
      op.finish();
    }
  }
  async collectItems(purchase, size, signal, requestId, budget) {
    validateDocument(purchase, ['edital']);
    validateDetailPage(1, size);
    const op = operation(
      { ...this.config, PNCP_OPERATION_TIMEOUT_SECONDS: this.config.PNCP_FULL_EXPORT_TIMEOUT_SECONDS },
      signal,
      requestId,
      'foreground',
      budget
    );
    try {
      const total = await this.client.itemQuantity(purchase, op);
      assert(
        total <= this.config.PNCP_MAX_DETAIL_ITEMS,
        'DETAIL_ITEM_LIMIT',
        'Limite de itens da operação excedido.',
        422
      );
      const items = [],
        seen = new Set();
      for (let page = 1; page <= Math.ceil(total / size); page++)
        items.push(...(await this.checkedItemPage(purchase, page, size, total, op, seen)));
      if (total >= size)
        assert(
          (await this.client.itemQuantity(purchase, op)) === total,
          'SOURCE_CHANGED',
          'A quantidade de itens do PNCP mudou durante a coleta. Atualize os itens.',
          409,
          {},
          true
        );
      return items;
    } finally {
      op.finish();
    }
  }
  async itemResults(purchase, item, signal, requestId, budget = undefined) {
    validateDocument(purchase, ['edital']);
    assert(Number.isSafeInteger(item) && item > 0, 'INVALID_ITEM', 'Número do item inválido.');
    const op = operation(this.config, signal, requestId, 'foreground', budget);
    try {
      const data = await this.client.itemResults(purchase, item, op);
      return {
        api_version: '2.0',
        request_id: op.id,
        source: 'pncp',
        item,
        data,
        total: data.length,
        queried_at: new Date().toISOString(),
        upstream_requests: op.requests
      };
    } finally {
      op.finish();
    }
  }
  async related(purchase, resource, page, size, signal, requestId) {
    validateDocument(purchase, ['edital']);
    validateDetailPage(page, size);
    const op = operation(this.config, signal, requestId);
    try {
      const result = await this.client.relatedPage(purchase, resource, page, size, op);
      return {
        api_version: '2.0',
        request_id: op.id,
        source: 'pncp',
        resource,
        ...result,
        page,
        size,
        has_more: page < result.total_pages,
        complete: page === result.total_pages,
        snapshot_guaranteed: false,
        queried_at: new Date().toISOString(),
        upstream_requests: op.requests
      };
    } finally {
      op.finish();
    }
  }
  async documentDetails(document, signal, requestId, budget = undefined) {
    validateDocument(document);
    const op = operation(this.config, signal, requestId, 'foreground', budget);
    try {
      return {
        api_version: '2.0',
        document_type: document.type,
        ...(await this.client.document(document, op)),
        queried_at: new Date().toISOString(),
        upstream_requests: op.requests
      };
    } finally {
      op.finish();
    }
  }
  async documentRelated(
    document,
    resource,
    page,
    size,
    signal,
    requestId,
    paginationMode,
    budget = undefined,
    unpagedCache = undefined
  ) {
    validateDocument(document);
    validateDetailPage(page, size);
    assert(
      paginationMode === undefined ||
        (paginationMode === 'until_empty' && document.type === 'contrato' && resource === 'historico'),
      'INVALID_PAGINATION',
      'Paginação sem total disponível somente no histórico de contratos.'
    );
    const op = operation(this.config, signal, requestId, 'foreground', budget);
    try {
      const result = await this.client.documentRelatedPage(
        document,
        resource,
        page,
        size,
        op,
        paginationMode,
        unpagedCache
      );
      const hasMore =
        result.has_more ??
        (page < result.total_pages ||
          (document.type === 'contrato' && resource === 'historico' && result.data.length === size));
      return {
        api_version: '2.0',
        request_id: op.id,
        document_type: document.type,
        source: 'pncp',
        resource,
        ...result,
        page,
        size,
        has_more: hasMore,
        complete: !hasMore,
        snapshot_guaranteed: false,
        queried_at: new Date().toISOString(),
        upstream_requests: op.requests
      };
    } finally {
      op.finish();
    }
  }
  // Contagem confiável atual da listagem, ou null quando ela não tem contagem separada.
  async documentRelatedQuantity(document, resource, signal, requestId, budget = undefined) {
    validateDocument(document);
    const op = operation(this.config, signal, requestId, 'foreground', budget);
    try {
      return await this.client.relatedQuantity(document, resource, op);
    } finally {
      op.finish();
    }
  }
  async contractChild(document, resource, sequence, signal, requestId, budget = undefined) {
    validateDocument(document);
    const op = operation(this.config, signal, requestId, 'foreground', budget);
    try {
      return {
        ...(await this.client.contractChild(document, resource, sequence, op)),
        queried_at: new Date().toISOString()
      };
    } finally {
      op.finish();
    }
  }
}
