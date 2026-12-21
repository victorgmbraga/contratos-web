import { AppError, assert } from './errors.js';
import { queryableItemNumber, validateQuery } from './validation.js';
import { project, plain, scalarText, controlDocument, documentPortalLink } from './adapter.js';
import { delay, operation } from './operation.js';
import { documentNames } from './schema.js';
import { documentResources } from './document-details.js';
import { createExportIdentityCheck, exportDocumentIdentity } from './export-identity.js';

// Exportação completa: os documentos da consulta com tudo o que o painel de detalhes mostra
// (detalhes, itens e resultados, listagens vinculadas e seus registros filhos) num JSON, com os
// links públicos dos arquivos de cada documento. Os arquivos não são baixados: o PNCP envia
// Access-Control-Allow-Origin duplicado nos downloads e o navegador recusa a leitura. Cada
// chamada ao PNCP passa pelo mesmo cliente do Worker, que limita a concorrência e o ritmo.

export const FULL_EXPORT_LIMIT = 100;
export const FULL_EXPORT_FORMAT = 'contratos-web/exportacao-completa';
const PAGE_SIZE = 100;
// Listagens vinculadas: o PNCP recusa páginas de 100 em contratos de uma contratação.
const RELATED_PAGE_SIZE = 50;
const MAX_PAGES = 1000;
const childResources = ['termos', 'empenhos', 'instrumentocobranca'];

const omit = (record, keys) => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
const publicFields = doc => Object.fromEntries(Object.entries(doc).filter(([key]) => !key.startsWith('_')));
const withoutEnvelope = result => omit(result, ['api_version', 'request_id', 'upstream_requests', 'source']);
const fileRecord = (origin, record) => ({
  origem: origin,
  titulo: record.titulo,
  tipo: record.tipo,
  data_publicacao: record.data_publicacao,
  url: record.url
});
function checkUniqueRecords(records) {
  const sequences = new Set(),
    urlHasSequence = new Map();
  for (const record of records) {
    const sequence = (record.sequencial ?? record.sequencialDocumento)?.replace(/^0+/, '');
    const control = record.url ? null : controlDocument(record.numero_controle_pncp);
    const url = record.url ?? (control && documentPortalLink(control));
    const duplicateSequence = sequence && sequences.has(sequence);
    const duplicateUrl = url && urlHasSequence.has(url) && (!sequence || !urlHasSequence.get(url));
    assert(
      !duplicateSequence && !duplicateUrl,
      'SOURCE_CHANGED',
      'O PNCP retornou um registro duplicado na listagem. Repita a consulta.',
      409,
      {},
      true
    );
    if (sequence) sequences.add(sequence);
    if (url) urlHasSequence.set(url, Boolean(sequence));
  }
}

/**
 * @param {import('./query-core.js').QueryService} service
 * @param {any} input
 * @param {AbortSignal} signal
 * @param {string} requestId
 * @param {{onProgress?: (progress: Record<string, any>) => void, format?:string, now?: () => Date}} [options]
 */
export async function fullExport(
  service,
  input,
  signal,
  requestId,
  { format = 'json', onProgress = () => {}, now = () => new Date() } = {}
) {
  const config = service.config;
  const op = operation(
    { ...config, PNCP_OPERATION_TIMEOUT_SECONDS: config.PNCP_FULL_EXPORT_TIMEOUT_SECONDS },
    signal,
    requestId
  );
  function checkBudget(used, limit, code, message) {
    if (used > limit) op.cancel(new AppError(code, message, 422, { limit }));
    op.check();
  }
  const budget = {
    reserveRequest() {
      checkBudget(
        ++op.requests,
        config.PNCP_MAX_FULL_EXPORT_REQUESTS,
        'FULL_EXPORT_REQUEST_LIMIT',
        'Limite de chamadas da exportação completa excedido. Delimite a pesquisa.'
      );
    },
    consumeBytes(bytes) {
      op.bytes += bytes;
      checkBudget(
        op.bytes,
        config.PNCP_MAX_FULL_EXPORT_BYTES,
        'FULL_EXPORT_RESPONSE_BYTES_LIMIT',
        'Limite de dados recebidos do PNCP para a exportação completa excedido. Delimite a pesquisa.'
      );
    }
  };
  try {
    return await collectExport(service, input, op, budget, onProgress, now, format);
  } finally {
    op.finish(true);
  }
}

async function collectExport(service, input, exportOp, budget, onProgress, now, format) {
  const itemsOnly = format === 'items',
    excel = format !== 'json';
  assert(
    ['items', 'xlsx', 'json'].includes(format) && (!itemsOnly || ['pcaorgao', 'irp'].includes(input?.document_type)),
    'INVALID_FORMAT',
    'Formato indisponível para esse documento.'
  );
  const config = service.config,
    query = { ...validateQuery(input, config), page: 1, size: PAGE_SIZE };
  const { id: requestId, signal } = exportOp;
  let serial = 0;
  const nextId = () => `${requestId}:${++serial}`;
  const op = operation(config, signal, requestId, 'foreground', budget);
  let head, searchMetadata;
  try {
    await service.verifyDomains(query, op);
    head = await service.client.search(query, 1, PAGE_SIZE, op);
    const fmt = n => new Intl.NumberFormat('pt-BR').format(n);
    assert(
      head.total <= FULL_EXPORT_LIMIT,
      'EXPORT_TOO_BROAD',
      `A busca retornou ${fmt(head.total)} ${documentNames[query.document_type].plural}; a exportação completa aceita até ${FULL_EXPORT_LIMIT}. Delimite a pesquisa por ${query.document_type === 'pcaorgao' ? 'ano ou órgão' : 'texto, período de publicação, UF ou órgão'}.`,
      422,
      { source_total: head.total, limit: FULL_EXPORT_LIMIT }
    );
    assert(
      head.items.length === head.total,
      'SOURCE_CHANGED',
      'O PNCP retornou uma quantidade de documentos diferente do total. Repita a consulta.',
      409,
      {},
      true
    );
    searchMetadata = omit(service.metadata(query, [], head.total, op, true), ['data']);
  } finally {
    op.finish();
  }
  const documents = head.items.map(project);
  documents.forEach(createExportIdentityCheck());
  const encoder = new TextEncoder();
  let done = 0,
    files = 0,
    links = 0,
    errors = 0,
    bytes = 0;
  function encode(text) {
    exportOp.check();
    const chunk = encoder.encode(text);
    bytes += chunk.byteLength;
    assert(
      bytes <= config.PNCP_MAX_FULL_EXPORT_BYTES,
      'FULL_EXPORT_BYTES_LIMIT',
      'Limite de tamanho do JSON da exportação completa excedido. Delimite a pesquisa.',
      422,
      { limit: config.PNCP_MAX_FULL_EXPORT_BYTES }
    );
    return chunk;
  }
  const progress = () => onProgress({ documents: done, total: documents.length });
  progress();

  function recordSectionError(entry, section, error, prefix = '') {
    if (signal.aborted) throw signal.reason;
    if (error?.name === 'AbortError') throw error;
    entry.erros.push({
      secao: section,
      codigo: error?.code || 'INTERNAL_ERROR',
      mensagem: prefix + (error instanceof AppError ? error.message : 'Falha inesperada ao consultar o PNCP.')
    });
  }
  async function guard(entry, section, task) {
    try {
      await task();
    } catch (error) {
      recordSectionError(entry, section, error);
    }
  }
  function checkListingTotal(previous, current) {
    assert(
      previous === undefined || current === previous,
      'SOURCE_CHANGED',
      'O total da listagem mudou durante a coleta no PNCP. Repita a consulta.',
      409,
      {},
      true
    );
  }
  function historyShortfall(entry, declared, collected) {
    const events = declared === 1 ? 'evento informado' : 'eventos informados';
    entry.erros.push({
      secao: 'historico',
      codigo: 'HISTORY_COUNT_MISMATCH',
      mensagem: `A consulta retornou ${collected} de ${declared} ${events} pelo PNCP. Não foi possível confirmar se o histórico está completo.`,
      total_informado: declared,
      registros_coletados: collected
    });
  }
  async function pages(entry, identity, resource) {
    const probeHistory = identity.type === 'contrato' && resource === 'historico';
    const records = [],
      unpagedCache = new Map();
    // Uma contagem descartada por divergir da página serve para avisar sobre o histórico, sem limitar a coleta.
    let mode, total, declared;
    for (let page = 1; page <= MAX_PAGES; page++) {
      let result;
      try {
        result = await service.documentRelated(
          identity,
          resource,
          page,
          RELATED_PAGE_SIZE,
          signal,
          nextId(),
          mode,
          budget,
          unpagedCache
        );
      } catch (error) {
        if (
          !probeHistory ||
          total === undefined ||
          records.length < total ||
          ['DETAIL_ITEM_LIMIT', 'OPERATION_BYTES_LIMIT', 'OPERATION_TIMEOUT', 'REQUEST_BUDGET'].includes(error?.code)
        )
          throw error;
        recordSectionError(entry, resource, error, 'Não foi possível confirmar se o histórico está completo. ');
        return records;
      }
      if (result.total !== null) {
        checkListingTotal(total, result.total);
        total = result.total;
      }
      if (probeHistory) declared = result.total ?? result.declared_total ?? declared;
      records.push(...result.data);
      assert(
        Math.max(records.length, total ?? 0) <= config.PNCP_MAX_DETAIL_ITEMS,
        'DETAIL_ITEM_LIMIT',
        'Limite de registros da listagem excedido.',
        422
      );
      if (!result.has_more) {
        if (probeHistory) {
          if (declared !== undefined && records.length < declared) historyShortfall(entry, declared, records.length);
        } else if (result.data.length === RELATED_PAGE_SIZE) {
          // Uma página cheia pode ocultar registros acrescentados após a contagem.
          const current = await service.documentRelatedQuantity(identity, resource, signal, nextId(), budget);
          if (current !== null) checkListingTotal(total, current);
        }
        return records;
      }
      if (probeHistory && (result.pagination_mode === 'until_empty' || page === result.total_pages))
        mode = 'until_empty';
    }
    throw new AppError('DETAIL_ITEM_LIMIT', 'Limite de páginas da listagem excedido.', 422);
  }

  async function collect(doc, index) {
    const type = doc.tipo_documento,
      identity = exportDocumentIdentity(doc);
    const entry = {
      indice: index + 1,
      tipo_documento: type,
      identificacao: identity,
      documento: publicFields(doc),
      ...(doc._raw ? { registro_busca: doc._raw } : {}),
      detalhes: null,
      ...(type === 'edital' ? { itens: null } : {}),
      listagens: {},
      arquivos: [],
      erros: []
    };
    if (!identity) {
      entry.erros.push({
        secao: 'documento',
        codigo: 'MISSING_IDENTITY',
        mensagem: 'A fonte não forneceu os identificadores originais para consultar os detalhes.'
      });
      return entry;
    }
    if (!itemsOnly)
      await guard(entry, 'detalhes', async () => {
        entry.detalhes = withoutEnvelope(plain(await service.documentDetails(identity, signal, nextId(), budget)));
      });
    if (type === 'edital')
      await guard(entry, 'itens', async () => {
        const items = await service.collectItems(identity, PAGE_SIZE, signal, nextId(), budget);
        for (const item of items)
          if (item.temResultado === true) {
            const number = queryableItemNumber(item.numeroItem);
            if (number !== null)
              await guard(entry, `itens/${number}/resultados`, async () => {
                item.resultados = plain(await service.itemResults(identity, number, signal, nextId(), budget)).data;
              });
            else
              entry.erros.push({
                secao: `itens/${scalarText(item.numeroItem) ?? 'desconhecido'}/resultados`,
                codigo: 'INVALID_ITEM',
                mensagem: 'Número do item fora do intervalo suportado para consultar resultados.'
              });
          }
        entry.itens = items;
      });
    for (const resource of documentResources[type]) {
      if (itemsOnly && !['itens', 'unidades'].includes(resource)) continue;
      await guard(entry, resource, async () => {
        const records = plain(await pages(entry, identity, resource));
        const hasChildren = type === 'contrato' && childResources.includes(resource);
        if (
          type === 'pcaorgao' ||
          resource === 'itens' ||
          hasChildren ||
          ['arquivos', 'atas', 'contratos'].includes(resource)
        )
          checkUniqueRecords(records);
        entry.listagens[resource] = records;
        if (resource === 'arquivos') entry.arquivos.push(...records.map(record => fileRecord('arquivos', record)));
        if (type === 'pcaorgao' && resource === 'unidades')
          for (const unit of records) {
            const child = { ...identity, sequencial: unit.sequencial };
            if (!itemsOnly)
              await guard(entry, `unidades/${unit.sequencial}/detalhes`, async () => {
                unit.detalhes = withoutEnvelope(plain(await service.documentDetails(child, signal, nextId(), budget)));
              });
            await guard(entry, `unidades/${unit.sequencial}/itens`, async () => {
              const items = await pages(entry, child, 'itens');
              checkUniqueRecords(items);
              unit.itens = items.map(item => Object.fromEntries(item.fields.map(f => [f.field, f.value])));
            });
          }
        if (hasChildren)
          for (const [position, record] of records.entries()) {
            if (!record.sequencial) {
              entry.erros.push({
                secao: resource,
                codigo: 'MISSING_IDENTITY',
                mensagem: `A fonte não forneceu um sequencial válido para consultar o registro ${position + 1} da listagem.`
              });
              continue;
            }
            await guard(entry, `${resource}/${record.sequencial}`, async () => {
              const child = plain(
                await service.contractChild(identity, resource, record.sequencial, signal, nextId(), budget)
              );
              if (child.files) {
                checkUniqueRecords(child.files);
                record.arquivos = child.files;
                entry.arquivos.push(...child.files.map(file => fileRecord(`${resource}/${record.sequencial}`, file)));
              } else record.detalhe = child.fields;
            });
          }
      });
    }
    return entry;
  }

  // Os blocos ocupam a posição da busca, mesmo quando os documentos terminam fora de ordem.
  const entries = [];
  const chunks = excel ? [] : new Array(documents.length + 2);
  if (!excel) chunks[chunks.length - 1] = encode('\n]}\n');
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(documents.length, Math.max(1, config.PNCP_MAX_CONCURRENT_REQUESTS)) }, async () => {
      while (cursor < documents.length) {
        const index = cursor++;
        const entry = await collect(documents[index], index);
        files += entry.arquivos.length;
        links += entry.arquivos.filter(file => file.url).length;
        errors += entry.erros.length;
        if (excel) entries[index] = entry;
        else chunks[index + 1] = encode((index ? ',\n' : '\n') + JSON.stringify(entry));
        done++;
        progress();
        await delay(0, signal);
      }
    })
  );
  exportOp.check();

  if (excel) {
    const { workbook } = await import('./workbook.js');
    chunks.push(...(await workbook(entries, itemsOnly, config.PNCP_MAX_FULL_EXPORT_BYTES, signal)));
    exportOp.check();
  }
  const generatedAt = now().toISOString();
  const metadata = {
    ...searchMetadata,
    started_at: exportOp.started_at,
    finished_at: generatedAt,
    elapsed_ms: Date.now() - exportOp.started,
    upstream_requests: exportOp.requests,
    export_scope: 'full',
    exported_rows: done,
    files_total: files,
    files_with_url: links,
    errors
  };
  if (excel) return { chunks, metadata };
  const json = {
    formato: FULL_EXPORT_FORMAT,
    versao: 1,
    gerado_em: generatedAt,
    fonte: 'pncp',
    limite_documentos: FULL_EXPORT_LIMIT,
    consulta: {
      tipo_documento: query.document_type,
      criterios: searchMetadata.effective_filters,
      total: head.total
    },
    resumo: { documentos: done, arquivos: files, links_disponiveis: links, erros: errors },
    observacoes: [
      'Os dados foram consultados no PNCP durante a exportação e podem diferir da tabela.',
      'Os arquivos não são baixados; a lista "arquivos" de cada documento traz o link público de download no PNCP.'
    ]
  };
  // Os totais do cabeçalho só são conhecidos depois de codificar os documentos.
  chunks[0] = encode(JSON.stringify(json).slice(0, -1) + ',"documentos":[');
  exportOp.check();
  return { chunks, metadata };
}
