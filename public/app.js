import { createFilterOptionsCache } from '../src/browser/filter-options-cache.js';
import { readQueryUrl, writeQueryUrl } from '../src/browser/query-url.js';
import { readDetailUrl, writeDetailUrl } from '../src/browser/detail-url.js';
import { indexedDocumentFields } from '../src/document-details.js';
import { createResultsTable } from './results-table.js';
import { paginationIcons } from './pagination.js';
import { initializeMobileLayout } from './mobile-layout.js';
import { initializeSelectMenus } from './select-menu.js';
import { fmtInt, createCellRenderer, filterValueText, deadlineSoon } from './format.js';
import { createColumnLayout } from './column-layout.js';
import { createTooltips } from './tooltips.js';
import { createDetailsPanel } from './details-panel.js';
import { createFiltersPanel } from './filters-panel.js';
import { createMonitor } from './monitor.js';
import { initializeSearchLibrary } from './search-library.js';
import { createMunicipalityCatalog, fetchMunicipalityCatalog } from './municipality-catalog.js';
import { createSession } from './session.js';
import { createProgressEstimator } from './progress.js';

/** @typedef {import('../types/contracts.js').SearchQuery} SearchQuery */
/** @typedef {import('../types/contracts.js').SearchResult} SearchResult */
/** @typedef {import('../types/contracts.js').DetailSelection} DetailSelection */

export function createApplicationUI(
  service,
  {
    document = globalThis.document,
    window = globalThis.window,
    tableFactory = createResultsTable,
    optionsCacheSettings = {},
    schedule = globalThis.setTimeout,
    municipalityCatalog = createMunicipalityCatalog(
      fetchMunicipalityCatalog((input, init) => window.fetch(input, init))
    )
  } = {}
) {
  // Elementos variam entre input, select, button e dialog; os contratos do DOM
  // são verificados nos testes de navegador, não pelo verificador de tipos.
  /** @param {string} id @returns {any} */
  const $ = id => document.getElementById(id);
  /** @param {string} tag @param {string} [text] @param {string} [className] @returns {any} */
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const clone = value => structuredClone(value);
  const documentName = (type = state.query.document_type) => state.schema.document_types.find(d => d.id === type);
  const TABLE_PAGE_SIZE = 100;
  // Mesmo limite do Worker (src/full-export.js), repetido para não levar o módulo ao bundle da interface.
  const FULL_EXPORT_LIMIT = 100;
  const RESULT_CACHE_TTL = 30000;
  const RESULT_CACHE_LIMIT = 20;
  const filterHeaderIcon =
    '<svg class="header-filter-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16"/><path d="M7 12h10"/><path d="M10 17h4"/></svg>';
  const filterLabel = name => {
    const cap = state.schema.capabilities.find(c => c.name === name);
    return cap?.labels_by_document?.[state.query?.document_type] || cap?.label || name;
  };
  // Estado compartilhado. Cada módulo altera somente os campos que possui:
  // - app.js: schema, query, lastQuery, lastResult, table, placeholder, abort, status, exportAbort, mobileView, resultCache;
  // - filters-panel.js: draft, domains, domainAbort, legalAbort, legalPending, legalError (reiniciados por filters.reset());
  // - details-panel.js: detailAbort, detailSelection, detailActivate (reiniciados por details.close()).
  // Os demais módulos apenas leem esses campos.
  const state = {
    schema: null,
    query: /** @type {SearchQuery | null} */ (null),
    lastQuery: /** @type {SearchQuery | null} */ (null),
    lastResult: /** @type {SearchResult | null} */ (null),
    table: null,
    placeholder: null,
    abort: null,
    status: 'idle',
    draft: /** @type {SearchQuery | null} */ (null),
    domains: {},
    domainAbort: null,
    legalAbort: null,
    legalPending: false,
    legalError: false,
    detailAbort: null,
    detailSelection: /** @type {DetailSelection | null} */ (null),
    detailActivate: null,
    exportAbort: null,
    mobileView: 'cards',
    resultCache: /** @type {Map<string, import('../types/contracts.js').ResultCacheEntry>} */ (new Map())
  };
  const session = createSession();
  let filterOptionsCache;
  let selectMenus;
  let urlError = null,
    tableReady = false,
    queryRequested = false,
    exportWarning = false,
    exportFull = false,
    /** Controle que iniciou a consulta; recebe o foco de volta quando ela termina. */
    searchFocusReturn = null,
    hydrateAbort = null,
    labelCriteria = null,
    lastWidth = window.innerWidth;
  const toolbarButtonIds = [
    'theme-button',
    'search-help-button',
    'search-button',
    'cancel-button',
    'filters-button',
    'clear-button',
    'refresh-button',
    'columns-button',
    'export-button',
    'cancel-export-button'
  ];
  const renderCell = createCellRenderer(el);
  const columnLayout = createColumnLayout({ window, state });
  const tooltips = createTooltips({ window, state, $, toolbarButtonIds });
  const monitor = createMonitor({ window, $, el, state });
  const details = createDetailsPanel({
    monitor,
    document,
    window,
    service,
    state,
    session,
    $,
    el,
    documentName,
    openDialog,
    syncDetailUrl,
    refreshSelects: node => selectMenus?.refresh(node)
  });
  const filters = createFiltersPanel({
    document,
    window,
    service,
    state,
    session,
    $,
    el,
    documentName,
    openDialog,
    updateFilterChips,
    refreshSelects: node => selectMenus?.refresh(node),
    getCache: () => filterOptionsCache,
    municipalities: municipalityCatalog
  });
  function resultCacheKey(query) {
    return writeQueryUrl('https://cache.invalid/', query, state.schema);
  }
  const criteriaKey = query => resultCacheKey({ ...query, page: 1 });
  function labelSignal(query) {
    const key = criteriaKey(query);
    if (labelCriteria?.key !== key || labelCriteria.controller.signal.aborted) {
      labelCriteria?.controller.abort();
      labelCriteria = { key, controller: new AbortController() };
    }
    return labelCriteria.controller.signal;
  }
  function takeCachedResult(query) {
    const key = resultCacheKey(query),
      entry = state.resultCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at >= RESULT_CACHE_TTL) {
      state.resultCache.delete(key);
      return null;
    }
    state.resultCache.delete(key);
    state.resultCache.set(key, entry);
    return entry.result;
  }
  /** @param {SearchResult} result @returns {SearchResult} */
  function cacheableResult(result) {
    return {
      ...result,
      data: result.data.map(row => {
        if (!row._raw) return row;
        const { _raw, ...lean } = row;
        return { ...lean, _indexedFields: indexedDocumentFields(_raw) };
      })
    };
  }
  function pruneResultCache(criteria, outdated) {
    const at = Date.now();
    for (const [key, entry] of state.resultCache)
      if (at - entry.at >= RESULT_CACHE_TTL || (entry.criteria === criteria && outdated(entry.result)))
        state.resultCache.delete(key);
  }
  function syncQueryUrl(query, mode) {
    const href = window.location?.href;
    if (href) syncDetailUrl(mode, writeQueryUrl(href, query, state.schema));
  }
  function syncDetailUrl(mode = 'push', base = window.location?.href) {
    if (!base || !window.history) return;
    const href = writeDetailUrl(base, state.detailSelection);
    if (href !== window.location.href)
      window.history[mode === 'replace' ? 'replaceState' : 'pushState'](null, '', href);
  }
  function readLocationState() {
    const href = new URL(window.location.href),
      selection = readDetailUrl(href.href);
    if (selection && !href.searchParams.has('tipos_documento'))
      href.searchParams.set('tipos_documento', selection.document.type);
    return { query: readQueryUrl(href.href, state.schema, TABLE_PAGE_SIZE), selection };
  }
  function invalidQueryUrl(error) {
    hydrateAbort?.abort();
    labelCriteria?.controller.abort();
    urlError = error;
    status('error');
    $('retry-button').hidden = true;
    $('clear-button').hidden = false;
    notice(
      `Parâmetros inválidos na URL: ${error.message} Corrija o link ou ajuste os critérios e pesquise novamente.`,
      'error'
    );
  }
  // As regiões vivas permanecem na árvore acessível: anúncios em contêineres que
  // acabaram de deixar de ser ocultos costumam ser ignorados pelos leitores de tela.
  function announce(message, urgent = false) {
    const live = $('notice-live'),
      alert = $('notice-alert');
    if (!live || !alert) return;
    live.textContent = '';
    alert.textContent = '';
    if (message) (urgent ? alert : live).textContent = message;
  }
  function notice(message, kind = '') {
    $('notice-message').textContent = message;
    $('notice').className = 'notice ' + kind;
    $('notice').hidden = !message;
    announce(message, kind === 'error');
  }
  function setMobileView(view) {
    if (!['cards', 'table'].includes(view)) return;
    state.mobileView = view;
    state.table?.setMobileView?.(view);
    const button = $('mobile-view-button');
    if (!button) return;
    const next = view === 'cards' ? 'table' : 'cards',
      label = next === 'table' ? 'Ver como tabela' : 'Ver como cartões';
    button.setAttribute('aria-label', label);
    button.dataset.view = next;
  }
  function setConnectivity(message, kind = 'warning') {
    if (kind !== 'offline' && window.navigator?.onLine === false) return;
    const node = $('connectivity-notice');
    if (!node) return;
    node.textContent = message;
    node.dataset.kind = kind;
    node.hidden = !message;
    if (message) announce(message, kind === 'offline');
  }
  function updateOnlineStatus() {
    if (window.navigator?.onLine === false)
      setConnectivity('Sem conexão. Verifique a rede para consultar o PNCP.', 'offline');
    else if ($('connectivity-notice')?.dataset.kind === 'offline') setConnectivity('');
  }
  function isMobileViewport() {
    return window.matchMedia?.('(max-width:700px)')?.matches === true;
  }
  function exportMenuOpen() {
    return $('export-menu')?.matches?.(':popover-open') === true;
  }
  function closeExportMenu() {
    const menu = $('export-menu');
    if (exportMenuOpen()) menu.hidePopover();
    $('export-button').setAttribute('aria-expanded', 'false');
  }
  function exportTrigger() {
    return isMobileViewport() ? $('more-actions-button') : $('export-button');
  }
  function positionExportMenu() {
    const menu = $('export-menu'),
      anchor = exportTrigger();
    if (!menu || !anchor) return;
    const anchorRect = anchor.getBoundingClientRect(),
      viewportWidth = window.innerWidth;
    const width = menu.getBoundingClientRect().width || parseFloat(window.getComputedStyle?.(menu).width) || 290;
    menu.style.top = `${anchorRect.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(anchorRect.right - width, viewportWidth - width - 8))}px`;
    menu.style.right = 'auto';
    menu.style.maxHeight = `${Math.max(120, (window.visualViewport?.height || window.innerHeight) - anchorRect.bottom - 14)}px`;
  }
  function enabledExportOptions() {
    return [
      $('export-all-button'),
      $('export-page-button'),
      $('export-excel-button'),
      $('export-items-button'),
      $('export-full-button')
    ].filter(option => option && !option.disabled);
  }
  function updateExportButton() {
    const exportButton = $('export-button'),
      cancelButton = $('cancel-export-button'),
      allButton = $('export-all-button'),
      pageButton = $('export-page-button'),
      fullButton = $('export-full-button'),
      mobileAll = $('mobile-export-all-button'),
      mobilePage = $('mobile-export-page-button'),
      mobileFull = $('mobile-export-full-button'),
      desktop = !cancelButton.closest?.('#more-actions'),
      exportHadFocus = [exportButton, ...enabledExportOptions()].includes(document.activeElement),
      cancelHadFocus = document.activeElement === cancelButton;
    const busy = !!state.exportAbort,
      ready = ['success', 'empty'].includes(state.status),
      hasPage = !!state.lastResult?.data?.length,
      total = state.lastResult?.total ?? 0,
      fullReady = ready && total > 0 && total <= FULL_EXPORT_LIMIT;
    exportButton.disabled = allButton.disabled = mobileAll.disabled = busy || !ready;
    fullButton.disabled = mobileFull.disabled = busy || !fullReady;
    for (const prefix of ['', 'mobile-']) {
      const items = $(prefix + 'export-items-button');
      items.hidden = !['irp', 'pcaorgao'].includes(state.query?.document_type);
      items.disabled = items.hidden || busy || !fullReady;
      items.setAttribute('aria-busy', String(busy));
      $(prefix + 'export-excel-button').setAttribute('aria-busy', String(busy));
      $(prefix + 'export-excel-button').disabled = busy || !fullReady;
    }
    pageButton.disabled = mobilePage.disabled = busy || !ready || !hasPage;
    for (const button of [exportButton, mobileAll, mobilePage, mobileFull])
      button.setAttribute('aria-busy', String(busy));
    cancelButton.hidden = !busy;
    const cancelTip = $('cancel-export-button-tooltip'),
      exportTip = $('export-button-tooltip');
    if (!busy) cancelTip.hidden = true;
    const cancelLabel = busy && exportFull ? 'Cancelar exportação' : 'Cancelar CSV';
    cancelButton.setAttribute('aria-label', cancelLabel);
    cancelTip.textContent = cancelLabel;
    exportTip.textContent = busy
      ? exportFull
        ? 'Gerando exportação completa…'
        : 'Consultando e gerando CSV…'
      : 'Exportar';
    if (busy) exportTip.hidden = true;
    exportButton.setAttribute(
      'aria-label',
      busy ? (exportFull ? 'Gerando exportação completa' : 'Gerando CSV') : 'Exportar'
    );
    if (busy || !ready) closeExportMenu();
    if (busy && desktop && exportHadFocus) cancelButton.focus({ preventScroll: true });
    else if (!busy && desktop && cancelHadFocus) {
      if (!exportButton.disabled) exportButton.focus({ preventScroll: true });
      else if (state.status === 'loading') {
        searchFocusReturn = $('search-button');
        $('cancel-button').focus({ preventScroll: true });
      } else if (!$('search-button').hidden) $('search-button').focus({ preventScroll: true });
    }
  }
  function status(value) {
    const searchHadFocus = ['search-button', 'refresh-button', 'retry-button'].map($).includes(document.activeElement)
        ? document.activeElement
        : null,
      cancelHadFocus = document.activeElement === $('cancel-button');
    state.status = value;
    const busy = value === 'loading';
    $('table-loader').hidden = !busy;
    $('results-table').setAttribute('aria-busy', String(busy));
    $('results-table').inert = busy;
    state.table?.setStatus(value);
    if (busy) {
      tooltips.hideTooltips();
      $('result-status').textContent = '';
      const query = state.query;
      const label = documentName(query.document_type).plural;
      $('table-loader-title').textContent =
        query.page > 1
          ? `Carregando página ${fmtInt(query.page)}`
          : state.lastResult
            ? `Atualizando ${label}`
            : `Carregando ${label}`;
      $('table-loader-message').textContent = 'Consultando o PNCP. Aguarde um instante.';
    }
    $('search-button').hidden = busy;
    $('cancel-button').hidden = !busy;
    $('retry-button').hidden = value !== 'error';
    $('retry-button').textContent = 'Tentar novamente';
    delete $('retry-button').dataset.page;
    if (!busy) $('cancel-button-tooltip').hidden = true;
    $('refresh-button').disabled = !state.lastQuery || busy;
    updateExportButton();
    if (busy && searchHadFocus) {
      searchFocusReturn = searchHadFocus;
      $('cancel-button').focus({ preventScroll: true });
    } else if (
      !busy &&
      (searchFocusReturn || cancelHadFocus) &&
      (cancelHadFocus || document.activeElement === $('cancel-button') || document.activeElement === document.body)
    ) {
      // Um controle oculto (ex.: no popover Mais já fechado) devolve o foco a Pesquisar.
      const target = searchFocusReturn;
      searchFocusReturn = null;
      (target?.getClientRects().length && !target.disabled ? target : $('search-button')).focus({
        preventScroll: true
      });
    } else if (!busy) searchFocusReturn = null;
  }
  function openDialog(id) {
    tooltips.hideTooltips();
    const dialog = $(id);
    if (!dialog.open) dialog.showModal();
  }
  function closeDialog(dialog) {
    dialog.close();
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') tooltips.hideTooltips();
  });
  for (const dialog of document.querySelectorAll('dialog')) {
    let backdropDown = false;
    const outside = event => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    dialog.addEventListener('close', () =>
      document.querySelectorAll('[role="tooltip"]').forEach(tooltip => tooltip.setAttribute('hidden', ''))
    );
    dialog.addEventListener('pointerdown', event => {
      backdropDown = event.target === dialog && outside(event);
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog && backdropDown && outside(event)) closeDialog(dialog);
      backdropDown = false;
    });
    dialog
      .querySelectorAll('.close-dialog')
      .forEach(button => button.addEventListener('click', () => closeDialog(dialog)));
  }
  function updateCriteria() {
    const q = state.query,
      order = $('order');
    order.replaceChildren();
    for (const value of state.schema.orders_by_document[q.document_type]) {
      const option = el('option', state.schema.order_labels[value]);
      option.value = value;
      order.append(option);
    }
    order.value = q.order;
    $('document-type').value = q.document_type;
    $('status').value = q.status;
    if (tableReady || !$('search').value) $('search').value = q.q;
    const count = Object.keys(q.pncp_filters).length + (q.status === 'todos' ? 0 : 1),
      filterLabelText = count ? `Filtros (${fmtInt(count)} ${count === 1 ? 'ativo' : 'ativos'})` : 'Filtros';
    $('filter-count').hidden = !count;
    $('filter-count').textContent = String(count);
    $('clear-button').hidden = !count && !q.q;
    $('filters-button').setAttribute('aria-label', filterLabelText);
    $('filters-button-tooltip').textContent = filterLabelText;
    if ($('clear-button').hidden) $('clear-button-tooltip').hidden = true;
    updateFilterChips();
    selectMenus?.refresh();
  }
  function updateFilterChips() {
    const q = state.query;
    $('native-chips').replaceChildren();
    for (const [key, value] of Object.entries(q.pncp_filters)) {
      const cap = state.schema.capabilities.find(c => c.name === key);
      // Filtros com domínio mostram o nome da opção, com uma ou várias escolhas (ex.: Tipo de item: Serviço).
      const label = Array.isArray(value)
        ? [
            ...new Map(value.map(id => [id.replace(/\s+/g, ' ').trim(), filters.optionLabel(key, id).trim()])).values()
          ].join(', ')
        : cap?.domain
          ? filters.optionLabel(key, String(value))
          : filterValueText(cap, value);
      $('native-chips').append(el('span', `${filterLabel(key)}: ${label}`, 'filter-chip'));
    }
  }
  async function hydrateDomains() {
    hydrateAbort?.abort();
    if (!filterOptionsCache || !Object.keys(state.query.pncp_filters).length) return;
    const controller = new AbortController();
    hydrateAbort = controller;
    const { signal } = controller;
    const { document_type: type, pncp_filters: applied } = state.query;
    const normatives = applied.normativos_base;
    const caps = state.schema.capabilities.filter(cap => cap.domain && !cap.reserved && cap.documents.includes(type));
    const activeDomains = new Set(
      Object.keys(applied)
        .map(name => caps.find(cap => cap.name === name)?.domain)
        .filter(Boolean)
    );
    const fields = caps.filter(cap => activeDomains.has(cap.domain));
    const requests = [
      { type },
      ...fields.map(cap => ({
        type,
        field: cap.name,
        ...(cap.name === 'amparos_legais' && Array.isArray(normatives) && normatives.length ? { normatives } : {})
      }))
    ];
    for (const request of requests) {
      if (signal.aborted) return;
      try {
        const domains = await filterOptionsCache.get(request, { signal });
        if (signal.aborted || state.query?.document_type !== type) return;
        if (String(request.normatives) !== String(state.query.pncp_filters.normativos_base))
          delete domains.filters.amparos_legais;
        filters.mergeDomains(domains.filters);
      } catch {
        /* As opções continuam indisponíveis; os filtros seguem funcionando. */
      }
    }
    if (signal.aborted) return;
    const query = state.query;
    const labels = labelSignal(query);
    await filters.resolveLabels(query, labels);
    if (!signal.aborted && !labels.aborted) updateFilterChips();
  }
  function renderCard(doc) {
    const content = el('div'),
      heading = el('h2'),
      open = el('button', doc.titulo || 'Documento sem título', 'result-card-open');
    open.type = 'button';
    open.setAttribute('aria-label', `Ver detalhes: ${doc.titulo || 'documento'}`);
    heading.append(open);
    const object = el('p', doc.objeto_compra || 'Objeto não informado.', 'result-card-object');
    const organ = el('p', doc.orgao_nome || 'Órgão não informado.', 'result-card-organ');
    const location = el(
      'p',
      [doc.municipio_nome, doc.uf].filter(Boolean).join(' / ') || 'Local não informado.',
      'result-card-location'
    );
    if (doc.tipo_documento === 'pcaorgao') content.append(heading, organ);
    else content.append(heading, object, organ, location);
    const fields = el('dl', undefined, 'result-card-values'),
      kind = doc.tipo_documento;
    const names =
      kind === 'irp'
        ? ['prazo_manifestacao_interesse', 'tipo_item_irp']
        : kind === 'pcaorgao'
          ? ['valor_global', 'data_atualizacao_pncp']
          : kind === 'edital'
            ? ['valor_total_estimado', 'data_publicacao_pncp']
            : kind === 'contrato'
              ? ['valor_global', 'data_inicio_vigencia']
              : ['data_inicio_vigencia', 'data_fim_vigencia'];
    if (['edital', 'contrato'].includes(kind) && !doc.cancelado && deadlineSoon(doc.data_fim_vigencia))
      names.push('data_fim_vigencia');
    for (const name of names) {
      const column = state.schema.columns_by_document[kind].find(column => column.field === name),
        pair = el('div'),
        value = el('dd');
      value.append(renderCell(doc[name], column, doc));
      pair.append(el('dt', column.title), value);
      fields.append(pair);
    }
    content.append(fields);
    if (kind === 'edital')
      content.append(renderCell(doc.situacao_compra_nome_pncp, { field: 'situacao_compra_nome_pncp' }));
    else if (kind === 'ata' && doc.cancelado !== null && doc.cancelado !== undefined)
      content.append(el('span', doc.cancelado ? 'Cancelada' : 'Não cancelada', 'status-cell'));
    return content;
  }
  function columnAction(field, action) {
    const definition = state.schema.columns.find(column => column.field === field);
    if (!definition) return;
    if (action === 'filter' && (definition.domain || definition.native_range)) return filters.open(definition);
    const order = definition.native_order?.[action];
    if (order) return execute(order);
  }
  function hasActiveCriteria(query) {
    return !!(query.q || query.status !== 'todos' || Object.keys(query.pncp_filters).length);
  }
  function renderPlaceholder(query, empty) {
    state.placeholder.replaceChildren(
      el(
        'p',
        empty
          ? `Nenhum registro encontrado em ${documentName(query.document_type).label}.`
          : 'Informe uma pesquisa e consulte os documentos do PNCP.'
      )
    );
    if (!empty) return;
    const actions = el('div', undefined, 'empty-actions');
    if (hasActiveCriteria(query)) {
      const clear = el('button', 'Limpar filtros', 'button');
      clear.type = 'button';
      clear.addEventListener('click', () => {
        state.query = defaultQuery();
        updateCriteria();
        execute();
      });
      actions.append(clear);
    }
    const refresh = el('button', 'Atualizar', 'button');
    refresh.type = 'button';
    refresh.addEventListener('click', refreshResults);
    actions.append(refresh);
    state.placeholder.append(actions);
  }
  /** @param {SearchResult} result @param {SearchQuery} query @param {AbortSignal} labels */
  function renderResult(result, query, labels, fresh = true) {
    state.lastQuery = clone(query);
    state.lastResult = result;
    void filters.resolveLabels(query, labels, result.data).then(() => {
      if (!labels.aborted) updateFilterChips();
    });
    setConnectivity('');
    $('result-info').hidden = false;
    renderPlaceholder(query, result.data.length === 0);
    state.table.setSortOrder?.(query.order);
    const first = result.data.length ? (result.page - 1) * result.size + 1 : 0;
    const last = result.data.length ? first + result.data.length - 1 : 0;
    $('result-range').textContent = `Exibindo ${fmtInt(first)}-${fmtInt(last)} de `;
    $('result-range').hidden = false;
    const names = documentName(query.document_type);
    $('result-title').textContent = `${fmtInt(result.total)} ${names[result.total === 1 ? 'singular' : 'plural']}`;
    $('result-status').textContent = result.data.length
      ? `${fmtInt(result.total)} ${names[result.total === 1 ? 'singular' : 'plural']}. Exibindo ${fmtInt(first)} a ${fmtInt(last)}.`
      : `Nenhum registro encontrado em ${names.label}.`;
    const windowWarning = result.warnings.find(w => w.code === 'WINDOW_LIMITED');
    $('window-warning').hidden = !windowWarning;
    $('window-warning-tooltip').textContent = windowWarning?.message || '';
    tooltips.hideWindowTooltip();
    const warnings = result.warnings.filter(w => w.code !== 'WINDOW_LIMITED').map(w => w.message);
    const changes = fresh && monitor.observe(query, result);
    if (changes) warnings.push(changes);
    if (exportWarning) warnings.push('A exportação em andamento foi cancelada pela nova consulta.');
    exportWarning = false;
    notice(warnings.join('\n'), warnings.length ? 'warning' : '');
    state.table.renderPage({ rows: result.data, page: result.page, pageSize: result.size, lastPage: result.last_page });
    status(result.data.length ? 'success' : 'empty');
  }
  async function loadResultsPage(targetPage, mode = 'push', cache = false) {
    if (!state.query) return { data: [], last_page: 1, last_row: 0 };
    queryRequested = true;
    const query = clone(state.query);
    query.page = Number(targetPage || 1);
    query.size = TABLE_PAGE_SIZE;
    state.query.page = query.page;
    const labels = labelSignal(query);
    urlError = null;
    const supersededExport = !!state.exportAbort;
    state.abort?.abort();
    state.exportAbort?.abort();
    session.next('export');
    state.exportAbort = null;
    if (supersededExport) exportWarning = true;
    const seq = session.next('query');
    const cached = cache ? takeCachedResult(query) : null;
    if (cached) {
      state.abort = null;
      syncQueryUrl(query, mode);
      renderResult(cached, query, labels, false);
      return cached;
    }
    const controller = new AbortController();
    state.abort = controller;
    if (!state.lastResult) state.table.setSortOrder?.(query.order);
    status('loading');
    notice('');
    try {
      syncQueryUrl(query, mode);
      const result = /** @type {SearchResult} */ (
        await service.call('execute', { query }, { signal: controller.signal })
      );
      if (!session.current('query', seq)) throw new DOMException('Resposta anterior descartada.', 'AbortError');
      const criteria = criteriaKey(query);
      pruneResultCache(criteria, cached => !cache || cached.total !== result.total);
      state.resultCache.set(resultCacheKey(query), { at: Date.now(), criteria, result: cacheableResult(result) });
      if (state.resultCache.size > RESULT_CACHE_LIMIT) state.resultCache.delete(state.resultCache.keys().next().value);
      renderResult(result, query, labels);
      return result;
    } catch (error) {
      if (session.current('query', seq)) {
        exportWarning = false;
        if (error.name === 'AbortError') {
          status('cancelled');
          notice('Consulta cancelada. Nenhum novo resultado foi aplicado.', 'warning');
        } else {
          status('error');
          if (error.code === 'PAGE_OUT_OF_RANGE') {
            const page = error.details?.last_page;
            if (Number.isSafeInteger(page) && page > 0 && page < query.page) {
              pruneResultCache(criteriaKey(query), cached => cached.last_page > page);
              $('retry-button').dataset.page = String(page);
              $('retry-button').textContent = `Ir para a página ${page}`;
            }
          }
          $('notice').dataset.code = error.code || '';
          notice(`${error.message}${state.lastResult ? '\nA tabela mantém o resultado anterior.' : ''}`, 'error');
          if (
            error.retryable ||
            ['PNCP_UNAVAILABLE', 'PNCP_TRANSPORT_ERROR', 'PNCP_TIMEOUT', 'OPERATION_TIMEOUT'].includes(error.code)
          )
            setConnectivity('O PNCP está instável. A tabela mantém o último resultado confirmado.');
        }
      }
      throw error;
    } finally {
      if (session.current('query', seq)) state.abort = null;
    }
  }
  function loadPage(page, mode = 'push', cache = true) {
    return loadResultsPage(page, mode, cache).catch(() => {});
  }
  function refreshResults() {
    if (!state.lastQuery || state.status === 'loading') return;
    state.query = clone(state.lastQuery);
    updateCriteria();
    return loadPage(state.query.page, 'push', false);
  }
  function changePage(page) {
    if (!state.lastQuery || state.status === 'loading') return;
    if (resultCacheKey({ ...state.lastQuery, page }) !== resultCacheKey({ ...state.query, page })) {
      state.query = clone(state.lastQuery);
      updateCriteria();
    }
    return loadPage(page);
  }
  function execute(order = $('order').value) {
    details.close(false);
    state.query.q = $('search').value;
    state.query.order = order;
    urlError = null;
    updateCriteria();
    return loadPage(1, 'push', false);
  }
  /** @param {import('../types/contracts.js').DocumentType} [type] @returns {SearchQuery} */
  function defaultQuery(type = state.query?.document_type || 'edital') {
    return {
      api_version: '2.0',
      document_type: type,
      q: '',
      status: 'todos',
      pncp_filters: {},
      order: '-data',
      page: 1,
      size: TABLE_PAGE_SIZE
    };
  }
  function tableColumnDefinitions() {
    const columns = state.schema.columns,
      base = [columns.find(c => c.field === 'titulo'), ...columns.filter(c => c.field !== 'titulo')].filter(Boolean);
    const layout = columnLayout.read(state.query?.document_type),
      byField = new Map(base.map(column => [column.field, column])),
      ordered = [];
    for (const field of layout?.order || []) {
      const column = byField.get(field);
      if (column) {
        ordered.push(column);
        byField.delete(field);
      }
    }
    ordered.push(...byField.values());
    return ordered.map(column => {
      const width = Number(layout?.width?.[column.field]),
        visible =
          layout && Object.hasOwn(layout.visible, column.field) ? !!layout.visible[column.field] : !!column.visible;
      return {
        ...column,
        width: Number.isFinite(width) ? Math.max(85, Math.round(width)) : column.width || 180,
        minWidth: 85,
        visible,
        filterable: !!(column.domain || column.native_range)
      };
    });
  }
  function renderColumnChoices() {
    $('column-list').replaceChildren();
    const columns = state.table?.getColumns?.() || state.schema.columns;
    for (const column of columns) {
      const label = el('label', undefined, 'checkbox-label'),
        input = el('input');
      input.type = 'checkbox';
      input.checked = !!column.visible;
      input.addEventListener('change', () => state.table.setColumnVisibility(column.field, input.checked));
      label.append(input, document.createTextNode(column.title));
      $('column-list').append(label);
    }
  }
  function applyQuery(query, { preserveDetails = false } = {}) {
    const type = query.document_type,
      typeChanged = type !== state.query.document_type;
    state.abort?.abort();
    state.exportAbort?.abort();
    filters.reset();
    session.next('query');
    $('filters-dialog').close();
    if (!preserveDetails) details.close(false);
    state.query = clone(query);
    urlError = null;
    if (typeChanged) {
      state.lastQuery = null;
      state.lastResult = null;
      $('result-info').hidden = true;
      $('result-title').textContent = 'Resultados';
      $('result-status').textContent = '';
      $('window-warning').hidden = true;
      tooltips.hideWindowTooltip();
      state.schema.columns = state.schema.columns_by_document[type];
      renderPlaceholder(query, false);
      state.table.clear();
      state.table.setColumns(tableColumnDefinitions());
      renderColumnChoices();
    }
    filters.renderStatuses();
    updateCriteria();
    void hydrateDomains();
  }
  function changeDocumentType() {
    const type = $('document-type').value;
    if (type === state.query.document_type) return;
    applyQuery(defaultQuery(type));
    return execute();
  }
  async function restoreQueryUrl() {
    try {
      const { query, selection } = readLocationState();
      const needsResults = !!urlError || !queryRequested || resultCacheKey(query) !== resultCacheKey(state.query);
      if (needsResults) applyQuery(query, { preserveDetails: true });
      let finishResults;
      const resultsReady = new Promise(resolve => {
        finishResults = resolve;
      });
      const detailRestore = details.restore(selection, resultsReady);
      const results = needsResults ? loadPage(query.page, 'replace') : Promise.resolve();
      results.then(finishResults);
      if (!needsResults) syncDetailUrl('replace');
      await Promise.all([results, detailRestore]);
    } catch (error) {
      details.close(false);
      state.abort?.abort();
      state.exportAbort?.abort();
      session.next('query');
      session.next('export');
      state.exportAbort = null;
      invalidQueryUrl(error);
    }
  }
  function saveDownload(result) {
    const urlApi = window.URL || URL;
    const blob = new Blob(result.chunks, { type: result.mime });
    const href = urlApi.createObjectURL(blob),
      link = el('a');
    link.href = href;
    link.download = result.filename;
    document.body.append(link);
    link.click();
    link.remove();
    schedule(() => urlApi.revokeObjectURL(href), 10000);
  }
  async function exportDetailed(format = 'json') {
    if (!state.lastQuery || state.exportAbort || $('export-full-button').disabled) return;
    const query = clone(state.lastQuery);
    const seq = session.next('export');
    const controller = new AbortController();
    state.exportAbort = controller;
    exportFull = true;
    const estimator = createProgressEstimator();
    updateExportButton();
    notice(
      format === 'items'
        ? 'Consultando os itens no PNCP para gerar a planilha…'
        : 'Consultando o PNCP para a exportação completa: detalhes, itens e listagens de cada documento. Pode levar alguns minutos.'
    );
    try {
      const result = /** @type {import('../types/contracts.js').FullExportResult} */ (
        await service.call('fullExport', format === 'json' ? { query } : { query, format }, {
          signal: controller.signal,
          onProgress: (/** @type {import('../types/contracts.js').FullExportProgress} */ progress) => {
            if (!session.current('export', seq) || controller.signal.aborted) return;
            const remaining = estimator.update({ rows: progress.documents, total: progress.total });
            notice(
              `Exportação completa: ${fmtInt(progress.documents)} de ${fmtInt(progress.total)} documentos…${remaining ? ` Cerca de ${remaining} s restantes.` : ''}`
            );
          }
        })
      );
      if (!session.current('export', seq) || controller.signal.aborted) return;
      saveDownload(result);
      const { exported_rows: rows, files_total: files, files_with_url: links, errors } = result.metadata;
      const count = (n, singular, plural) => `${fmtInt(n)} ${n === 1 ? singular : plural}`;
      const summary = [
        count(rows, 'documento exportado', 'documentos exportados') + '.',
        count(links, 'link disponível', 'links disponíveis') +
          ' de ' +
          count(files, 'arquivo listado', 'arquivos listados') +
          '.'
      ];
      if (format === 'items') summary.pop();
      if (errors)
        summary.push(
          `Alguns dados podem estar incompletos. Confira ${count(errors, 'aviso', 'avisos')} ${format === 'json' ? 'no campo “erros” do JSON' : 'na aba Avisos da planilha'}.`
        );
      notice(summary.join(' '), errors ? 'warning' : undefined);
    } catch (error) {
      if (session.current('export', seq) && error.name !== 'AbortError') {
        $('notice').dataset.code = error.code || '';
        notice(`Falha na exportação completa: ${error.message}`, 'error');
      }
    } finally {
      if (session.current('export', seq)) {
        state.exportAbort = null;
        exportFull = false;
        updateExportButton();
      }
    }
  }
  async function exportCsv(scope = 'all') {
    if (!state.lastQuery || state.exportAbort || !['success', 'empty'].includes(state.status)) return;
    if (scope === 'page' && !state.lastResult?.data?.length) return;
    exportFull = false;
    const query = clone(state.lastQuery);
    if (scope === 'page') query.page = state.lastResult.page;
    const seq = session.next('export');
    const controller = new AbortController();
    state.exportAbort = controller;
    const estimator = createProgressEstimator();
    updateExportButton();
    notice(
      scope === 'page'
        ? 'Consultando o PNCP e gerando CSV da página atual. Os dados podem diferir da tabela.'
        : 'Consultando o PNCP e gerando CSV dos últimos critérios concluídos. Os dados podem diferir da tabela.'
    );
    try {
      const result = /** @type {import('../types/contracts.js').ExportResult} */ (
        await service.call('export', scope === 'page' ? { query, scope: 'page' } : { query }, {
          signal: controller.signal,
          onProgress: progress => {
            if (!session.current('export', seq) || controller.signal.aborted) return;
            const remaining = estimator.update({ rows: progress.rows, total: progress.total });
            notice(
              `Coletando ${fmtInt(progress.rows)} de ${fmtInt(progress.total)} documentos para CSV…${remaining ? ` Cerca de ${remaining} s restantes.` : ''}`
            );
          }
        })
      );
      if (!session.current('export', seq) || controller.signal.aborted) return;
      saveDownload(result);
      notice(
        `${result.metadata.exported_rows} linhas exportadas${scope === 'page' ? ` (página ${result.metadata.page})` : ''}.`
      );
    } catch (error) {
      if (session.current('export', seq) && error.name !== 'AbortError') {
        $('notice').dataset.code = error.code || '';
        notice(`Falha ao exportar CSV: ${error.message}`, 'error');
      }
    } finally {
      if (session.current('export', seq)) {
        state.exportAbort = null;
        updateExportButton();
      }
    }
  }
  async function init() {
    state.schema = await service.call('schema');
    filterOptionsCache = createFilterOptionsCache(service, state.schema, {
      getStorage: () => window.localStorage,
      ...optionsCacheSettings
    });
    state.optionsReady = filterOptionsCache.preload();
    state.query = defaultQuery();
    try {
      if (window.location?.href) state.query = readLocationState().query;
    } catch (error) {
      urlError = error;
    }
    state.schema.columns = state.schema.columns_by_document[state.query.document_type];
    filters.renderStatuses();
    state.placeholder = el('div', 'Informe uma pesquisa e consulte os documentos do PNCP.');
    const resultInfo = $('result-info');
    state.table = tableFactory({
      container: $('results-table'),
      columns: tableColumnDefinitions(),
      renderCell,
      renderCard,
      footerContent: resultInfo,
      placeholder: state.placeholder,
      paginationIcons,
      menuIcon: filterHeaderIcon,
      onPageChange: changePage,
      onOpenDocument: doc => details.open(doc),
      onColumnAction: columnAction,
      onColumnChange: columnLayout.save,
      onSort: columnAction
    });
    resultInfo.hidden = false;
    initializeMobileLayout({ document, window });
    initializeSearchLibrary({
      store: monitor.saved,
      onChange: monitor.sync,
      document,
      window,
      schema: state.schema,
      size: TABLE_PAGE_SIZE,
      current: () => ({ ...state.query, q: $('search').value }),
      run: query => {
        applyQuery(query);
        return execute();
      }
    });
    selectMenus = initializeSelectMenus({ document, window });
    $('mobile-view-button').addEventListener('click', () =>
      setMobileView(state.mobileView === 'cards' ? 'table' : 'cards')
    );
    $('mobile-export-all-button').addEventListener('click', () => exportCsv());
    $('mobile-export-page-button').addEventListener('click', () => exportCsv('page'));
    $('mobile-export-excel-button').addEventListener('click', () => exportDetailed('xlsx'));
    $('mobile-export-items-button').addEventListener('click', () => exportDetailed('items'));
    $('mobile-export-full-button').addEventListener('click', () => exportDetailed());
    const exportMenu = $('export-menu');
    for (const [id, run] of Object.entries({
      'export-all-button': () => exportCsv(),
      'export-page-button': () => exportCsv('page'),
      'export-excel-button': () => exportDetailed('xlsx'),
      'export-items-button': () => exportDetailed('items'),
      'export-full-button': () => exportDetailed()
    }))
      $(id).addEventListener('click', () => {
        const result = run();
        closeExportMenu();
        return result;
      });
    $('export-button').addEventListener('keydown', event => {
      if (!['ArrowDown', 'ArrowUp'].includes(event.key) || $('export-button').disabled || exportMenuOpen()) return;
      event.preventDefault();
      exportMenu.showPopover?.();
      enabledExportOptions()[0]?.focus({ preventScroll: true });
    });
    exportMenu.addEventListener('beforetoggle', event => {
      const open = event.newState === 'open';
      $('export-button').setAttribute('aria-expanded', String(open));
      if (open) positionExportMenu();
    });
    exportMenu.addEventListener('toggle', () => {
      const open = exportMenuOpen();
      $('export-button').setAttribute('aria-expanded', String(open));
      if (open) {
        positionExportMenu();
        enabledExportOptions()[0]?.focus({ preventScroll: true });
      } else if (document.activeElement === document.body || exportMenu.contains?.(document.activeElement)) {
        const trigger = exportTrigger();
        if (trigger && !trigger.disabled) trigger.focus({ preventScroll: true });
      }
    });
    exportMenu.addEventListener('keydown', event => {
      const options = enabledExportOptions();
      if (!options.length) return;
      const current = options.indexOf(document.activeElement),
        focus = option => option.focus({ preventScroll: true });
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next =
          current < 0
            ? event.key === 'ArrowDown'
              ? 0
              : options.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        focus(options[next]);
      } else if (event.key === 'Home') {
        event.preventDefault();
        focus(options[0]);
      } else if (event.key === 'End') {
        event.preventDefault();
        focus(options[options.length - 1]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeExportMenu();
        const trigger = exportTrigger();
        if (trigger && !trigger.disabled) trigger.focus({ preventScroll: true });
      } else if (event.key === 'Tab') closeExportMenu();
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth !== lastWidth) {
        lastWidth = window.innerWidth;
        closeExportMenu();
      } else if (exportMenuOpen()) positionExportMenu();
    });
    $('reset-columns').addEventListener('click', () => {
      columnLayout.clear(state.query.document_type);
      state.table.setColumns(tableColumnDefinitions());
      renderColumnChoices();
    });
    $('clear-draft-filters').addEventListener('click', () => filters.clearDraft());
    renderColumnChoices();
    $('document-type').addEventListener('change', changeDocumentType);
    $('app-header').addEventListener('focusin', event =>
      /** @type {any} */ (event.target).scrollIntoView({ block: 'nearest', inline: 'nearest' })
    );
    $('filters-button').addEventListener('click', () => filters.open());
    $('columns-button').addEventListener('click', () => {
      if ($('more-actions')?.contains?.($('columns-button'))) $('more-actions-button')?.focus({ preventScroll: true });
      openDialog('columns-dialog');
    });
    $('refresh-button').addEventListener('click', refreshResults);
    $('retry-button').addEventListener('click', () => {
      const page = Number($('retry-button').dataset.page);
      return loadPage(page || state.query.page, page ? 'replace' : 'push', false);
    });
    $('cancel-button').addEventListener('click', () => {
      // Ao cancelar, o foco vai a Pesquisar, não ao controle que iniciou a consulta.
      searchFocusReturn = null;
      state.abort?.abort();
    });
    $('cancel-export-button').addEventListener('click', () => {
      state.exportAbort?.abort();
      session.next('export');
      state.exportAbort = null;
      exportFull = false;
      updateExportButton();
      notice('Exportação cancelada.');
    });
    $('notice-close').addEventListener('click', () => {
      notice('');
    });
    for (const id of ['order', 'status']) {
      $(id).addEventListener('change', () => {
        state.query[id] = $(id).value;
        return execute();
      });
    }
    $('clear-button').addEventListener('click', () => {
      state.query = defaultQuery();
      updateCriteria();
      return execute();
    });
    $('apply-filters').addEventListener('click', () => {
      const draft = filters.apply();
      if (!draft) return;
      state.query = draft;
      $('filters-dialog').close();
      updateCriteria();
      void hydrateDomains();
      return execute();
    });
    $('filters-dialog').addEventListener('close', () => {
      if (!$('filters-dialog').open) filters.onDialogClose();
    });
    $('details-dialog').addEventListener('close', () => {
      if (!$('details-dialog').open) details.close();
    });
    for (const id of toolbarButtonIds) tooltips.bindTooltip($(id), $(`${id}-tooltip`));
    tooltips.bindTooltip($('repository-link'), $('repository-link-tooltip'));
    tooltips.bindWindowTooltip();
    window.addEventListener('resize', tooltips.hideTooltips);
    window.addEventListener('popstate', () => tableReady && restoreQueryUrl());
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    updateOnlineStatus();
    document.addEventListener('keydown', event => {
      const target = /** @type {any} */ (event.target),
        editable =
          target &&
          (target.closest?.('input,textarea,select,[contenteditable="true"]') ||
            ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
            target.isContentEditable);
      const dialogOpen = [...document.querySelectorAll('dialog')].some(dialog => dialog.open);
      const shortcut =
        (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) ||
        ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k');
      if (!shortcut || editable || dialogOpen) return;
      event.preventDefault();
      $('search').focus();
      $('search').select?.();
    });
    window.addEventListener('pagehide', event => {
      if (!event.persisted) {
        hydrateAbort?.abort();
        labelCriteria?.controller.abort();
        filterOptionsCache.close();
        state.table.destroy();
      }
    });
    document.addEventListener(
      'scroll',
      event => {
        const button = document.activeElement;
        // Ao focar uma ação em telas menores, o cabeçalho rola para torná-la visível.
        if (
          event.target === $('header-content') &&
          (toolbarButtonIds.includes(button?.id) || button?.id === 'repository-link')
        ) {
          const tooltip = $(`${button.id}-tooltip`),
            anchor = button.getBoundingClientRect();
          if (!tooltip.hidden && anchor.left >= 0 && anchor.right <= window.innerWidth) {
            tooltips.positionTooltip(button, tooltip);
            return;
          }
        }
        tooltips.hideTooltips();
      },
      true
    );
    updateCriteria();
    void hydrateDomains();
    setMobileView('cards');
    status('idle');
    state.started = Promise.resolve(state.table.ready).then(() => {
      const results = window.location?.href ? restoreQueryUrl() : loadPage(state.query.page, 'replace');
      tableReady = true;
      $('search-button').disabled = false;
      return results;
    });
    state.started.catch(error => notice(`Falha ao iniciar a pesquisa: ${error.message}.`, 'error'));
  }
  $('search-form').addEventListener('submit', event => {
    event.preventDefault();
    if (tableReady) return execute();
  });
  const ready = init().catch(error => {
    $('startup-error').hidden = false;
    $('startup-error').textContent = `Não foi possível iniciar a interface: ${error.message}. Recarregue a página.`;
    notice('Falha ao carregar o esquema da aplicação.', 'error');
  });

  return { ready, state, loadResultsPage, setDraftFilter: filters.setDraftFilter };
}
