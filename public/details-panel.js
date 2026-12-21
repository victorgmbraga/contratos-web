import { createPagination } from './pagination.js';
import { renderItemResults } from './item-results.js';
import { money, date, time, brasiliaTime, fmtInt, quantity, formatCnpj, formatCpfCnpj } from './format.js';
import { detailDocumentPath, writeDetailUrl } from '../src/browser/detail-url.js';
import { safeLink, validDocumentIdentity } from '../src/adapter.js';
import { queryableItemNumber } from '../src/validation.js';
import {
  controlDocument,
  controlLink,
  indexedDocumentFields,
  joinOrganizationFields
} from '../src/document-details.js';

const DETAIL_PAGE_SIZE = 10;

// Painel de detalhes: seleção do documento, abas, itens e listagens vinculadas.
export function createDetailsPanel({
  document,
  window,
  service,
  state,
  session,
  $: getElementById,
  el,
  documentName,
  openDialog,
  syncDetailUrl,
  monitor = undefined,
  refreshSelects
}) {
  const $ = getElementById;
  const navigation = [];
  // Somente páginas concluídas do painel. A exportação sempre consulta a fonte.
  const historyPages = new Map();
  let currentDocument = null;
  $('details-back').addEventListener('click', () => {
    const previous = navigation.pop();
    if (!previous) return;
    return openDetails(previous.doc, { tab: previous.tab, navigationMode: 'back' });
  });
  function closeDetails(sync = true) {
    const previous = state.detailSelection;
    navigation.length = 0;
    currentDocument = null;
    $('details-back').hidden = true;
    state.detailAbort?.abort();
    session.next('detail');
    state.detailSelection = null;
    state.detailActivate = null;
    if ($('details-dialog').open) $('details-dialog').close();
    if (sync && previous) syncDetailUrl();
  }
  function sameDocument(left, right) {
    return !!left && !!right && detailDocumentPath(left) === detailDocumentPath(right);
  }
  function directDetailRow(document) {
    const { type, cnpj, ano, sequencial, sequencial_compra } = document;
    if (type === 'pcaorgao')
      return {
        tipo_documento: type,
        titulo: `PCA ${ano}`,
        orgao_cnpj: cnpj,
        ano,
        _document: document,
        _detail_from_url: true,
        _direct_link: true
      };
    const control =
      cnpj +
      '-' +
      (type === 'irp' ? '3' : type === 'contrato' ? '2' : '1') +
      '-' +
      String(type === 'ata' ? sequencial_compra : sequencial).padStart(6, '0') +
      '/' +
      ano +
      (type === 'ata' ? '-' + sequencial.padStart(6, '0') : '');
    return {
      tipo_documento: type,
      titulo: control,
      numero_controle_pncp: control,
      orgao_cnpj: cnpj,
      url_pncp: controlLink(control),
      _document: document,
      _purchase: type === 'edital' ? { cnpj, ano, sequencial } : null,
      _detail_from_url: true,
      _direct_link: true
    };
  }
  function restoreDetailSelection(selection, searchReady = Promise.resolve()) {
    if (!selection) {
      closeDetails(false);
      return Promise.resolve();
    }
    if ($('details-dialog').open && sameDocument(state.detailSelection?.document, selection.document)) {
      const focusedTab =
        document.activeElement?.getAttribute?.('role') === 'tab' &&
        Boolean($('details-dialog').contains?.(document.activeElement));
      state.detailActivate(selection.tab, focusedTab);
      return Promise.resolve();
    }
    const indexed = indexedRowFor(selection.document);
    const row = indexed ? { ...indexed, _direct_link: true } : directDetailRow(selection.document);
    return openDetails(row, { tab: selection.tab, sync: false, searchReady, navigationMode: 'restore' });
  }
  function indexedRowFor(identity) {
    return state.lastResult?.data.find(row => !row._identity_conflict && sameDocument(detailIdentity(row), identity));
  }
  async function searchRowFor(identity, searchReady, doc, signal) {
    const control = doc.numero_controle_pncp;
    const matches = row =>
      !row._identity_conflict &&
      (sameDocument(detailIdentity(row), identity) || !!(control && row.numero_controle_pncp === control));
    const find = () => state.lastResult?.data.find(matches) || null;
    const found = find();
    if (found) return found;
    await Promise.resolve(searchReady).catch(() => {});
    const indexed = find();
    if (indexed) return indexed;
    if (!control) return null;
    try {
      const query = {
        api_version: '2.0',
        document_type: doc.tipo_documento,
        q: control,
        status: 'todos',
        pncp_filters: {},
        order: '-data',
        page: 1,
        size: 10
      };
      const result = await service.call('execute', { query }, { signal });
      return result.data.find(matches) || null;
    } catch {
      return null;
    }
  }

  function safeAnchor(label, value) {
    const href = safeLink(value);
    if (!href) return null;
    const link = el('a', label);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }
  function detailScheduler() {
    let active = 0,
      lowActive = 0;
    const waiting = [];
    function pump() {
      while (active < 2) {
        let index = waiting.findIndex(job => !job.low);
        if (index < 0 && lowActive < 1) index = waiting.findIndex(job => job.canRun());
        if (index < 0) break;
        const job = waiting.splice(index, 1)[0];
        job.cleanup();
        if (job.signal.aborted) {
          job.reject(job.signal.reason);
          continue;
        }
        active++;
        if (job.low) lowActive++;
        Promise.resolve()
          .then(() => {
            job.signal.throwIfAborted();
            return job.task();
          })
          .then(job.resolve, job.reject)
          .finally(() => {
            active--;
            if (job.low) lowActive--;
            pump();
          });
      }
    }
    /**
     * @template T
     * @param {() => Promise<T>} task
     * @param {AbortSignal} signal
     * @param {{ low?: boolean, canRun?: () => boolean }} [options]
     * @returns {Promise<T>}
     */
    const schedule = (task, signal, { low = false, canRun = () => true } = {}) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const job = {
          task,
          signal,
          resolve,
          reject,
          low,
          canRun,
          cleanup: () => signal.removeEventListener('abort', abort)
        };
        const abort = () => {
          const index = waiting.indexOf(job);
          if (index >= 0) {
            waiting.splice(index, 1);
            job.cleanup();
            reject(signal.reason);
          }
        };
        signal.addEventListener('abort', abort, { once: true });
        waiting.push(job);
        pump();
      });
    schedule.pump = pump;
    return schedule;
  }
  function detailIdentity(doc) {
    return (
      doc._document || (doc.tipo_documento === 'edital' && doc._purchase ? { type: 'edital', ...doc._purchase } : null)
    );
  }
  function internalControlAnchor(label, document) {
    const button = el('button', label, 'text-button');
    button.type = 'button';
    button.setAttribute('aria-label', `Abrir ${label} no Contratos Web`);
    button.addEventListener('click', () => {
      openDetails(directDetailRow(document), { navigationMode: 'linked' });
    });
    return button;
  }
  function relatedAnchor(record, resource) {
    const identity = controlDocument(record.numero_controle_pncp);
    if (identity?.type !== (resource === 'atas' ? 'ata' : 'contrato') || !validDocumentIdentity(identity)) return null;
    const link = el('a', resource === 'atas' ? 'Abrir Ata' : 'Abrir Contrato');
    link.href = writeDetailUrl(window.location.href, { document: identity, tab: 'detalhes' });
    link.addEventListener('click', event => {
      if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      return openDetails(directDetailRow(identity), { navigationMode: 'linked' });
    });
    return link;
  }
  function joinedValue(code, name, format = value => value) {
    const left = code ? format(code) : null;
    return left && name ? `${left} - ${name}` : left || name || '—';
  }
  function setLoadStatus(status, text, busy = false) {
    status.textContent = text;
    status.dataset.loading = String(busy);
  }
  function scrollListToStart(list) {
    list.scrollIntoView?.({ block: 'start' });
  }
  // Campos principais de cada tipo, nas chaves da busca indexada, do esquema e da API nativa.
  // Aparecem na aba Detalhes logo após Controle PNCP, documentos de origem, Fonte e Processo eletrônico, sem destaque de peso de fonte.
  const HIGHLIGHT_FIELDS = {
    irp: [
      ['prazo_manifestacao_interesse', 'dataHoraFinalManifestacaoInteresse'],
      ['orgao_cnpj', 'orgaoEntidade.cnpj'],
      ['situacaoIrpNome'],
      ['quantidadeItens']
    ],
    edital: [
      ['orgao_cnpj', 'orgaoEntidade.cnpj'],
      ['situacao_nome', 'situacao_compra_nome_pncp', 'situacaoCompraNome'],
      ['valor_total_estimado', 'valorTotalEstimado'],
      ['valor_total_homologado', 'valorTotalHomologado'],
      ['data_publicacao_pncp', 'dataPublicacaoPncp']
    ],
    ata: [
      ['orgao_cnpj', 'orgaoEntidade.cnpj'],
      ['data_inicio_vigencia', 'dataVigenciaInicio'],
      ['data_fim_vigencia', 'dataVigenciaFim'],
      ['cancelado']
    ],
    pcaorgao: [['valor_global', 'valorTotal'], ['quantidade'], ['data_atualizacao_pncp', 'dataAtualizacao']],
    contrato: [
      ['fornecedor_nome', 'nomeRazaoSocialFornecedor'],
      ['valor_global', 'valorGlobal'],
      ['data_inicio_vigencia', 'dataVigenciaInicio'],
      ['data_fim_vigencia', 'dataVigenciaFim']
    ]
  };
  // Identificação, documentos de origem e fonte vêm antes dos campos principais de cada tipo.
  const LEADING_FIELDS = [
    ['numero_controle_pncp', 'numeroControlePNCP'],
    ['numero_controle_pncp_compra', 'numeroControlePncpCompra'],
    ['numero_controle_pncp_ata', 'numeroControlePncpAta'],
    { keys: ['usuario_nome', 'usuarioNome'], title: 'Fonte' },
    ['link_processo_eletronico', 'linkProcessoEletronico', 'urlProcessoEletronico']
  ];
  // Prazos de propostas na busca indexada e na API nativa. A vigência indexada só tem horário em editais.
  const proposalDeadline = /(?:_vigencia|propostas?|manifestacao_?interesse)$/i;
  function prioritizeFields(kind, fields) {
    const highlighted = [];
    for (const entry of [...LEADING_FIELDS, ...(HIGHLIGHT_FIELDS[kind] || [])]) {
      const keys = Array.isArray(entry) ? entry : entry.keys,
        title = Array.isArray(entry) ? null : entry.title;
      const field = fields.find(
        item => keys.includes(item.field) && (!title || item.title === title) && !highlighted.includes(item)
      );
      if (field) highlighted.push(field);
    }
    const complementary = fields.filter(field => field.title === 'Informações complementares');
    return [
      ...highlighted.map(field => ({ ...field, highlight: true })),
      ...fields.filter(field => !highlighted.includes(field) && !complementary.includes(field)),
      ...complementary.map(field => ({ ...field, wide: true }))
    ];
  }
  function appendFields(container, fields, className = 'related-values', links = true) {
    const values = el('dl', undefined, className);
    for (const field of fields) {
      const wrap = el('div'),
        value = el('dd');
      const type = field.mask === 'cpf-cnpj' ? 'cpf-cnpj' : field.mask === 'cnpj' ? 'cnpj' : field.type;
      const text =
        field.value == null
          ? '—'
          : type === 'quantity'
            ? quantity(field.value)
            : type === 'decimal'
              ? money(field.value)
              : type === 'date'
                ? date(field.value)
                : type === 'datetime'
                  ? (proposalDeadline.test(field.field) ? brasiliaTime : time)(field.value)
                  : type === 'boolean'
                    ? field.value
                      ? 'Sim'
                      : 'Não'
                    : type === 'cnpj'
                      ? formatCnpj(field.value)
                      : type === 'cpf-cnpj'
                        ? formatCpfCnpj(field.value)
                        : String(field.value);
      const link =
        links &&
        (field.document ? internalControlAnchor(text, field.document) : field.url && safeAnchor(text, field.url));
      if (link) value.append(link);
      else value.textContent = text;
      if (field.highlight) wrap.className = 'detail-highlight';
      if (field.wide) wrap.className = 'detail-wide';
      wrap.append(el('dt', field.title), value);
      values.append(wrap);
    }
    container.append(values);
    return values;
  }
  function relatedSection(resource, title, doc, token, signal, schedule, updateCount) {
    const section = el('section', undefined, 'related-section');
    section.dataset.resource = resource;
    const heading = el('h3', title, 'detail-panel-title'),
      toolbar = el('div', undefined, 'items-toolbar'),
      retry = el('button', 'Tentar novamente', 'button small'),
      status = el('p', 'Preparando consulta…', 'items-status'),
      list = el('div', undefined, 'related-list');
    retry.type = 'button';
    retry.hidden = true;
    heading.tabIndex = -1;
    toolbar.append(retry);
    const pagination = createPagination({
        document,
        className: 'item-pager',
        label: `Paginação de ${title}`,
        subject: title,
        hideSinglePage: true,
        focusFallback: heading,
        onPageChange: load
      }),
      pager = pagination.element;
    retry.setAttribute('aria-label', `Consultar ${title} novamente`);
    status.setAttribute('role', 'status');
    section.append(heading, toolbar, list, status, pager);
    let loaded = false,
      page = 1,
      retryPage = 1,
      probePage = 0,
      untilEmpty = false,
      controller = null,
      cardsController = null,
      seq = 0;
    const showFields = (card, fields) => {
      const values = el('dl', undefined, 'related-values');
      for (const [name, value] of fields) {
        const field = el('div');
        field.append(el('dt', name), el('dd', value ?? '—'));
        values.append(field);
      }
      card.append(values);
    };
    async function load(target) {
      controller?.abort();
      controller = new AbortController();
      const request = ++seq;
      const current = () => session.current('detail', token) && request === seq && !signal.aborted,
        pageChanged = loaded && target !== page;
      // Ocultar o botão focado deixaria o teclado no body; o título da própria aba recebe o foco.
      if (document.activeElement === retry) heading.focus({ preventScroll: true });
      retry.hidden = true;
      pagination.setBusy(true);
      section.setAttribute('aria-busy', 'true');
      setLoadStatus(status, 'Preparando consulta…', loaded);
      if (!loaded) updateCount(null, 'loading');
      try {
        const requestSignal = AbortSignal.any([signal, controller.signal]);
        const irpHistory = doc.tipo_documento === 'irp' && resource === 'historico';
        const cacheKey = irpHistory ? detailDocumentPath(detailIdentity(doc)) + '/' + target : null;
        const previous = cacheKey && historyPages.get(cacheKey);
        const cached = previous && Date.now() - previous.at < 60000;
        const result = cached
          ? previous.result
          : await schedule(async () => {
              setLoadStatus(
                status,
                irpHistory
                  ? 'Consultando o histórico da IRP no PNCP… A consulta pode levar mais de um minuto.'
                  : 'Consultando o PNCP…',
                loaded
              );
              return service.call(
                'documentRelated',
                {
                  document: detailIdentity(doc),
                  resource,
                  page: target,
                  size: DETAIL_PAGE_SIZE,
                  ...(untilEmpty || target === probePage ? { pagination_mode: 'until_empty' } : {})
                },
                { signal: requestSignal }
              );
            }, requestSignal);
        if (!current()) return;
        if (cacheKey && !cached) {
          historyPages.set(cacheKey, { result, at: Date.now() });
          if (historyPages.size > 20) historyPages.delete(historyPages.keys().next().value);
        }
        if (target === probePage && !result.data.length) {
          probePage = 0;
          setLoadStatus(status, 'Nenhum evento após esta página.');
          pagination.render({ hasMore: false });
          return;
        }
        loaded = true;
        page = result.page;
        probePage = result.has_more && page === result.total_pages ? page + 1 : 0;
        untilEmpty ||= result.pagination_mode === 'until_empty';
        // Os cartões continuam disponíveis até outra página ser confirmada.
        cardsController?.abort();
        cardsController = new AbortController();
        const cardsSignal = AbortSignal.any([signal, cardsController.signal]);
        list.replaceChildren();
        for (const record of result.data) {
          const card = el('article', undefined, 'related-card');
          if (record.fields) {
            card.append(
              el(
                'h4',
                resource === 'itens'
                  ? `Item ${record.sequencial}`
                  : `${{ unidades: 'Unidade', categorias: 'Categoria', partesenvolvidas: 'Parte envolvida', termos: 'Termo', empenhos: 'Empenho', instrumentocobranca: 'Instrumento de cobrança' }[resource]}`
              )
            );
            appendFields(card, record.fields);
            if (resource === 'unidades') {
              const unit = { ...detailIdentity(doc), sequencial: record.sequencial };
              const button = el('button', 'Ver itens da unidade', 'button small');
              button.type = 'button';
              const name = record.fields.find(f => f.field === 'nomeUnidade')?.value;
              if (name) button.setAttribute('aria-label', `Ver itens da unidade ${name}`);
              button.addEventListener('click', () =>
                openDetails(directDetailRow(unit), { tab: 'itens', navigationMode: 'linked' })
              );
              card.append(button);
            }
            if (record.sequencial && ['termos', 'empenhos', 'instrumentocobranca'].includes(resource)) {
              const label = resource === 'termos' ? 'Arquivos do termo' : 'Ver detalhes',
                button = el('button', label, 'button small'),
                extra = el('div', undefined, 'related-extra');
              button.type = 'button';
              extra.id = `related-extra-${resource}-${record.sequencial}`;
              extra.hidden = true;
              button.setAttribute('aria-expanded', 'false');
              button.setAttribute('aria-controls', extra.id);
              card.append(button, extra);
              let fetched = false,
                busy = false,
                failed = false;
              button.addEventListener('click', async () => {
                if (busy) return;
                extra.hidden = failed ? false : !extra.hidden;
                failed = false;
                button.setAttribute('aria-expanded', String(!extra.hidden));
                if (extra.hidden || fetched) return;
                busy = true;
                button.setAttribute('aria-disabled', 'true');
                extra.replaceChildren(el('p', 'Consultando o PNCP…', 'panel-note'));
                try {
                  const data = await schedule(async () => {
                    return service.call(
                      'contractChild',
                      { document: detailIdentity(doc), resource, sequence: record.sequencial },
                      { signal: cardsSignal }
                    );
                  }, cardsSignal);
                  if (cardsSignal.aborted) return;
                  extra.replaceChildren();
                  if (data.fields) appendFields(extra, data.fields);
                  if (data.files) {
                    for (const file of data.files) {
                      const fileCard = el('article', undefined, 'related-card');
                      fileCard.append(el('h4', file.titulo ?? 'Arquivo sem título'));
                      appendFields(fileCard, [
                        { title: 'Tipo', value: file.tipo },
                        { title: 'Publicação', type: 'datetime', value: file.data_publicacao }
                      ]);
                      const link = safeAnchor('Baixar arquivo', file.url);
                      if (link) fileCard.append(link);
                      extra.append(fileCard);
                    }
                    if (!data.files.length) extra.append(el('p', 'Este termo não possui arquivos.', 'panel-note'));
                  }
                  fetched = true;
                  button.textContent = label;
                } catch (error) {
                  if (!cardsSignal.aborted && error.name !== 'AbortError') {
                    extra.replaceChildren(el('p', error.message, 'inline-error'));
                    failed = true;
                    button.textContent = 'Tentar novamente';
                  }
                } finally {
                  busy = false;
                  button.removeAttribute('aria-disabled');
                }
              });
            }
          } else if (resource === 'arquivos') {
            card.append(el('h4', record.titulo ?? 'Arquivo sem título'));
            showFields(card, [
              ['Tipo', record.tipo],
              ['Inclusão', time(record.data_publicacao)]
            ]);
          } else if (resource === 'historico') {
            card.append(el('h4', record.evento ?? 'Evento não informado'));
            showFields(card, [
              ['Nome', record.nome],
              ['Data/Hora do evento', time(record.data_evento)],
              ['Justificativa', record.justificativa]
            ]);
          } else {
            card.append(
              el(
                'h4',
                `${resource === 'atas' ? 'Ata' : 'Contrato/Empenho'} ${record.numero ?? '—'}${record.ano && !record.numero?.includes('/' + record.ano) ? '/' + record.ano : ''}`
              )
            );
            showFields(card, [
              ['Controle PNCP', record.numero_controle_pncp],
              ...(record.orgao_nome || record.orgao_cnpj
                ? [['Órgão', joinedValue(record.orgao_cnpj, record.orgao_nome, formatCnpj)]]
                : []),
              ...(record.unidade_nome || record.unidade_codigo
                ? [['Unidade', joinedValue(record.unidade_codigo, record.unidade_nome)]]
                : []),
              ['Assinatura', date(record.data_assinatura)],
              ['Vigência', `${date(record.vigencia_inicio)} a ${date(record.vigencia_fim)}`],
              ...(resource === 'atas'
                ? [['Cancelamento', record.data_cancelamento ? time(record.data_cancelamento) : '—']]
                : [
                    ['Fornecedor', record.fornecedor_nome],
                    ['Valor global', money(record.valor_global)]
                  ])
            ]);
          }
          if (!record.fields && resource !== 'historico') {
            const link =
              resource === 'arquivos' ? safeAnchor('Baixar arquivo', record.url) : relatedAnchor(record, resource);
            if (resource === 'contratos') {
              const portal = safeAnchor('Abrir no PNCP', record.url);
              if (portal) card.append(portal);
            }
            if (link) card.append(link);
            else if (!record.url || resource !== 'contratos')
              card.append(el('p', 'Link não disponível.', 'panel-note'));
          }
          list.append(card);
        }
        if (!result.data.length) list.append(el('p', `Nenhum registro em ${title}.`, 'panel-note'));
        const unknownTotal = result.total === null;
        heading.textContent = `${title} (${unknownTotal ? '?' : fmtInt(result.total)})`;
        updateCount(result.total, 'loaded');
        const first = result.data.length ? (page - 1) * result.size + 1 : 0,
          last = result.data.length ? first + result.data.length - 1 : 0;
        const summary = unknownTotal
          ? `${result.data.length ? `${fmtInt(result.data.length)} ${result.data.length === 1 ? 'registro' : 'registros'} nesta página` : 'Fim do histórico: nenhum registro nesta página'} · Quantidade desconhecida: contagem inconsistente do PNCP`
          : result.total === 0
            ? '0 registros'
            : `Registros ${fmtInt(first)}–${fmtInt(last)} de ${fmtInt(result.total)}`;
        setLoadStatus(status, summary + (cached ? ' · Consulta recente, há menos de um minuto.' : ''), false);
        pagination.render({ page, lastPage: unknownTotal ? null : result.total_pages, hasMore: result.has_more });
        if (pageChanged) scrollListToStart(list);
      } catch (error) {
        if (current() && error.name !== 'AbortError') {
          if (
            error.code === 'PAGE_OUT_OF_RANGE' &&
            Number.isSafeInteger(error.details?.last_page) &&
            error.details.last_page >= 1 &&
            error.details.last_page < target
          )
            return load(error.details.last_page);
          retryPage = target;
          setLoadStatus(status, error.message, false);
          retry.hidden = false;
          if (!loaded) updateCount(null, 'error');
        }
      } finally {
        if (current()) {
          pagination.setBusy(false);
          section.setAttribute('aria-busy', 'false');
        }
      }
    }
    if (detailIdentity(doc)) {
      retry.addEventListener('click', () => load(retryPage));
    } else {
      status.textContent =
        'A fonte não forneceu CNPJ, ano e sequencial originais suficientes para consultar esta listagem.';
      updateCount(null, 'unavailable');
    }
    return { section, load: () => (detailIdentity(doc) ? load(1) : Promise.resolve()) };
  }
  async function openDetails(
    doc,
    { tab = 'detalhes', sync = true, searchReady = Promise.resolve(), navigationMode = 'root' } = {}
  ) {
    const identity = detailIdentity(doc);
    if (
      navigationMode === 'linked' &&
      currentDocument &&
      state.detailSelection &&
      !sameDocument(state.detailSelection.document, identity)
    ) {
      navigation.push({ doc: currentDocument, tab: state.detailSelection.tab });
    } else if (navigationMode === 'restore') {
      const index = navigation.findLastIndex(entry => sameDocument(detailIdentity(entry.doc), identity));
      if (index >= 0) navigation.splice(index);
      else navigation.length = 0;
    } else if (navigationMode === 'root') navigation.length = 0;
    currentDocument = doc;
    $('details-back').hidden = navigation.length === 0;
    state.detailAbort?.abort();
    const token = session.next('detail');
    const detailController = new AbortController();
    state.detailAbort = detailController;
    state.detailSelection = identity ? { document: identity, tab } : null;
    const schedule = detailScheduler(),
      loads = [],
      tabs = [];
    function startLoad(entry) {
      if (!entry) return Promise.resolve();
      if (!entry.promise) entry.promise = Promise.resolve().then(entry.load);
      return entry.promise;
    }
    const dialog = $('details-dialog'),
      wasOpen = dialog.open,
      hadFocus = wasOpen && Boolean(dialog.contains?.(document.activeElement));
    const content = $('details-content');
    content.replaceChildren();
    const objectSummary = el(
      'p',
      (doc.tipo_documento === 'pcaorgao' ? doc.orgao_nome : doc.objeto_compra) ??
        (doc._detail_from_url ? 'Carregando detalhes do documento…' : 'Objeto não informado.'),
      'detail-object'
    );
    content.append(objectSummary);
    const more = el('button', 'Ver descrição completa', 'text-button detail-object-more');
    more.type = 'button';
    more.hidden = true;
    more.setAttribute('aria-haspopup', 'dialog');
    more.setAttribute('aria-controls', 'description-dialog');
    content.append(more);
    const updateSummary = () => {
      more.hidden = !(
        window.matchMedia?.('(min-width:701px)').matches && objectSummary.scrollHeight > objectSummary.clientHeight + 1
      );
    };
    const summaryObserver = window.ResizeObserver ? new window.ResizeObserver(updateSummary) : null;
    summaryObserver?.observe(objectSummary);
    detailController.signal.addEventListener(
      'abort',
      () => {
        summaryObserver?.disconnect();
        if ($('description-dialog').open) $('description-dialog').close();
      },
      { once: true }
    );
    more.addEventListener('click', () => {
      $('description-content').textContent = objectSummary.textContent;
      openDialog('description-dialog');
    });
    const kind = doc.tipo_documento,
      names = documentName(kind);
    $('details-kind').textContent = doc.titulo ?? '—';
    monitor?.favorite(doc);
    $('details-dialog').setAttribute('aria-label', `Detalhes: ${names.singular}`);
    const cycle = el('details', undefined, 'purchase-cycle');
    function showCycle(fields) {
      if (!identity || kind === 'irp') return [];
      cycle.replaceChildren(el('summary', 'Ciclo da contratação'));
      const steps = el('ol');
      for (const [type, label] of [
        ['pcaorgao', 'PCA'],
        ['edital', 'Edital'],
        ['ata', 'Ata'],
        ['contrato', 'Contrato']
      ]) {
        const step = el('li');
        const origin = fields.find(f => f.document?.type === type)?.document;
        const resource = type === 'ata' ? 'atas' : type === 'contrato' ? 'contratos' : null;
        if (kind === type) {
          step.textContent = label;
          step.setAttribute('aria-current', 'step');
        } else if (origin) step.append(internalControlAnchor(label, origin));
        else if (resource && ['edital', 'ata'].includes(kind)) {
          const view = el('button', label + 's', 'text-button');
          view.type = 'button';
          view.addEventListener('click', () =>
            activate(
              tabs.findIndex(t => t.button.dataset.resource === resource),
              true
            )
          );
          step.append(view);
        } else step.textContent = label;
        steps.append(step);
      }
      cycle.append(steps);
      if (kind === 'pcaorgao') {
        if (identity.sequencial)
          cycle.append(internalControlAnchor('PCA do órgão', { type: kind, cnpj: identity.cnpj, ano: identity.ano }));
        cycle.append(el('p', 'Consulte os itens da unidade para ver editais com controle PNCP informado.'));
      } else if (!fields.some(f => f.document?.type === 'pcaorgao')) {
        const context = fields.find(f => f.document?.type === 'edital')?.document ?? identity;
        cycle.append(
          internalControlAnchor('Consultar PCA do órgão em ' + context.ano, {
            type: 'pcaorgao',
            cnpj: context.cnpj,
            ano: context.ano
          }),
          el('p', 'Consulta por órgão e exercício. A presença no plano não confirma vínculo com este documento.')
        );
      }
      return [cycle];
    }
    const nav = el('div', undefined, 'detail-tabs');
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', `Seções: ${names.singular}`);
    content.append(nav);
    const sectionLabel = el('label', undefined, 'detail-section-choice'),
      sectionSelect = el('select'),
      sectionSpinner = el('span', undefined, 'detail-tab-spinner');
    sectionSelect.id = 'details-section';
    sectionSelect.setAttribute('aria-label', 'Seção dos detalhes');
    sectionSpinner.hidden = true;
    sectionSpinner.setAttribute('aria-hidden', 'true');
    sectionLabel.append(sectionSelect, sectionSpinner);
    content.append(sectionLabel);
    function activate(index, focus = false, write = true) {
      tabs.forEach((tab, i) => {
        tab.button.setAttribute('aria-selected', String(i === index));
        tab.button.tabIndex = i === index ? 0 : -1;
        tab.panel.hidden = i !== index;
      });
      tabs[index].onShow?.();
      if (state.detailSelection) {
        state.detailSelection.tab = tabs[index].button.dataset.resource;
        if (write) syncDetailUrl();
      }
      sectionSelect.value = tabs[index].button.dataset.resource;
      sectionSelect.setAttribute('aria-controls', tabs[index].panel.id);
      sectionSelect.setAttribute('aria-busy', tabs[index].button.getAttribute('aria-busy'));
      sectionSpinner.hidden = tabs[index].button.getAttribute('aria-busy') !== 'true';
      const entry = loads.find(item => item.resource === tabs[index].button.dataset.resource);
      refreshSelects(sectionSelect);
      if (focus) {
        tabs[index].button.focus();
        tabs[index].button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      return entry ? startLoad(entry).catch(() => {}) : Promise.resolve();
    }
    sectionSelect.addEventListener('change', () => {
      const index = tabs.findIndex(tab => tab.button.dataset.resource === sectionSelect.value);
      if (index >= 0) activate(index);
    });
    function addTab(resource, title, panel) {
      const button = el('button', title, 'detail-tab'),
        index = tabs.length;
      button.type = 'button';
      button.id = `detail-tab-${resource}`;
      button.dataset.resource = resource;
      panel.id = `detail-panel-${resource}`;
      panel.hidden = true;
      panel.tabIndex = 0;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', button.id);
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', panel.id);
      button.setAttribute('aria-selected', 'false');
      button.tabIndex = -1;
      button.addEventListener('click', () => activate(index));
      button.addEventListener('keydown', event => {
        let target;
        if (event.key === 'ArrowRight') target = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') target = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') target = 0;
        else if (event.key === 'End') target = tabs.length - 1;
        else return;
        event.preventDefault();
        activate(target, true);
      });
      const option = el('option', title);
      option.value = resource;
      sectionSelect.append(option);
      nav.append(button);
      content.append(panel);
      tabs.push({ button, panel });
      const update = (count, phase) => {
        const loading = count === null && phase === 'loading',
          deferred = phase === 'deferred';
        button.textContent = deferred
          ? title
          : loading
            ? title
            : `${title} (${count === null ? (phase === 'loaded' ? '?' : '—') : fmtInt(count)})`;
        if (loading) {
          const spinner = el('span', undefined, 'detail-tab-spinner');
          spinner.setAttribute('aria-hidden', 'true');
          button.append(spinner);
        }
        button.setAttribute('aria-label', loading ? `${title}: carregando` : button.textContent);
        button.setAttribute('aria-busy', String(loading));
        button.dataset.state = phase;
        option.textContent = deferred ? title : loading ? `${title} — carregando` : button.textContent;
        if (sectionSelect.value === resource) {
          sectionSpinner.hidden = !loading;
          sectionSelect.setAttribute('aria-busy', String(loading));
        }
      };
      update(null, 'deferred');
      return update;
    }
    const common = [
      'numero_controle_pncp',
      'orgao_nome',
      'orgao_cnpj',
      'unidade_orgao_nome_unidade',
      'unidade_orgao_codigo_unidade',
      'uf',
      'municipio_nome'
    ];
    const fieldNames =
      kind === 'pcaorgao'
        ? ['ano', 'orgao_nome', 'orgao_cnpj', 'valor_global', 'data_atualizacao_pncp', 'data_publicacao_pncp']
        : [
            ...common,
            ...(kind === 'irp'
              ? [
                  'prazo_manifestacao_interesse',
                  'tipo_item_irp',
                  'modalidade_nome',
                  'data_publicacao_pncp',
                  'permite_adesao'
                ]
              : kind === 'edital'
                ? [
                    'modalidade_nome',
                    'situacao_compra_nome_pncp',
                    'data_publicacao_pncp',
                    'data_atualizacao_pncp',
                    'valor_total_estimado',
                    'valor_total_homologado'
                  ]
                : kind === 'ata'
                  ? [
                      'modalidade_nome',
                      'data_publicacao_pncp',
                      'data_atualizacao_pncp',
                      'data_assinatura',
                      'data_inicio_vigencia',
                      'data_fim_vigencia',
                      'cancelado',
                      'permite_adesao'
                    ]
                  : [
                      'tipo_contrato_nome',
                      'fornecedor_nome',
                      'fornecedor_ni',
                      'valor_global',
                      'data_assinatura',
                      'data_inicio_vigencia',
                      'data_fim_vigencia',
                      'data_publicacao_pncp',
                      'data_atualizacao_pncp'
                    ])
          ];
    const schemaFields = source =>
      joinOrganizationFields(
        fieldNames.map(name => {
          const column = state.schema.columns_by_document[kind].find(c => c.field === name),
            value = source[name];
          return {
            field: name,
            title: column.title,
            type: column.mask === 'cpf-cnpj' ? 'cpf-cnpj' : column.mask === 'cnpj' ? 'cnpj' : column.type,
            value,
            ...(name === 'numero_controle_pncp' && value ? { url: controlLink(value) } : {})
          };
        }),
        'schema'
      );
    const indexedFields = row => row._indexedFields ?? (row._raw ? indexedDocumentFields(row._raw) : null);
    const indexed = kind === 'edital' ? indexedFields(doc) : null;
    const fields = indexed ?? schemaFields(doc);
    const detailPanel = el('section', undefined, 'detail-information');
    detailPanel.append(...showCycle(fields));
    let grid = appendFields(detailPanel, prioritizeFields(kind, fields), 'detail-grid', !doc._identity_conflict);

    const updateDetails = addTab('detalhes', 'Detalhes', detailPanel);
    updateDetails(fields.length, 'loaded');
    const forceDetails = !!(doc._detail_from_url || doc._direct_link || (kind === 'edital' && !indexed));
    if (doc._identity_conflict) {
      detailPanel.append(el('p', 'O PNCP retornou identificadores conflitantes para este documento.', 'items-status'));
    } else if (kind !== 'edital' || forceDetails) {
      const detailStatus = el('p', 'Preparando consulta dos detalhes…', 'items-status'),
        retryDetails = el('button', 'Tentar novamente', 'button small');
      retryDetails.type = 'button';
      retryDetails.hidden = true;
      detailStatus.setAttribute('role', 'status');
      detailPanel.append(detailStatus, retryDetails);
      async function loadDetails() {
        if (document.activeElement === retryDetails) detailPanel.focus({ preventScroll: true });
        retryDetails.hidden = true;
        detailStatus.hidden = false;
        detailPanel.setAttribute('aria-busy', 'true');
        updateDetails(null, 'loading');
        try {
          const data = await schedule(async () => {
            detailStatus.textContent = 'Consultando detalhes no PNCP…';
            return service.call(
              'documentDetails',
              { document: detailIdentity(doc) },
              { signal: detailController.signal }
            );
          }, detailController.signal);
          if (!session.current('detail', token)) return;
          const holder = el('div');
          grid = appendFields(holder, prioritizeFields(kind, data.fields), 'detail-grid');
          detailPanel.replaceChildren(...showCycle(data.fields), grid, detailStatus, retryDetails);
          updateDetails(data.fields.length, 'loaded');
          if (data.objeto) objectSummary.textContent = data.objeto;
          else if (doc._direct_link && !doc.objeto_compra) {
            objectSummary.textContent = 'Objeto não informado.';
            void searchReady.then(() => {
              if (!session.current('detail', token)) return;
              const object = indexedRowFor(identity)?.objeto_compra;
              if (object) {
                objectSummary.textContent = object;
                updateSummary();
              }
            });
          }
          updateSummary();
          if (forceDetails) {
            $('details-kind').textContent = data.titulo || indexedRowFor(identity)?.titulo || doc.titulo;
          }
          const total = data.fields.find(f => f.field === 'valorTotal')?.value;
          const changed =
            kind === 'pcaorgao' &&
            doc.valor_global != null &&
            total != null &&
            quantity(total) !== quantity(doc.valor_global);
          detailStatus.textContent = changed
            ? `O valor da busca (${money(doc.valor_global)}) difere do consolidado do PNCP. As atualizações podem ocorrer em momentos diferentes.`
            : '';
          detailStatus.hidden = !changed;
        } catch (error) {
          if (session.current('detail', token) && error.name !== 'AbortError') {
            if (forceDetails) {
              const row = await searchRowFor(identity, searchReady, doc, detailController.signal);
              if (!session.current('detail', token)) return;
              if (row) {
                const fallbackFields = indexedFields(row) ?? schemaFields(row);
                if (fallbackFields.length) {
                  const holder = el('div');
                  grid = appendFields(holder, prioritizeFields(kind, fallbackFields), 'detail-grid');
                  detailPanel.replaceChildren(...showCycle(fallbackFields), grid, detailStatus, retryDetails);
                }
                if (row.titulo) $('details-kind').textContent = row.titulo;
                if (row.objeto_compra) {
                  objectSummary.textContent = row.objeto_compra;
                  updateSummary();
                }
                updateDetails(fallbackFields.length || fields.length, 'loaded');
                detailStatus.textContent = 'O PNCP não retornou os detalhes completos. Exibindo os dados da busca.';
                detailStatus.hidden = false;
                retryDetails.hidden = false;
                return;
              }
            }
            detailStatus.textContent = `${error.message}${doc._detail_from_url ? ' Tente carregar os detalhes novamente.' : ' Os dados disponíveis na busca permanecem visíveis.'}`;
            if (doc._detail_from_url) objectSummary.textContent = 'Objeto indisponível.';
            retryDetails.hidden = false;
            updateDetails(null, 'error');
          }
        } finally {
          if (session.current('detail', token)) detailPanel.setAttribute('aria-busy', 'false');
        }
      }
      if (detailIdentity(doc)) {
        retryDetails.addEventListener('click', loadDetails);
        loads.push({ resource: 'detalhes', load: loadDetails });
        updateDetails(null, 'loading');
      } else {
        detailStatus.textContent =
          'A fonte não forneceu os identificadores originais para consultar os detalhes completos.';
        updateDetails(null, 'unavailable');
      }
    }
    if (kind === 'edital') {
      const section = el('section', undefined, 'items-section'),
        toolbar = el('div', undefined, 'items-toolbar'),
        retry = el('button', 'Tentar consultar itens', 'button small'),
        itemsTitle = el('h3', 'Itens da contratação');
      retry.type = 'button';
      retry.hidden = true;
      itemsTitle.tabIndex = -1;
      toolbar.append(itemsTitle, retry);
      section.append(toolbar);
      const itemStatus = el('p', 'Preparando consulta de itens…', 'items-status'),
        list = el('div', undefined, 'items-list'),
        pagination = createPagination({
          document,
          className: 'item-pager',
          label: 'Paginação de Itens',
          subject: 'Itens',
          hideSinglePage: true,
          onPageChange: itemPage
        }),
        pager = pagination.element;
      section.append(list, itemStatus, pager);
      itemStatus.setAttribute('role', 'status');
      const updateItems = addTab('itens', 'Itens', section);
      tabs.at(-1).onShow = loadPendingResults;
      let page = 1,
        retryPage = 1,
        controller = null,
        cardsController = null,
        itemsLoaded = false,
        itemSeq = 0,
        /** @type {(() => Promise<void>)[]} */
        pendingResults = [];
      // Resultados homologados: um pedido por item com resultado, feito só com a aba Itens visível
      // para não atrasar as demais abas carregadas em segundo plano.
      function loadPendingResults() {
        const loads = pendingResults;
        pendingResults = [];
        schedule.pump();
        return Promise.all(loads.map(load => load()));
      }
      function itemResultBlock(card, item, number, signal) {
        const block = el('section', undefined, 'item-results'),
          status = el('p', 'Resultado homologado: aguardando consulta.', 'items-status item-results-status'),
          retryResult = el('button', 'Tentar consultar o resultado', 'button small');
        block.setAttribute('aria-label', `Resultado do item ${item.numeroItem}`);
        status.setAttribute('role', 'status');
        retryResult.type = 'button';
        retryResult.hidden = true;
        block.append(el('h5', 'Resultado homologado'), status, retryResult);
        card.append(block);
        async function load() {
          if (signal.aborted) return;
          // Ocultar o botão focado levaria o foco ao body; ele passa ao bloco do resultado.
          if (document.activeElement === retryResult) {
            block.tabIndex = -1;
            block.focus();
          }
          retryResult.hidden = true;
          setLoadStatus(status, 'Consultando o resultado no PNCP…', true);
          block.setAttribute('aria-busy', 'true');
          try {
            const result = await schedule(
              () =>
                service.call(
                  'itemResults',
                  { document: { type: 'edital', ...doc._purchase }, item: number },
                  { signal }
                ),
              signal,
              { low: true, canRun: () => !section.hidden }
            );
            if (signal.aborted) return;
            block.querySelector('.item-results-list')?.remove();
            if (result.data.length) {
              status.hidden = true;
              block.append(
                renderItemResults(
                  el,
                  result.data,
                  item.valorUnitarioEstimado,
                  /desconto/i.test(item.criterioJulgamentoNome ?? '')
                )
              );
            } else setLoadStatus(status, 'O PNCP ainda não publicou o resultado deste item.', false);
          } catch (error) {
            if (!signal.aborted && error.name !== 'AbortError') {
              setLoadStatus(status, `Não foi possível consultar o resultado. ${error.message}`, false);
              retryResult.hidden = false;
            }
          } finally {
            if (!signal.aborted) block.setAttribute('aria-busy', 'false');
          }
        }
        retryResult.addEventListener('click', load);
        return load;
      }
      async function itemPage(target) {
        controller?.abort();
        controller = new AbortController();
        const request = ++itemSeq;
        const current = () =>
            session.current('detail', token) && request === itemSeq && !detailController.signal.aborted,
          pageChanged = itemsLoaded && target !== page;
        if (document.activeElement === retry) itemsTitle.focus({ preventScroll: true });
        retry.hidden = true;
        pagination.setBusy(true);
        setLoadStatus(itemStatus, 'Consultando itens no PNCP…', itemsLoaded);
        section.setAttribute('aria-busy', 'true');
        if (!itemsLoaded) updateItems(null, 'loading');
        try {
          const p = doc._purchase,
            requestSignal = AbortSignal.any([detailController.signal, controller.signal]);
          const result = await schedule(async () => {
            return service.call(
              'details',
              { document: { type: 'edital', ...p }, page: target, size: DETAIL_PAGE_SIZE },
              { signal: requestSignal }
            );
          }, requestSignal);
          if (!current()) return;
          page = result.page;
          cardsController?.abort();
          cardsController = new AbortController();
          const cardsSignal = AbortSignal.any([detailController.signal, cardsController.signal]);
          list.replaceChildren();
          pendingResults = [];
          itemsLoaded = true;
          updateItems(result.total_items, 'loaded');
          for (const item of result.data) {
            const card = el('article', undefined, 'item-card'),
              unit = typeof item.unidadeMedida === 'string' ? item.unidadeMedida.trim() : '';
            card.append(
              el('h4', `Item ${item.numeroItem ?? '—'}`),
              el('p', item.descricao ?? 'Descrição não informada.'),
              el(
                'div',
                `${item.materialOuServico === 'S' ? 'Serviço' : item.materialOuServico === 'M' ? 'Material' : 'Tipo não informado'} · ${item.situacaoCompraItemNome ?? 'Situação não informada'} · Catálogo: ${item.catalogo?.nome ?? '—'} / ${item.catalogoCodigoItem ?? '—'}`,
                'item-meta'
              )
            );
            const values = el('dl', undefined, 'item-values');
            for (const [label, value] of [
              ['Quantidade', quantity(item.quantidade) + (unit && item.quantidade != null ? ' ' + unit : '')],
              ['Valor unitário estimado', money(item.valorUnitarioEstimado)],
              ['Valor total estimado', money(item.valorTotal)]
            ]) {
              const field = el('div');
              field.append(el('dt', label), el('dd', value));
              values.append(field);
            }
            card.append(values);
            if (item.temResultado === true) {
              const number = queryableItemNumber(item.numeroItem);
              if (number !== null) pendingResults.push(itemResultBlock(card, item, number, cardsSignal));
            }
            list.append(card);
          }
          if (!result.data.length) list.append(el('p', 'Esta contratação não possui itens.', 'panel-note'));
          if (!section.hidden) loadPendingResults();
          const first = result.data.length ? (page - 1) * result.size + 1 : 0,
            last = result.data.length ? first + result.data.length - 1 : 0;
          itemsTitle.textContent = `Itens da contratação (${fmtInt(result.total_items)})`;
          setLoadStatus(
            itemStatus,
            result.total_items === 0
              ? '0 itens'
              : `Itens ${fmtInt(first)}–${fmtInt(last)} de ${fmtInt(result.total_items)}`,
            false
          );
          pagination.render({ page, lastPage: result.total_pages, hasMore: result.has_more });
          if (pageChanged) scrollListToStart(list);
        } catch (error) {
          if (current() && error.name !== 'AbortError') {
            if (
              error.code === 'PAGE_OUT_OF_RANGE' &&
              Number.isSafeInteger(error.details?.last_page) &&
              error.details.last_page >= 1 &&
              error.details.last_page < target
            )
              return itemPage(error.details.last_page);
            retryPage = target;
            setLoadStatus(itemStatus, error.message, false);
            retry.hidden = false;
            if (!itemsLoaded) updateItems(null, 'error');
          }
        } finally {
          if (current()) {
            pagination.setBusy(false);
            section.setAttribute('aria-busy', 'false');
          }
        }
      }
      if (!doc._purchase) {
        itemStatus.textContent =
          'A fonte não forneceu CNPJ, ano e sequencial originais suficientes para consultar itens.';
        updateItems(null, 'unavailable');
      } else {
        retry.addEventListener('click', () => itemPage(retryPage));
        loads.push({ resource: 'itens', load: () => itemPage(1) });
      }
    }
    const sections = {
      irp: [
        ['itens', 'Itens'],
        ['arquivos', 'Arquivos'],
        ['historico', 'Histórico']
      ],
      pcaorgao: identity?.sequencial
        ? [['itens', 'Itens planejados']]
        : [
            ['unidades', 'Unidades'],
            ['categorias', 'Categorias']
          ],
      edital: [
        ['arquivos', 'Arquivos'],
        ['atas', 'Atas de Registro de Preço'],
        ['contratos', 'Contratos/Empenhos'],
        ['historico', 'Histórico']
      ],
      ata: [
        ['partesenvolvidas', 'Partes envolvidas'],
        ['contratos', 'Contratos'],
        ['arquivos', 'Arquivos'],
        ['historico', 'Histórico']
      ],
      contrato: [
        ['empenhos', 'Empenhos'],
        ['instrumentocobranca', 'Instrumentos de cobrança'],
        ['termos', 'Termos'],
        ['arquivos', 'Arquivos'],
        ['historico', 'Histórico']
      ]
    };
    for (const [resource, title] of sections[kind]) {
      /** @type {(count: any, phase: any) => void} */
      let updateCount = () => {};
      const related = relatedSection(resource, title, doc, token, detailController.signal, schedule, (count, phase) =>
        updateCount(count, phase)
      );
      updateCount = addTab(resource, title, related.section);
      if (!detailIdentity(doc)) updateCount(null, 'unavailable');
      loads.push({ resource, load: related.load });
    }
    state.detailActivate = (resource, focus = false) =>
      activate(
        Math.max(
          0,
          tabs.findIndex(tab => tab.button.dataset.resource === resource)
        ),
        focus,
        false
      );
    state.detailActivate(tab);
    openDialog('details-dialog');
    if (wasOpen && (navigationMode === 'linked' || hadFocus))
      ($('details-back').hidden ? dialog.querySelector('.close-dialog') : $('details-back'))?.focus({
        preventScroll: true
      });
    if (sync) syncDetailUrl();
    // Start the visible tab first; the remaining first pages continue in background.
    const priority = [tab, 'detalhes', 'itens', ...sections[kind].map(([resource]) => resource)],
      seen = new Set(),
      ordered = [];
    for (const resource of priority) {
      const entry = loads.find(item => item.resource === resource);
      // O histórico de IRP pode levar mais de um minuto, mesmo com poucos eventos.
      if (kind === 'irp' && resource === 'historico' && tab !== resource) continue;
      if (entry && !seen.has(entry)) {
        seen.add(entry);
        ordered.push(entry);
      }
    }
    const connection = window.navigator?.connection,
      backgroundPrefetch =
        connection?.saveData !== true &&
        !['slow-2g', '2g'].includes(connection?.effectiveType || '') &&
        window.matchMedia?.('(prefers-reduced-data: reduce)')?.matches !== true;
    if (backgroundPrefetch) await Promise.all(ordered.map(startLoad));
    else
      await Promise.all(
        ordered.filter(entry => entry.resource === tab || entry.resource === 'detalhes').map(startLoad)
      );
  }
  return { open: openDetails, close: closeDetails, restore: restoreDetailSelection };
}
