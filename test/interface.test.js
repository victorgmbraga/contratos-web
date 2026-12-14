import { createApplicationUI } from '../public/app.js';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import { schema } from '../src/schema.js';
import { demoFetch, demoContracts, demoAtas, demoDocuments } from './demo-fixtures.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { fullExport } from '../src/full-export.js';
import { config, service, document, memoryStorage } from './helpers.js';
import { FILTER_OPTIONS_TTL } from '../src/browser/filter-options-cache.js';
import { project } from '../src/adapter.js';
import { projectDocument } from '../src/document-details.js';
import pncpOptions from './fixtures/pncp-options.json' with { type: 'json' };
import { createMunicipalityCatalog } from '../public/municipality-catalog.js';
import { RECENT_FILTER_OPTIONS_KEY } from '../src/browser/recent-filter-options.js';
import { FILTER_LABELS_KEY } from '../src/browser/filter-label-cache.js';

const municipalityFile = new URL('../public/municipios-ibge.json', import.meta.url);
const localMunicipalities = () =>
  createMunicipalityCatalog(async () => JSON.parse(await readFile(municipalityFile, 'utf8')));

const pendingDownloadCleanups = new Set();
afterEach(() => {
  for (const cleanup of pendingDownloadCleanups) cleanup();
});

function paginationButton(pager, action) {
  const buttons = Array.from(pager.children).flatMap(node => (node.tagName === 'button' ? [node] : node.children));
  return buttons.find(button => button.dataset.page === String(action));
}

// Execute the actual app handlers with a minimal DOM and injected results view.
// These tests verify query state and requests, not browser rendering.
async function interfaceFixture(options = {}) {
  const nodes = new Map(),
    all = [],
    pending = [],
    downloads = [],
    downloadCleanups = [];
  const schedule = (callback, delay) => {
    const cleanup = () => {
      pendingDownloadCleanups.delete(cleanup);
      callback();
    };
    pendingDownloadCleanups.add(cleanup);
    downloadCleanups.push({ callback: cleanup, delay });
  };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag;
      this.children = [];
      this.listeners = {};
      this.dataset = {};
      this.value = '';
      this.hidden = false;
      this.open = false;
      this.classList = {
        add() {},
        toggle() {},
        contains() {
          return false;
        }
      };
      all.push(this);
    }
    set id(value) {
      this._id = value;
      nodes.set(value, this);
    }
    get id() {
      return this._id;
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      const detach = node => {
        if (!node || typeof node !== 'object') return;
        if (node.id && nodes.get(node.id) === node) nodes.delete(node.id);
        for (const child of node.children || []) detach(child);
      };
      for (const node of this.children) detach(node);
      this.children = children;
    }
    get selectedOptions() {
      return this.children.filter(n => n.selected);
    }
    click() {
      if (this.tagName === 'a') downloads.push({ href: this.href, filename: this.download });
    }
    remove() {}
    addEventListener(name, fn) {
      (this.listeners[name] ??= []).push(fn);
    }
    async fire(name, extra = {}) {
      for (const fn of this.listeners[name] || [])
        await fn({ target: this, preventDefault() {}, stopPropagation() {}, ...extra });
      await settle();
      await Promise.allSettled(pending);
      await settle();
    }
    focus() {
      dom.activeElement = this;
    }
    scrollIntoView() {}
    setAttribute(name, value) {
      (this.attributes ??= {})[name] = String(value);
    }
    getAttribute(name) {
      return this.attributes?.[name] ?? null;
    }
    removeAttribute(name) {
      delete this.attributes?.[name];
    }
    querySelectorAll() {
      return [];
    }
    querySelector() {
      return null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      for (const fn of this.listeners.close || []) fn();
    }
  }
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const match of html.matchAll(/<([a-z]+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const node = new Element(match[1]);
    node.id = match[2];
    node.hidden = match[0].includes(' hidden');
  }
  const dom = {
    body: new Element('body'),
    getElementById: id => nodes.get(id),
    createElement: tag => new Element(tag),
    createTextNode: text => text,
    addEventListener() {},
    querySelectorAll: selector => (selector === 'dialog' ? all.filter(n => n.tagName === 'dialog') : []),
    querySelector() {
      return null;
    }
  };
  const cfg = config({ ...options.config });
  const provider = async (url, init) => {
    const result = await (options.itemFetcher || demoFetch)(url, init);
    return result instanceof Response ? result : Response.json(result);
  };
  const core = new QueryService(cfg, new PncpClient(cfg, { fetcher: provider })),
    requests = [],
    itemRequests = [],
    resultRequests = [],
    relatedRequests = [],
    documentRequests = [],
    childRequests = [],
    exportRequests = [],
    fullExportRequests = [],
    domainRequests = [],
    suggestRequests = [];
  let detailFailures = options.detailFailures || 0,
    resultFailures = options.resultFailures || 0;
  const service = {
    async call(method, payload = {}, callOptions = {}) {
      callOptions.signal?.throwIfAborted();
      let result;
      switch (method) {
        case 'schema':
          result = schema(cfg);
          break;
        case 'execute':
          requests.push(payload.query);
          result = options.queryHandler
            ? await options.queryHandler(payload.query, callOptions, core)
            : await core.execute(payload.query, callOptions.signal);
          break;
        case 'export':
          exportRequests.push(payload);
          result = options.exportHandler
            ? await options.exportHandler(payload, callOptions, core)
            : await core.export(payload.query, callOptions.signal);
          break;
        case 'fullExport':
          fullExportRequests.push(payload);
          result = options.fullExportHandler
            ? await options.fullExportHandler(payload, callOptions, core)
            : {
                mime: 'application/json',
                filename: 'contratos-web-completa.json',
                ...(await fullExport(core, payload.query, callOptions.signal || new AbortController().signal, 'ui', {
                  onProgress: callOptions.onProgress
                }))
              };
          break;
        case 'domains':
          domainRequests.push(payload);
          result = options.domainHandler
            ? await options.domainHandler(payload, callOptions, core)
            : await core.domains(payload.type, payload.normatives, callOptions.signal, null, payload.field);
          break;
        case 'suggest':
          suggestRequests.push(payload);
          result = options.suggestHandler
            ? await options.suggestHandler(payload, callOptions, core)
            : await core.suggest(payload.type, payload.field, payload.q, payload.size, callOptions.signal);
          break;
        case 'details':
          itemRequests.push(payload);
          if (detailFailures-- > 0)
            throw Object.assign(new Error('Falha temporária dos itens.'), { code: 'PNCP_HTTP_ERROR' });
          result = options.itemHandler
            ? await options.itemHandler(payload, callOptions, core)
            : await core.details(payload.document, payload.page, payload.size, callOptions.signal);
          break;
        case 'itemResults':
          resultRequests.push(payload);
          if (resultFailures-- > 0)
            throw Object.assign(new Error('Falha temporária do resultado.'), { code: 'PNCP_HTTP_ERROR' });
          result = await core.itemResults(payload.document, payload.item, callOptions.signal);
          break;
        case 'documentDetails':
          documentRequests.push(payload);
          result = options.documentHandler
            ? await options.documentHandler(payload, callOptions, core)
            : await core.documentDetails(payload.document, callOptions.signal);
          break;
        case 'documentRelated':
        case 'related':
          relatedRequests.push(payload);
          result = options.relatedHandler
            ? await options.relatedHandler(payload, callOptions, core)
            : await core.documentRelated(
                payload.document,
                payload.resource,
                payload.page,
                payload.size,
                callOptions.signal,
                undefined,
                payload.pagination_mode
              );
          break;
        case 'contractChild':
          childRequests.push(payload);
          result = options.childHandler
            ? await options.childHandler(payload, callOptions, core)
            : await core.contractChild(payload.document, payload.resource, payload.sequence, callOptions.signal);
          break;
        default:
          throw new Error(`Unexpected method: ${method}`);
      }
      callOptions.signal?.throwIfAborted();
      if (result?.error) throw Object.assign(new Error(result.error.message), result.error);
      return method === 'export'
        ? { mime: 'text/csv; charset=utf-8', filename: 'contratos-web.csv', ...result }
        : result;
    }
  };
  let finishReady;
  const tableFactory = options => ({
    options,
    columns: options.columns,
    rows: [],
    page: 1,
    lastPage: 1,
    ready: new Promise(resolve => {
      finishReady = resolve;
    }),
    setStatus(status) {
      this.status = status;
    },
    setSortOrder(order) {
      this.order = order;
    },
    renderPage({ rows, page, lastPage }) {
      this.rows = rows;
      this.page = page;
      this.lastPage = lastPage;
    },
    clear() {
      this.rows = [];
      this.page = 1;
      this.lastPage = 1;
    },
    setColumns(columns) {
      this.columns = columns;
    },
    setColumnVisibility(field, visible) {
      this.columns.find(column => column.field === field).visible = visible;
      this.options.onColumnChange?.(this.columns);
    },
    setMobileView(view) {
      this.mobileView = view;
    },
    getColumns() {
      return this.columns;
    },
    destroy() {}
  });
  const entries = [options.href ?? 'https://example.test/contratos-web/'],
    windowListeners = {};
  let historyIndex = 0;
  const view = {
    localStorage: options.storage,
    navigator: options.navigator,
    location: {
      get href() {
        return entries[historyIndex];
      }
    },
    addEventListener(name, fn) {
      (windowListeners[name] ??= []).push(fn);
    },
    history: {
      get length() {
        return entries.length;
      },
      pushState(_state, _title, href) {
        entries.splice(historyIndex + 1);
        entries.push(new URL(href, entries[historyIndex]).href);
        historyIndex++;
      },
      replaceState(_state, _title, href) {
        entries[historyIndex] = new URL(href, entries[historyIndex]).href;
      }
    }
  };
  const dispatchHistory = async () => {
    for (const fn of windowListeners.popstate || []) await fn({ type: 'popstate' });
    await settle();
    await Promise.allSettled(pending);
    await settle();
  };
  const browser = {
    view,
    entries,
    href: () => view.location.href,
    async back() {
      if (historyIndex > 0) {
        historyIndex--;
        await dispatchHistory();
      }
    },
    async forward() {
      if (historyIndex < entries.length - 1) {
        historyIndex++;
        await dispatchHistory();
      }
    },
    async visit(href) {
      view.history.pushState(null, '', href);
      await dispatchHistory();
    }
  };
  const uiCore = createApplicationUI(service, {
    document: dom,
    window: view,
    tableFactory,
    optionsCacheSettings: options.cacheSettings,
    schedule,
    municipalityCatalog: options.municipalityCatalog ?? localMunicipalities()
  });
  await uiCore.ready;
  if (options.waitOptions !== false) await uiCore.state.optionsReady;
  await settle();
  assert.equal(nodes.get('startup-error').hidden, true);
  const startTable = async () => {
    finishReady();
    await uiCore.state.started;
    await settle();
  };
  if (!options.deferTableReady) await startTable();
  const state = () => structuredClone(uiCore.state.query);
  const openDocument = doc => uiCore.state.table.options.onOpenDocument(doc);
  const columnAction = (field, action) => uiCore.state.table.options.onColumnAction(field, action);
  const focusedField = () => dom.activeElement?.id;
  const tableColumns = () => uiCore.state.table.getColumns();
  const request = params => uiCore.loadResultsPage(params.page);
  const pageChange = page => uiCore.state.table.options.onPageChange(page);
  const footer = () => uiCore.state.table.options.footerContent;
  const draft = () => structuredClone(uiCore.state.draft);
  const setFilter = (name, value) => uiCore.setDraftFilter(name, value);
  const field = name => nodes.get(`filter-${name}`);
  const fieldNames = () =>
    all
      .filter(node => nodes.get(node.id) === node && node.className === 'filter-field')
      .map(node => node.id.slice('filter-field-'.length));
  const choices = async name => {
    const input = field(name);
    input.focus();
    await input.fire('focus');
    return nodes.get(`filter-suggestions-${name}`).children.filter(node => node.tagName === 'button');
  };
  const editFilter = async (name, value) => {
    const input = field(name),
      cap = schema(cfg).capabilities.find(c => c.name === name);
    if (input.disabled) return;
    if (cap.cardinality === 'multiple' && cap.domain) {
      const desired = value || [];
      if (!desired.length) {
        await nodes.get(`filter-field-${name}`).children[0].children[1].fire('click');
        return;
      }
      for (const button of await choices(name))
        if (button.getAttribute('aria-selected') === 'true' && !desired.includes(button.dataset.value))
          await button.fire('click');
      for (const id of desired) {
        const button = (await choices(name)).find(button => button.dataset.value === id);
        assert(button, `Opção ${id} ausente em ${name}`);
        if (button.getAttribute('aria-selected') !== 'true') await button.fire('click');
      }
    } else {
      input.value = value === undefined ? '' : String(value);
      await input.fire(cap.domain || cap.type === 'boolean' ? 'change' : 'input');
    }
  };
  const renderedPage = () => ({ page: uiCore.state.table.page, ids: uiCore.state.table.rows.map(row => row.id) });
  return {
    nodes,
    all,
    requests,
    itemRequests,
    resultRequests,
    relatedRequests,
    documentRequests,
    childRequests,
    exportRequests,
    fullExportRequests,
    domainRequests,
    suggestRequests,
    downloads,
    downloadCleanups,
    state,
    draft,
    setFilter,
    field,
    fieldNames,
    options: choices,
    editFilter,
    openDocument,
    columnAction,
    focusedField,
    activeElement: () => dom.activeElement,
    tableColumns,
    request,
    pageChange,
    footer,
    placeholder: () => uiCore.state.table.options.placeholder,
    sortOrder: () => uiCore.state.table.order,
    startTable,
    renderedPage,
    rows: () => uiCore.state.table.rows,
    mobileView: () => uiCore.state.table.mobileView,
    optionsReady: uiCore.state.optionsReady,
    browser
  };
}
async function settle() {
  for (let i = 0; i < 8; i++) await tick();
}
// Espera uma condição com prazo em tempo, não em número de rodadas do laço de eventos: sob carga
// (cobertura, testes em paralelo), respostas assíncronas podem precisar de muito mais rodadas.
async function until(predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) return false;
    await tick();
    if (!predicate()) await new Promise(resolve => setTimeout(resolve, 2));
  }
  return true;
}

test('FILTER-YEARS-UI-01: preserva anos fora de AAAA nas opções, seleções, busca, URL e cache dos três tipos', async () => {
  const storage = memoryStorage(),
    anos = ['2026', '20', '20260', '0002', '0'],
    ordenados = ['0', '0002', '20', '2026', '20260'];
  const provider = async (url, init) => {
    const response = await demoFetch(url, init);
    if (!new URL(url).pathname.endsWith('/filters')) return response;
    const data = await response.json();
    data.filters.anos = anos.map(ano => ({ ano }));
    return Response.json(data);
  };
  const ui = await interfaceFixture({ storage, itemFetcher: provider });
  for (const type of ['edital', 'ata', 'contrato']) {
    if (type !== 'edital') {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
    }
    await ui.nodes.get('filters-button').fire('click');
    assert.deepEqual(
      (await ui.options('anos')).map(button => button.dataset.value),
      ordenados
    );
    await ui.editFilter('anos', anos.slice(1));
    await ui.nodes.get('apply-filters').fire('click');
    assert.deepEqual(ui.requests.at(-1).pncp_filters.anos, anos.slice(1));
    assert.equal(new URL(ui.browser.href()).searchParams.get('anos'), '20|20260|0002|0');
    await ui.nodes.get('filters-button').fire('click');
    assert.deepEqual(ui.draft().pncp_filters.anos, anos.slice(1));
    ui.nodes.get('filters-dialog').close();
  }
  const restored = await interfaceFixture({ storage, itemFetcher: provider, href: ui.browser.href() });
  assert.equal(restored.domainRequests.length, 0);
  assert.deepEqual(restored.requests[0].pncp_filters.anos, anos.slice(1));
  await restored.nodes.get('filters-button').fire('click');
  assert.deepEqual(
    (await restored.options('anos')).map(button => button.dataset.value),
    ordenados
  );
});

test('DETAIL-DEADLINES-01: prazos de propostas preservam o horário publicado na busca e no link direto', async () => {
  const deadlines = ui =>
    ui.nodes
      .get('detail-panel-detalhes')
      .children[0].children.map(n => [n.children[0].textContent, n.children[1].textContent])
      .filter(([title]) => title.endsWith('do recebimento de propostas'));
  const expected = [
    ['Início do recebimento de propostas', '18/11/2026 08:30 (horário de Brasília)'],
    ['Fim do recebimento de propostas', '08/12/2026 13:30 (-03:00)']
  ];
  const listed = await interfaceFixture();
  await listed.openDocument(
    project(document(1, { data_inicio_vigencia: '2026-11-18T08:30', data_fim_vigencia: '2026-12-08T13:30:00-03:00' }))
  );
  assert.deepEqual(deadlines(listed), expected);

  const direct = await interfaceFixture({
    href: 'https://example.test/?detalhe=edital/00000000000000/2026/1',
    documentHandler: async () =>
      projectDocument('edital', {
        numeroControlePNCP: '00000000000000-1-000001/2026',
        dataAberturaProposta: '2026-11-18T08:30:00',
        dataEncerramentoProposta: '2026-12-08 13:30:00-03:00'
      })
  });
  await settle();
  assert.deepEqual(deadlines(direct), expected);
});

test('DETAIL-DIRECT-OBJECT-01: link direto recupera o objeto da linha quando a busca termina depois dos detalhes', async () => {
  const source = service([document(1, { description: 'Objeto na busca' })]);
  let finishSearch;
  const pending = new Promise(resolve => {
    finishSearch = resolve;
  });
  const ui = await interfaceFixture({
    deferTableReady: true,
    href: 'https://example.test/?detalhe=edital/00000000000000/2026/1',
    queryHandler: async (query, { signal }) => {
      await pending;
      return source.service.execute(query, signal);
    },
    documentHandler: async () =>
      projectDocument('edital', { numeroControlePNCP: '00000000000000-1-000001/2026', objetoCompra: null })
  });
  const started = ui.startTable();
  const object = () => ui.nodes.get('details-content').children[0]?.textContent;
  try {
    assert(await until(() => object() === 'Objeto não informado.'));
  } finally {
    finishSearch();
    await started;
  }
  assert.equal(object(), 'Objeto na busca');
  assert.equal(ui.requests.length, 1);
});

test('DETAIL-DIRECT-OBJECT-02: histórico atualiza o objeto ausente na linha da busca anterior', async () => {
  const previous = service([document(1, { description: null })]);
  const current = service([document(1, { description: 'Objeto atualizado' })]);
  let finishSearch;
  const pending = new Promise(resolve => {
    finishSearch = resolve;
  });
  const ui = await interfaceFixture({
    queryHandler: async (query, { signal }) => {
      if (!query.q) return previous.service.execute(query, signal);
      await pending;
      return current.service.execute({ ...query, q: '' }, signal);
    },
    documentHandler: async () =>
      projectDocument('edital', { numeroControlePNCP: '00000000000000-1-000001/2026', objetoCompra: null })
  });
  assert.equal(ui.rows()[0].objeto_compra, null);
  const restored = ui.browser.visit('https://example.test/?q=nova&detalhe=edital/00000000000000/2026/1');
  try {
    assert(await until(() => ui.nodes.get('detail-tab-detalhes')?.dataset.state === 'loaded'));
  } finally {
    finishSearch();
    await restored;
  }
  assert.equal(ui.nodes.get('details-content').children[0].textContent, 'Objeto atualizado');
  assert.equal(ui.requests.length, 2);
});

test('DETAIL-TABS-01: rótulos, campos, vínculos ARIA e links de cabeçalho correspondem ao documento aberto', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(
    project(
      document(1, {
        valor_total_homologado: '150.00',
        informacao_complementar: 'Informações adicionais de teste',
        title: 'Edital nº 1/2026',
        item_url: '/compras/00000000000000/2026/1',
        link_sistema_origem: 'https://example.test/compra/1',
        usuario_nome: 'Compras.gov.br',
        link_processo_eletronico: 'https://example.test/processo/1',
        uf: 'DF',
        municipio_nome: 'Brasília',
        codigo_ibge: '5300108'
      })
    )
  );
  assert.equal(ui.nodes.get('details-kind').textContent, 'Edital nº 1/2026');
  const tabs = ui.nodes.get('details-content').children.find(n => n.className === 'detail-tabs');
  const detailTab = tabs.children[0].textContent.match(/^Detalhes \((\d+)\)$/);
  assert(detailTab && Number(detailTab[1]) > 8);
  assert.deepEqual(
    tabs.children.slice(1).map(n => n.textContent),
    ['Itens (2)', 'Arquivos (12)', 'Atas de Registro de Preço (3)', 'Contratos/Empenhos (2)', 'Histórico (12)']
  );
  assert.equal(tabs.getAttribute('role'), 'tablist');
  for (const [index, button] of tabs.children.entries()) {
    const panel = ui.nodes.get(button.getAttribute('aria-controls'));
    assert.equal(panel.getAttribute('role'), 'tabpanel');
    assert.equal(panel.getAttribute('aria-labelledby'), button.id);
    assert.equal(panel.hidden, index !== 0);
    assert.equal(button.getAttribute('aria-selected'), String(index === 0));
    assert.equal(button.tabIndex, index === 0 ? 0 : -1);
  }
  const grid = ui.nodes.get('detail-panel-detalhes').children[0],
    labels = grid.children.map(n => n.children[0].textContent);
  // Campos principais primeiro, valores adjacentes e informações complementares ao final.
  const highlighted = grid.children.filter(n => n.className === 'detail-highlight').map(n => n.children[0].textContent);
  assert.deepEqual(highlighted, labels.slice(0, highlighted.length));
  assert.deepEqual(highlighted.slice(0, 6), [
    'Controle PNCP',
    'Fonte',
    'Processo eletrônico',
    'Órgão',
    'Situação',
    'Valor total estimado'
  ]);
  assert.equal(labels.indexOf('Valor total homologado'), labels.indexOf('Valor total estimado') + 1);
  assert.equal(labels.at(-1), 'Informações complementares');
  assert.equal(grid.children.at(-1).className, 'detail-wide');
  const byLabel = label => grid.children[labels.indexOf(label)];
  const sourceLink = byLabel('Fonte').children[1].children[0];
  assert.equal(sourceLink.textContent, 'Compras.gov.br');
  assert.equal(sourceLink.href, 'https://example.test/compra/1');
  const processLink = byLabel('Processo eletrônico').children[1].children[0];
  assert.equal(processLink.textContent, 'Link');
  assert.equal(processLink.href, 'https://example.test/processo/1');
  for (const label of [
    'Controle PNCP',
    'Fonte',
    'Processo eletrônico',
    'Situação',
    'Modalidade',
    'Publicação no PNCP',
    'Órgão',
    'ID da esfera',
    'Valor total estimado'
  ])
    assert(labels.includes(label), label);
  const organization = grid.children.find(node => node.children[0].textContent === 'Órgão');
  assert.equal(organization.children[1].textContent, '00.000.000/0000-00 - Órgão sintético');
  assert(!labels.includes('CNPJ do órgão'));
  for (const label of [
    'Título',
    'Objeto',
    'Ano',
    'Sequencial',
    'Índice',
    'Tipo de registro',
    'Tipo de documento',
    'Link PNCP',
    'Link do sistema de origem'
  ])
    assert(!labels.includes(label), label);
  assert.equal(ui.nodes.get('details-links'), undefined);
  assert(!ui.nodes.get('details-content').children.some(n => n.className === 'detail-links'));
  await ui.openDocument(project(document(2, { title: 'Edital nº 2/2026' })));
  assert.equal(ui.nodes.get('details-kind').textContent, 'Edital nº 2/2026');
  assert.equal(ui.nodes.get('details-links'), undefined);
});
test('DETAIL-TABS-02: teclado percorre abas sem novas chamadas e mantém apenas um painel visível', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(document(1)));
  const initial = ui.relatedRequests.length + ui.itemRequests.length;
  await ui.nodes.get('detail-tab-detalhes').fire('keydown', { key: 'ArrowRight' });
  assert.equal(ui.nodes.get('detail-tab-itens').getAttribute('aria-selected'), 'true');
  assert.equal(ui.nodes.get('detail-panel-itens').hidden, false);
  assert.equal(ui.nodes.get('detail-panel-detalhes').hidden, true);
  await ui.nodes.get('detail-tab-itens').fire('keydown', { key: 'End' });
  assert.equal(ui.nodes.get('detail-tab-historico').tabIndex, 0);
  await ui.nodes.get('detail-tab-historico').fire('keydown', { key: 'ArrowRight' });
  assert.equal(ui.nodes.get('detail-tab-detalhes').tabIndex, 0);
  await ui.nodes.get('detail-tab-detalhes').fire('keydown', { key: 'ArrowLeft' });
  assert.equal(ui.nodes.get('detail-tab-historico').tabIndex, 0);
  await ui.nodes.get('detail-tab-historico').fire('keydown', { key: 'Home' });
  assert.equal(ui.nodes.get('detail-tab-detalhes').tabIndex, 0);
  assert.equal(ui.relatedRequests.length + ui.itemRequests.length, initial);
  assert.equal(
    ui.nodes.get('details-content').children.filter(n => n.getAttribute?.('role') === 'tabpanel' && !n.hidden).length,
    1
  );
});
test('DETAIL-TABS-03: abertura é imediata e consulta as cinco listas com no máximo duas requisições simultâneas', async () => {
  let active = 0,
    peak = 0;
  const queued = [],
    started = [];
  const handler = (payload, options, core) => {
    active++;
    peak = Math.max(peak, active);
    started.push(payload);
    return new Promise(resolve =>
      queued.push(async () => {
        const { document, resource, page, size } = payload;
        const result = resource
          ? await core.documentRelated(document, resource, page, size, options.signal)
          : await core.details(document, page, size, options.signal);
        active--;
        resolve(result);
      })
    );
  };
  const ui = await interfaceFixture({ itemHandler: handler, relatedHandler: handler });
  const opening = ui.openDocument(project(document(1)));
  await settle();
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(started.length, 2);
  assert.equal(ui.nodes.get('detail-tab-detalhes').getAttribute('aria-selected'), 'true');
  const historyTab = ui.nodes.get('detail-tab-historico');
  assert.equal(historyTab.textContent, 'Histórico');
  assert.equal(historyTab.getAttribute('aria-busy'), 'true');
  assert.equal(historyTab.getAttribute('aria-label'), 'Histórico: carregando');
  assert.equal(
    historyTab.children.find(node => node.className === 'detail-tab-spinner').getAttribute('aria-hidden'),
    'true'
  );
  for (let round = 0; round < 4; round++) {
    await Promise.all(queued.splice(0).map(release => release()));
    await settle();
  }
  await opening;
  assert.equal(started.length, 5);
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.equal(historyTab.textContent, 'Histórico (12)');
  assert.equal(historyTab.getAttribute('aria-busy'), 'false');
});

test('DETAIL-TABS-04: saveData adia abas não ativas e as carrega ao serem selecionadas', async () => {
  const ui = await interfaceFixture({ navigator: { connection: { saveData: true } } });
  await ui.openDocument(project(demoContracts[0]));
  assert.equal(ui.documentRequests.length, 1);
  assert.equal(ui.relatedRequests.length, 0);
  assert.equal(ui.nodes.get('detail-tab-historico').dataset.state, 'deferred');
  await ui.nodes.get('detail-tab-historico').fire('click');
  await settle();
  assert.equal(ui.relatedRequests.length, 1);
  assert.equal(ui.nodes.get('detail-tab-historico').dataset.state, 'loaded');
  assert.equal(ui.nodes.get('detail-tab-arquivos').dataset.state, 'deferred');
});

test('RELATED-UI-01: quatro abas carregam em background e exibem dados e links corretos', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(document(1)));
  const sections = ui.nodes.get('details-content').children.filter(n => n.className === 'related-section');
  assert.equal(sections.length, 4);
  assert.equal(ui.relatedRequests.length, 4);
  assert(ui.relatedRequests.every(request => request.size === 10));
  for (const section of sections) {
    assert.equal(section.hidden, true);
    assert.match(section.children[0].textContent, /\(\d+\)$/);
    assert(section.children[2].children.length > 0);
    assert.equal(section.getAttribute('aria-busy'), 'false');
  }
  assert.equal(ui.relatedRequests.length, 4);
  const files = sections.find(s => s.dataset.resource === 'arquivos');
  assert.equal(files.children[2].children[0].children.at(-1).textContent, 'Baixar arquivo');
  assert.match(files.children[2].children[0].children.at(-1).href, /\/arquivos\/1$/);
  const atas = sections.find(s => s.dataset.resource === 'atas');
  const ataLink = atas.children[2].children[0].children.at(-1);
  assert.equal(ataLink.textContent, 'Abrir Ata');
  assert.equal(new URL(ataLink.href).searchParams.get('detalhe'), 'ata/00000000000000/2026/1/1');
  assert.equal(new URL(ataLink.href).searchParams.get('aba'), 'detalhes');
  const contracts = sections.find(s => s.dataset.resource === 'contratos');
  assert.match(
    contracts.children[2].children[1].children[1].children.at(-1).children[1].textContent,
    /9\.007\.199\.254\.740\.993,12345/
  );
  const history = sections.find(s => s.dataset.resource === 'historico');
  assert(
    history.children[2].children[1].children[1].children.some(
      field => field.children[1].textContent === 'Exigência Legal'
    )
  );
  await ui.nodes.get('detail-tab-arquivos').fire('click');
  assert.equal(files.hidden, false);
  assert.equal(ui.relatedRequests.length, 4);
  await ataLink.fire('click');
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(new URL(ui.browser.href()).searchParams.get('detalhe'), 'ata/00000000000000/2026/1/1');
  assert.equal(ui.nodes.get('detail-tab-partesenvolvidas').dataset.resource, 'partesenvolvidas');
  assert.equal(ui.nodes.get('details-back').hidden, false);
  await ui.nodes.get('details-back').fire('click');
  assert.equal(new URL(ui.browser.href()).searchParams.get('detalhe'), 'edital/00000000000000/2026/1');
  assert.equal(new URL(ui.browser.href()).searchParams.get('aba'), 'arquivos');
  assert.equal(ui.nodes.get('detail-tab-arquivos').getAttribute('aria-selected'), 'true');
  assert.equal(ui.nodes.get('details-back').hidden, true);
});
test('RELATED-UI-07: cartões vinculados exibem órgão e unidade no formato do PNCP', async () => {
  const ui = await interfaceFixture({
    relatedHandler: async (payload, options, core) => {
      const result = await core.documentRelated(
        payload.document,
        payload.resource,
        payload.page,
        payload.size,
        options.signal
      );
      if (payload.resource === 'contratos')
        for (const row of result.data) {
          row.orgao_cnpj = '01234567000189';
          row.orgao_nome = 'Órgão X';
          row.unidade_codigo = '0001';
          row.unidade_nome = 'Unidade X';
        }
      return result;
    }
  });
  await ui.openDocument(project(document(1)));
  const section = ui.nodes
      .get('details-content')
      .children.find(node => node.className === 'related-section' && node.dataset.resource === 'contratos'),
    card = section.children[2].children[0];
  const fields = card.children[1].children.map(wrap => [wrap.children[0].textContent, wrap.children[1].textContent]);
  assert.deepEqual(fields.find(([label]) => label === 'Órgão')[1], '01.234.567/0001-89 - Órgão X');
  assert.deepEqual(fields.find(([label]) => label === 'Unidade')[1], '0001 - Unidade X');
});

test('RELATED-UI-02: paginação de arquivos e histórico é independente dos itens e das outras seções', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(document(1)));
  const sections = ui.nodes.get('details-content').children.filter(n => n.className === 'related-section');
  for (const resource of ['arquivos', 'historico']) {
    const section = sections.find(s => s.dataset.resource === resource);
    await ui.nodes.get(`detail-tab-${resource}`).fire('click');
    const pager = section.children[4];
    assert.equal(pager.hidden, false);
    await paginationButton(pager, 'next').fire('click');
    assert.equal(section.children[2].children.length, 2);
    assert.equal(paginationButton(pager, 'next').disabled, true);
    assert.equal(paginationButton(pager, 2).getAttribute('aria-current'), 'page');
    await paginationButton(pager, 'first').fire('click');
    assert.equal(section.children[2].children.length, 10);
  }
  assert.equal(ui.itemRequests.length, 1);
  assert.equal(ui.relatedRequests.length, 8);
  assert.equal(ui.nodes.get('detail-tab-arquivos').textContent, 'Arquivos (12)');
  assert.equal(ui.nodes.get('detail-tab-historico').textContent, 'Histórico (12)');
});
test('RELATED-UI-03: falha em uma listagem permite repetir e não impede as outras', async () => {
  let failures = 1;
  const ui = await interfaceFixture({
    relatedHandler: async (payload, options, core) => {
      if (payload.resource === 'arquivos' && failures-- > 0) throw new Error('Arquivos indisponíveis.');
      return core.documentRelated(payload.document, payload.resource, payload.page, payload.size, options.signal);
    }
  });
  await ui.openDocument(project(document(1)));
  const sections = ui.nodes.get('details-content').children.filter(n => n.className === 'related-section'),
    files = sections[0];
  assert.equal(files.children[1].children[0].hidden, false);
  assert.equal(files.children[3].textContent, 'Arquivos indisponíveis.');
  assert.equal(ui.nodes.get('detail-tab-arquivos').textContent, 'Arquivos (—)');
  const atas = sections[1];
  assert.equal(atas.children[2].children.length, 3);
  assert.equal(ui.nodes.get('detail-tab-atas').textContent, 'Atas de Registro de Preço (3)');
  await files.children[1].children[0].fire('click');
  assert.equal(files.children[2].children.length, 10);
  assert.equal(files.children[1].children[0].hidden, true);
  assert.equal(ui.itemRequests.length, 1);
});

test('RELATED-UI-06: data não reconhecida conserva os registros recebidos e o texto da fonte', async () => {
  const ui = await interfaceFixture({
    relatedHandler: async (payload, options, core) => {
      const result = await core.documentRelated(
        payload.document,
        payload.resource,
        payload.page,
        payload.size,
        options.signal
      );
      if (payload.resource === 'arquivos') result.data[0].data_publicacao = 'Data não informada';
      return result;
    }
  });
  await ui.openDocument(project(document(1)));
  assert.equal(ui.nodes.get('detail-tab-arquivos').dataset.state, 'loaded');
  assert.equal(ui.nodes.get('detail-tab-arquivos').textContent, 'Arquivos (12)');
  assert.equal(ui.nodes.get('detail-panel-arquivos').children[2].children.length, 10);
  assert(ui.all.some(node => node.textContent === 'Data não informada'));
});

test('RELATED-PAGES-01: páginas numeradas, limites e falha preservam a página confirmada de cada lista', async () => {
  let fail = false,
    release;
  const ui = await interfaceFixture({
    relatedHandler: async (payload, options, core) => {
      if (payload.resource !== 'arquivos')
        return core.documentRelated(payload.document, payload.resource, payload.page, payload.size, options.signal);
      if (payload.page === 6 && fail) {
        await new Promise(resolve => {
          release = resolve;
        });
        throw new Error('Página indisponível.');
      }
      return {
        page: payload.page,
        size: 10,
        total: 92,
        total_pages: 10,
        has_more: payload.page < 10,
        data: [{ titulo: `Arquivo da página ${payload.page}` }]
      };
    }
  });
  await ui.openDocument(project(document(1)));
  await ui.nodes.get('detail-tab-arquivos').fire('click');
  const section = ui.nodes.get('detail-panel-arquivos'),
    pager = section.children[4],
    list = section.children[2],
    scrolls = [];
  list.scrollIntoView = options => scrolls.push(options);
  const pages = () => pager.children[2].children.map(button => button.dataset.page);
  assert.equal(section.children[3].dataset.loading, 'false');
  assert.equal(scrolls.length, 0);
  assert.deepEqual(pages(), ['1', '2', '3', '4', '5']);
  assert.equal(paginationButton(pager, 'first').disabled, true);
  await paginationButton(pager, 5).fire('click');
  assert.deepEqual(pages(), ['3', '4', '5', '6', '7']);
  assert.match(section.children[2].children[0].children[0].textContent, /página 5/);
  assert.equal(scrolls.length, 1);
  assert.deepEqual(scrolls[0], { block: 'start' });
  fail = true;
  const pending = paginationButton(pager, 6).fire('click');
  await tick();
  assert.equal(pager.getAttribute('aria-busy'), 'true');
  assert.equal(section.children[3].dataset.loading, 'true');
  assert.equal(paginationButton(pager, 'last').disabled, true);
  assert.equal(paginationButton(pager, 5).disabled, true);
  release();
  await pending;
  assert.equal(paginationButton(pager, 5).getAttribute('aria-current'), 'page');
  assert.equal(paginationButton(pager, 'next').disabled, false);
  assert.equal(pager.getAttribute('aria-busy'), 'false');
  assert.equal(section.children[3].textContent, 'Página indisponível.');
  assert.equal(section.children[3].dataset.loading, 'false');
  assert.equal(scrolls.length, 1);
  fail = false;
  await paginationButton(pager, 'last').fire('click');
  assert.deepEqual(pages(), ['6', '7', '8', '9', '10']);
  assert.equal(paginationButton(pager, 10).getAttribute('aria-current'), 'page');
  assert.equal(paginationButton(pager, 'next').disabled, true);
  assert.equal(paginationButton(pager, 'last').disabled, true);
  assert.equal(scrolls.length, 2);
  assert.deepEqual(scrolls[1], { block: 'start' });
  await paginationButton(pager, 'first').fire('click');
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
  assert.equal(ui.relatedRequests.filter(request => request.resource === 'historico').length, 1);
});
test('RELATED-UI-04: HTTP 404 de contratos exibe zero, listas vazias e ausência de identificação são tratadas', async () => {
  const ui = await interfaceFixture({
    itemFetcher: url =>
      url.includes('/contratos/contratacao/') ? Promise.resolve(new Response(null, { status: 404 })) : demoFetch(url)
  });
  await ui.openDocument(project(document(5)));
  let sections = ui.nodes.get('details-content').children.filter(n => n.className === 'related-section');
  for (const section of sections) {
    assert.match(section.children[2].children[0].textContent, /Nenhum registro/);
    assert.equal(section.children[4].hidden, true);
    assert.match(ui.nodes.get(`detail-tab-${section.dataset.resource}`).textContent, /\(0\)$/);
  }
  assert.equal(ui.nodes.get('detail-tab-contratos').textContent, 'Contratos/Empenhos (0)');
  assert.equal(ui.nodes.get('detail-tab-contratos').dataset.state, 'loaded');
  assert.equal(ui.nodes.get('detail-panel-contratos').children[1].children[0].hidden, true);
  const count = ui.relatedRequests.length;
  await ui.openDocument(project(document(1, { numero_sequencial: null })));
  sections = ui.nodes.get('details-content').children.filter(n => n.className === 'related-section');
  for (const section of sections) {
    assert.match(section.children[3].textContent, /não forneceu CNPJ/);
    assert.match(ui.nodes.get(`detail-tab-${section.dataset.resource}`).textContent, /\(—\)$/);
  }
  assert.equal(ui.relatedRequests.length, count);
});
test('RELATED-UI-05: fechar os detalhes cancela todas as consultas e descarta uma resposta atrasada', async () => {
  const resolutions = [],
    signals = [];
  const ui = await interfaceFixture({
    relatedHandler: (payload, options, core) => {
      if (payload.document.sequencial === '1') {
        signals.push(options.signal);
        return new Promise(resolve => resolutions.push(resolve));
      }
      return core.documentRelated(payload.document, payload.resource, payload.page, payload.size, options.signal);
    }
  });
  const pending = ui.openDocument(project(document(1)));
  await settle();
  const section = ui.nodes.get('details-content').children.find(n => n.className === 'related-section');
  ui.nodes.get('details-dialog').close();
  assert(signals.length > 0);
  assert(signals.every(signal => signal.aborted));
  await ui.openDocument(project(document(2)));
  for (const resolve of resolutions)
    resolve({ page: 1, size: 10, data: [{ titulo: 'Resposta antiga' }], total: 1, total_pages: 1, has_more: false });
  await pending;
  assert.equal(section.children[2].children.length, 0);
  assert(!ui.all.some(n => n.textContent === 'Resposta antiga'));
  assert(
    !ui.relatedRequests.some(p => p.document.sequencial === '1' && ['contratos', 'historico'].includes(p.resource))
  );
});

test('HEADER-UI-03: botão de menu do cabeçalho aparece somente em colunas filtráveis', async () => {
  const ui = await interfaceFixture();
  const columns = Object.fromEntries(ui.tableColumns().map(column => [column.field, column]));
  for (const field of ['titulo', 'objeto_compra', 'data_atualizacao_pncp', 'orgao_cnpj', 'tem_resultado'])
    assert.equal(columns[field].filterable, false, field);
  for (const field of ['orgao_nome', 'uf', 'data_publicacao_pncp', 'valor_total_estimado'])
    assert.equal(columns[field].filterable, true, field);
});

test('HEADER-UI-04: filtrar por coluna abre o campo correspondente nos três tipos sem pesquisar antes de aplicar', async () => {
  const ui = await interfaceFixture();
  for (const type of ['edital', 'ata', 'contrato']) {
    if (type !== 'edital') {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
    }
    const before = ui.requests.length,
      href = ui.browser.href();
    for (const column of ui.tableColumns().filter(column => column.filterable)) {
      await ui.columnAction(column.field, 'filter');
      assert.equal(ui.nodes.get('filters-dialog').open, true);
      assert.equal(ui.focusedField(), `filter-${column.domain || column.native_range[0]}`, `${type}: ${column.field}`);
      assert.equal(ui.requests.length, before);
      assert.equal(ui.browser.href(), href);
      ui.nodes.get('filters-dialog').close();
    }
  }
});

test('HEADER-UI-05: intervalo da coluna recebe foco sem aguardar listas de opções', async () => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    waitOptions: false,
    domainHandler: async (payload, options, core) => {
      await gate;
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  const opening = ui.columnAction('data_publicacao_pncp', 'filter');
  try {
    await settle();
    assert.equal(ui.focusedField(), 'filter-data_publicacao_inicio');
    assert(!ui.field('data_publicacao_inicio').disabled);
    assert.equal(ui.field('ufs').disabled, true);
  } finally {
    release();
    await opening;
    await ui.optionsReady;
  }
});

test('HEADER-UI-06: campo da coluna é focado quando suas opções chegam, sem aguardar outros catálogos', async () => {
  let release, blocked;
  const gate = new Promise(resolve => {
      release = resolve;
    }),
    loading = new Promise(resolve => {
      blocked = resolve;
    });
  const ui = await interfaceFixture({
    waitOptions: false,
    domainHandler: async (payload, options, core) => {
      if (payload.field !== null) {
        blocked();
        await gate;
      }
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  await loading;
  const opening = ui.columnAction('orgao_nome', 'filter');
  try {
    await settle();
    assert.equal(ui.field('orgaos').disabled, false);
    assert.equal(ui.focusedField(), 'filter-orgaos');
    assert(ui.fieldNames().some(name => ui.field(name).disabled));
  } finally {
    release();
    await opening;
    await ui.optionsReady;
  }
});

test('HEADER-UI-07: opções atrasadas não roubam o foco de outro campo', async () => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    waitOptions: false,
    domainHandler: async (payload, options, core) => {
      await gate;
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  const opening = ui.columnAction('orgao_nome', 'filter');
  try {
    await settle();
    assert.equal(ui.focusedField(), 'filter-orgaos');
    ui.field('data_publicacao_inicio').focus();
    release();
    await opening;
    await ui.optionsReady;
    assert.equal(ui.focusedField(), 'filter-data_publicacao_inicio');
  } finally {
    release();
    await opening;
    await ui.optionsReady;
  }
});

test('ORDER-UI-01: seletor acompanha o tipo, preserva a ordenação do link e restaura o padrão ao trocar de documento', async () => {
  const ui = await interfaceFixture({
      href: 'https://example.test/?tipos_documento=edital&ordenacao=-valor_total_estimado'
    }),
    options = () => ui.nodes.get('order').children.map(option => option.value);
  assert.deepEqual(options(), ['-data', 'data', 'relevancia', 'numero_controle_pncp', '-valor_total_estimado']);
  assert.equal(ui.nodes.get('order').value, '-valor_total_estimado');
  assert.equal(ui.requests[0].order, '-valor_total_estimado');
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  assert.deepEqual(options(), [
    '-data',
    'data',
    'relevancia',
    'numero_contratacao',
    'numero_controle_pncp',
    'data_inicio_vigencia',
    'valor_global'
  ]);
  assert.equal(ui.state().order, '-data');
  ui.nodes.get('order').value = 'valor_global';
  await ui.nodes.get('order').fire('change');
  assert.equal(ui.requests.at(-1).order, 'valor_global');
  assert.equal(new URL(ui.browser.href()).searchParams.get('ordenacao'), 'valor_global');
  ui.nodes.get('document-type').value = 'ata';
  await ui.nodes.get('document-type').fire('change');
  assert.deepEqual(options(), ['-data', 'data', 'relevancia']);
  assert.equal(ui.state().order, '-data');
  await ui.browser.back();
  assert.equal(ui.nodes.get('document-type').value, 'contrato');
  assert.equal(ui.nodes.get('order').value, 'valor_global');
  assert(options().includes('valor_global'));
  assert(!options().includes('valor'));
});

test('ORDER-UI-02: relevância sem texto funciona nos três tipos pela URL e pelo seletor, inclusive ao limpar o texto', async () => {
  for (const document_type of ['edital', 'ata', 'contrato']) {
    const ui = await interfaceFixture({
      href: `https://example.test/?tipos_documento=${document_type}&ordenacao=relevancia`
    });
    const check = () => {
      assert.equal(ui.requests.at(-1).document_type, document_type);
      assert.equal(ui.requests.at(-1).order, 'relevancia');
      assert.equal(ui.nodes.get('order').value, 'relevancia');
      assert.equal(new URL(ui.browser.href()).searchParams.get('ordenacao'), 'relevancia');
      assert.equal(ui.nodes.get('notice').hidden, true);
    };
    check();
    assert.equal(ui.requests.at(-1).q, '');
    ui.nodes.get('order').value = 'data';
    await ui.nodes.get('order').fire('change');
    ui.nodes.get('order').value = 'relevancia';
    await ui.nodes.get('order').fire('change');
    check();
    assert.equal(ui.requests.at(-1).q, '');
    ui.nodes.get('search').value = 'firewall';
    await ui.nodes.get('search-form').fire('submit');
    check();
    assert.equal(ui.requests.at(-1).q, 'firewall');
    ui.nodes.get('search').value = '';
    await ui.nodes.get('search-form').fire('submit');
    check();
    assert.equal(ui.requests.at(-1).q, '');
  }
});

test('ORDER-UI-03: ordenar pela coluna Atualização pesquisa com o texto digitado', async () => {
  const ui = await interfaceFixture();
  const search = ui.nodes.get('search');
  search.value = 'firewall';
  await ui.columnAction('data_atualizacao_pncp', 'asc');
  assert.equal(search.value, 'firewall');
  assert.equal(ui.requests.at(-1).q, 'firewall');
  assert.equal(ui.requests.at(-1).order, 'data');
  assert.equal(ui.nodes.get('order').value, 'data');
  const params = new URL(ui.browser.href()).searchParams;
  assert.equal(params.get('q'), 'firewall');
  assert.equal(params.get('ordenacao'), 'data');
});

test('EXPORT-UI-01: o menu baixa o CSV completo dos últimos critérios concluídos sem modal', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('search').value = 'firewall';
  await ui.nodes.get('search-form').fire('submit');
  const completed = ui.state();
  ui.nodes.get('search').value = 'texto ainda não pesquisado';
  assert.equal(ui.nodes.get('export-all-button').disabled, false);
  assert.equal(ui.nodes.get('export-page-button').disabled, false);
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.nodes.has('export-dialog'), false);
  assert.equal(ui.nodes.has('download-csv'), false);
  assert.equal(ui.exportRequests.length, 1);
  assert.deepEqual(ui.exportRequests[0], { query: completed });
  assert.equal(ui.downloads.length, 1);
  assert.equal(ui.downloads[0].filename, 'contratos-web.csv');
  assert.match(ui.nodes.get('notice-message').textContent, /6 linhas exportadas/);
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-busy'), 'false');
  assert.equal(ui.nodes.get('export-all-button').disabled, false);
  assert.equal(ui.nodes.get('export-page-button').disabled, false);
});

test('EXPORT-UI-01B: consulta vazia mantém a exportação completa e desabilita somente a página atual', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('search').value = 'benchmark-ui';
  await ui.nodes.get('search-form').fire('submit');
  assert.equal(ui.state().q, 'benchmark-ui');
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.equal(ui.nodes.get('export-all-button').disabled, false);
  assert.equal(ui.nodes.get('export-page-button').disabled, true);
  assert.equal(ui.nodes.get('mobile-export-all-button').disabled, false);
  assert.equal(ui.nodes.get('mobile-export-page-button').disabled, true);
});

test('MOBILE-UI-01: menu mobile alterna a visualização e exporta os dois escopos diretamente', async () => {
  const ui = await interfaceFixture(),
    view = ui.nodes.get('mobile-view-button');
  assert.equal(view.getAttribute('aria-label'), 'Ver como tabela');
  assert.equal(view.dataset.view, 'table');
  await view.fire('click');
  assert.equal(ui.mobileView(), 'table');
  assert.equal(view.getAttribute('aria-label'), 'Ver como cartões');
  assert.equal(view.dataset.view, 'cards');
  await view.fire('click');
  assert.equal(ui.mobileView(), 'cards');
  assert.equal(view.getAttribute('aria-label'), 'Ver como tabela');
  await ui.nodes.get('mobile-export-page-button').fire('click');
  assert.equal(ui.exportRequests.at(-1).scope, 'page');
  assert.equal(ui.exportRequests.at(-1).query.page, 1);
  await ui.nodes.get('mobile-export-all-button').fire('click');
  assert.equal(ui.exportRequests.at(-1).scope, undefined);
  assert.equal(ui.downloads.length, 2);
});

test('FULL-UI-01: exportação completa baixa o JSON dos últimos critérios concluídos', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('search').value = 'firewall';
  await ui.nodes.get('search-form').fire('submit');
  const completed = ui.state();
  ui.nodes.get('search').value = 'texto ainda não pesquisado';
  assert.equal(ui.nodes.get('export-full-button').disabled, false);
  assert.equal(ui.nodes.get('mobile-export-full-button').disabled, false);
  await ui.nodes.get('export-full-button').fire('click');
  assert.deepEqual(ui.fullExportRequests, [{ query: completed }]);
  assert.equal(ui.exportRequests.length, 0);
  assert.equal(ui.downloads.length, 1);
  assert.equal(ui.downloads[0].filename, 'contratos-web-completa.json');
  assert.match(
    ui.nodes.get('notice-message').textContent,
    /\d+ documentos exportados\. \d+ links disponíveis de \d+ arquivos listados\.$/
  );
  assert.equal(ui.nodes.get('export-full-button').disabled, false);
  assert.equal(ui.nodes.get('cancel-export-button').hidden, true);
  await ui.nodes.get('mobile-export-full-button').fire('click');
  assert.equal(ui.fullExportRequests.length, 2);
  assert.equal(ui.downloads.length, 2);
});

test('Exportação com indicador de resultado inválido orienta a conferir os erros do JSON', async () => {
  const ui = await interfaceFixture({
    itemFetcher: url => {
      const path = new URL(url).pathname;
      if (path === '/api/search') return { items: [demoDocuments[0]], total: 1 };
      if (path.endsWith('/itens/quantidade')) return 1;
      if (path.endsWith('/itens')) return [{ numeroItem: 1, temResultado: 'true' }];
      return demoFetch(url);
    }
  });
  await ui.nodes.get('export-full-button').fire('click');
  assert.equal(ui.downloads.length, 1);
  assert.match(ui.nodes.get('notice').className, /warning/);
  const message = ui.nodes.get('notice-message').textContent;
  assert.match(message, /1 documento exportado\./);
  assert.match(message, /1 aviso no campo “erros” do JSON/);
  assert.equal(ui.nodes.get('notice-live').textContent, message);
});

test('FULL-UI-02: exportação completa exige de 1 a 100 documentos e mostra progresso e cancelamento', async () => {
  let release;
  const ui = await interfaceFixture({
    queryHandler: async (query, options, core) => {
      const result = await core.execute(query, options.signal);
      return query.q === 'amplo' ? { ...result, total: 101, source_total: 101 } : result;
    },
    fullExportHandler: (payload, options) =>
      new Promise((resolve, reject) => {
        options.onProgress({ documents: 1, total: 4 });
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        release = resolve;
      })
  });
  ui.nodes.get('search').value = 'amplo';
  await ui.nodes.get('search-form').fire('submit');
  assert.equal(ui.nodes.get('export-full-button').disabled, true);
  assert.equal(ui.nodes.get('mobile-export-full-button').disabled, true);
  assert.equal(ui.nodes.get('export-all-button').disabled, false);
  ui.nodes.get('search').value = 'benchmark-ui';
  await ui.nodes.get('search-form').fire('submit');
  assert.equal(ui.nodes.get('export-full-button').disabled, true);
  ui.nodes.get('search').value = 'firewall';
  await ui.nodes.get('search-form').fire('submit');
  const exporting = ui.nodes.get('export-full-button').fire('click');
  await settle();
  assert.equal(ui.nodes.get('export-button').disabled, true);
  assert.equal(ui.nodes.get('export-full-button').disabled, true);
  assert.equal(ui.nodes.get('cancel-export-button').hidden, false);
  assert.equal(ui.nodes.get('cancel-export-button').getAttribute('aria-label'), 'Cancelar exportação');
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-label'), 'Gerando exportação completa');
  assert.match(ui.nodes.get('notice-message').textContent, /Exportação completa: 1 de 4 documentos…/);
  await ui.nodes.get('cancel-export-button').fire('click');
  await exporting;
  assert.equal(release !== undefined, true);
  assert.equal(ui.downloads.length, 0);
  assert.equal(ui.nodes.get('cancel-export-button').hidden, true);
  assert.equal(ui.nodes.get('cancel-export-button').getAttribute('aria-label'), 'Cancelar CSV');
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-label'), 'Exportar');
});

test('EXPORT-UI-02: geração desabilita o botão e impede exportações duplicadas', async () => {
  let finish;
  const ui = await interfaceFixture({
    exportHandler: (input, options, core) =>
      new Promise(resolve => {
        finish = async () => {
          const result = await core.export(input.query, options.signal);
          resolve(result);
        };
      })
  });
  const exporting = ui.nodes.get('export-all-button').fire('click');
  await settle();
  assert.equal(ui.nodes.get('export-button').disabled, true);
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-busy'), 'true');
  assert.equal(ui.nodes.get('export-all-button').disabled, true);
  assert.equal(ui.nodes.get('export-page-button').disabled, true);
  assert.equal(ui.nodes.get('mobile-export-all-button').disabled, true);
  assert.equal(ui.nodes.get('mobile-export-page-button').disabled, true);
  assert.match(ui.nodes.get('notice-message').textContent, /gerando CSV/);
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.exportRequests.length, 1);
  await finish();
  await exporting;
  assert.equal(ui.downloads.length, 1);
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.equal(ui.nodes.get('export-button-tooltip').textContent, 'Exportar');
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-label'), 'Exportar');
  assert.equal(ui.nodes.get('export-all-button').disabled, false);
  assert.equal(ui.nodes.get('export-page-button').disabled, false);
  assert.equal(ui.nodes.get('mobile-export-all-button').disabled, false);
  assert.equal(ui.nodes.get('mobile-export-page-button').disabled, false);
  assert.equal(ui.nodes.get('export-button').getAttribute('title'), null);
});

test('EXPORT-UI-03: falha é exibida acima da tabela e permite tentar exportar novamente', async () => {
  const ui = await interfaceFixture({
    exportHandler: () => ({ error: { code: 'EXPORT_TOO_BROAD', message: 'Delimite a pesquisa.' } })
  });
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.downloads.length, 0);
  assert.equal(ui.nodes.get('notice').className, 'notice error');
  assert.match(ui.nodes.get('notice-message').textContent, /Falha ao exportar CSV: Delimite a pesquisa/);
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-busy'), 'false');
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.exportRequests.length, 2);
});

test('EXPORT-UI-04: uma nova consulta cancela a exportação e descarta seu download tardio', async () => {
  let finish, signal;
  const source = service([document(1, { numero_controle_pncp: '00000000000000-1-000002/2026' })]);
  const ui = await interfaceFixture({
    queryHandler: (query, { signal }) => source.service.execute(query, signal),
    exportHandler: (input, options) => {
      signal = options.signal;
      return new Promise(resolve => {
        finish = () => resolve({ chunks: [new TextEncoder().encode('csv antigo')], metadata: { exported_rows: 1 } });
      });
    }
  });
  const exporting = ui.nodes.get('export-all-button').fire('click');
  await settle();
  await ui.request({ page: 1 });
  assert.equal(signal.aborted, true);
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.match(ui.nodes.get('notice-message').textContent, /exportação em andamento foi cancelada pela nova consulta/i);
  assert.match(ui.nodes.get('notice-message').textContent, /identificadores conflitantes/i);
  assert.equal(ui.nodes.get('notice').className, 'notice warning');
  finish();
  await exporting;
  assert.equal(ui.downloads.length, 0);
  assert.equal(ui.nodes.get('notice').hidden, false);
  assert.equal(ui.nodes.get('export-button').getAttribute('aria-busy'), 'false');
});

test('STARTUP-UI-01: abrir a aplicação consulta a primeira página sem texto ou filtros', async () => {
  const ui = await interfaceFixture();
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.requests[0], {
    api_version: '2.0',
    document_type: 'edital',
    q: '',
    status: 'todos',
    pncp_filters: {},
    order: '-data',
    page: 1,
    size: 100
  });
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  assert.equal(ui.nodes.get('result-status').textContent, '64 editais. Exibindo 1 a 64.');
  assert.equal(ui.nodes.get('table-loader').hidden, true);
  assert.equal(ui.nodes.get('export-button').disabled, false);
});

test('STARTUP-UI-02: falha da pesquisa inicial usa o aviso de consulta e permite tentar novamente', async () => {
  let fail = true;
  const ui = await interfaceFixture({
    queryHandler: async (input, options, core) =>
      fail
        ? { error: { code: 'PNCP_UNAVAILABLE', message: 'PNCP indisponível.' } }
        : await core.execute(input, options.signal)
  });
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.nodes.get('startup-error').hidden, true);
  assert.match(ui.nodes.get('notice-message').textContent, /PNCP indisponível/);
  assert.equal(ui.nodes.get('retry-button').hidden, false);
  assert.equal(ui.nodes.get('table-loader').hidden, true);
  fail = false;
  await ui.nodes.get('retry-button').fire('click');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  assert.equal(ui.nodes.get('notice').hidden, true);
});

test('A conclusão da consulta mantém o aviso offline', async () => {
  for (const error of [null, { code: 'PNCP_TRANSPORT_ERROR', message: 'Conexão interrompida.' }]) {
    const ui = await interfaceFixture({
      navigator: { onLine: false },
      queryHandler: (input, options, core) => (error ? { error } : core.execute(input, options.signal))
    });
    const warning = ui.nodes.get('connectivity-notice');
    assert.equal(warning.hidden, false);
    assert.equal(warning.dataset.kind, 'offline');
  }
});

test('A troca de tipo remove a mensagem de lista vazia da consulta anterior mesmo quando a nova falha', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?ordenacao=data',
    queryHandler: async (input, options, core) =>
      input.document_type === 'contrato'
        ? { error: { code: 'PNCP_UNAVAILABLE', message: 'PNCP indisponível.' } }
        : { ...(await core.execute(input, options.signal)), data: [], total: 0 }
  });
  assert.match(ui.placeholder().children[0].textContent, /Nenhum registro encontrado/);
  assert.equal(ui.sortOrder(), 'data');
  await ui.browser.visit('?tipos_documento=contrato');
  assert.match(ui.nodes.get('notice-message').textContent, /PNCP indisponível/);
  assert.match(ui.placeholder().children[0].textContent, /Informe uma pesquisa/);
  assert.equal(ui.placeholder().children.length, 1);
  assert.equal(ui.sortOrder(), '-data');
});

test('SEARCH-FOCUS-01: o foco acompanha Pesquisar, Cancelar e a conclusão da consulta', async () => {
  let finish;
  const ui = await interfaceFixture({
    queryHandler: async (input, options, core) =>
      input.q === 'lenta'
        ? new Promise(resolve => {
            finish = () => resolve(core.execute(input, options.signal));
          })
        : core.execute(input, options.signal)
  });
  ui.nodes.get('search').value = 'lenta';
  ui.nodes.get('search-button').focus();
  const submitting = ui.nodes.get('search-form').fire('submit');
  await settle();
  assert.equal(ui.focusedField(), 'cancel-button');
  finish();
  await submitting;
  await settle();
  assert.equal(ui.focusedField(), 'search-button');
});

test('QUERY-URL-UI-01: link inicial restaura contrato, texto, filtros, status, ordenação e página sem consultar a primeira', async () => {
  const href =
    'https://example.test/contratos-web/?demo=1&tipos_documento=contrato&q=firewall&status=vigente&ordenacao=data&pagina=3&ufs=SP%7CDF&possui_nfe=false&valor_global_min=0.00#resultados';
  const ui = await interfaceFixture({
    href,
    queryHandler: async (input, options, core) => ({
      ...(await core.execute({ document_type: input.document_type, size: 100 }, options.signal)),
      page: input.page,
      total: 500,
      last_page: 5,
      last_row: 500
    })
  });
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.requests[0], {
    api_version: '2.0',
    document_type: 'contrato',
    q: 'firewall',
    status: 'vigente',
    order: 'data',
    page: 3,
    size: 100,
    pncp_filters: { ufs: ['SP', 'DF'], possui_nfe: false, valor_global_min: '0.00' }
  });
  assert.equal(ui.nodes.get('search').value, 'firewall');
  assert.equal(ui.nodes.get('document-type').value, 'contrato');
  assert.equal(ui.nodes.get('order').value, 'data');
  assert(ui.tableColumns().some(column => column.field === 'valor_global'));
  assert.equal(ui.state().page, 3);
  assert.equal(ui.browser.entries.length, 1);
  const url = new URL(ui.browser.href());
  assert.equal(url.searchParams.get('demo'), '1');
  assert.equal(url.hash, '#resultados');
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.nodes.get('status').value, 'vigente');
  assert.equal(ui.draft().pncp_filters.possui_nfe, false);
});

test('QUERY-URL-UI-02: alterações aplicadas, páginas e detalhes atualizam a URL; rascunhos preservam o link', async () => {
  const source = service(Array.from({ length: 164 }, (_, i) => document(i + 1)));
  const ui = await interfaceFixture({ queryHandler: input => source.service.execute(input) }),
    params = () => new URL(ui.browser.href()).searchParams;
  ui.nodes.get('search').value = 'Obras + reparos & manutenção';
  await ui.nodes.get('search-form').fire('submit');
  assert.equal(params().get('q'), 'Obras + reparos & manutenção');
  assert.equal(params().get('pagina'), '1');
  await ui.request({ page: 2 });
  assert.equal(params().get('pagina'), '2');
  assert.equal(ui.state().page, 2);
  const unchanged = ui.browser.href();
  await ui.nodes.get('filters-button').fire('click');
  await ui.setFilter('srp', false);
  assert.equal(ui.browser.href(), unchanged);
  ui.nodes.get('filters-dialog').close();
  assert.equal(ui.browser.href(), unchanged);
  await ui.nodes.get('filters-button').fire('click');
  await ui.setFilter('srp', false);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(params().get('srp'), 'false');
  assert.equal(params().get('pagina'), '1');
  ui.nodes.get('order').value = 'data';
  await ui.nodes.get('order').fire('change');
  assert.equal(params().get('ordenacao'), 'data');
  await ui.openDocument(project(document(1)));
  assert.equal(params().get('detalhe'), 'edital/00000000000000/2026/1');
  assert.equal(params().get('aba'), 'detalhes');
  await ui.nodes.get('clear-button').fire('click');
  assert.equal(params().has('q'), false);
  assert.equal(params().has('srp'), false);
  assert.equal(params().get('ordenacao'), '-data');
  assert.equal(params().get('pagina'), '1');
});

test('QUERY-URL-UI-03: Voltar e Avançar restauram critérios, página, colunas e tipo sem criar novas entradas', async () => {
  const ui = await interfaceFixture({
    queryHandler: async (input, options, core) => ({
      ...(await core.execute({ document_type: input.document_type, size: 100 }, options.signal)),
      page: input.page,
      total: 500,
      last_page: 5,
      last_row: 500
    })
  });
  ui.nodes.get('search').value = 'firewall';
  await ui.nodes.get('search-form').fire('submit');
  await ui.request({ page: 2 });
  const shared = ui.browser.href(),
    expected = ui.state();
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  await ui.nodes.get('filters-button').fire('click');
  await ui.setFilter('possui_nfe', false);
  ui.nodes.get('status').value = 'vigente';
  await ui.nodes.get('apply-filters').fire('click');
  const length = ui.browser.entries.length,
    requests = ui.requests.length;
  await ui.browser.back();
  assert.equal(ui.requests.length, requests, 'resultado em cache evita nova consulta');
  assert.equal(ui.state().document_type, 'contrato');
  assert.deepEqual(ui.state().pncp_filters, {});
  await ui.browser.back();
  assert.equal(ui.browser.href(), shared);
  assert.deepEqual(ui.state(), expected);
  assert.equal(ui.nodes.get('search').value, 'firewall');
  assert(ui.tableColumns().some(column => column.field === 'valor_total_estimado'));
  assert.equal(ui.browser.entries.length, length);
  await ui.browser.forward();
  assert.equal(ui.state().document_type, 'contrato');
  assert.equal(ui.state().page, 1);
  assert.equal(ui.nodes.get('search').value, '');
  assert(ui.tableColumns().some(column => column.field === 'valor_global'));
  await ui.browser.forward();
  assert.equal(ui.state().pncp_filters.possui_nfe, false);
  assert.equal(ui.state().status, 'vigente');
  assert.equal(ui.browser.entries.length, length);
});

test('QUERY-URL-UI-04: atualizar, repetir falha e exportar preservam a página e não duplicam o histórico', async () => {
  let failed = true;
  const source = service(Array.from({ length: 164 }, (_, i) => document(i + 1))),
    ui = await interfaceFixture({
      href: 'https://example.test/?q=firewall&pagina=2',
      queryHandler: input => {
        if (failed) throw new Error('Fonte indisponível');
        return source.service.execute(input);
      }
    });
  assert.equal(ui.requests[0].page, 2);
  assert.equal(ui.browser.entries.length, 1);
  failed = false;
  await ui.nodes.get('retry-button').fire('click');
  assert.equal(ui.requests.at(-1).page, 2);
  assert.equal(ui.state().page, 2);
  await ui.nodes.get('refresh-button').fire('click');
  assert.equal(ui.requests.at(-1).page, 2);
  assert.equal(ui.browser.entries.length, 1);
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.exportRequests.at(-1).query.page, 2);
  assert.equal(ui.exportRequests.at(-1).query.q, 'firewall');
  assert.equal(ui.browser.entries.length, 1);
});

test('Atualizar na área vazia e na barra repete a última busca confirmada', async () => {
  const empty = service([]).service;
  const ui = await interfaceFixture({
    href: 'https://example.test/?q=consulta+vazia',
    queryHandler(input) {
      if (input.q === 'consulta com falha') throw new Error('Fonte indisponível');
      return empty.execute(input);
    }
  });
  const search = ui.nodes.get('search');
  for (const button of [
    () => ui.all.filter(node => node.tagName === 'button' && node.textContent === 'Atualizar').at(-1),
    () => ui.nodes.get('refresh-button')
  ]) {
    search.value = 'consulta com falha';
    await ui.nodes.get('search-form').fire('submit');
    assert.match(ui.nodes.get('notice-message').textContent, /Fonte indisponível/);
    await ui.nodes.get('retry-button').fire('click');
    assert.equal(ui.requests.at(-1).q, 'consulta com falha');

    await button().fire('click');
    assert.equal(ui.requests.at(-1).q, 'consulta vazia');
    assert.equal(search.value, 'consulta vazia');
    assert.equal(new URL(ui.browser.href()).searchParams.get('q'), 'consulta vazia');
  }
});

test('QUERY-URL-UI: página que deixou de existir oferece retorno à última disponível', async () => {
  const ui = await interfaceFixture({ href: 'https://example.test/?q=firewall&pagina=2' });
  const button = ui.nodes.get('retry-button');
  assert.equal(button.textContent, 'Ir para a página 1');
  await button.fire('click');
  assert.equal(new URL(ui.browser.href()).searchParams.get('pagina'), '1');
  assert.equal(new URL(ui.browser.href()).searchParams.get('q'), 'firewall');
  assert.equal(ui.nodes.get('result-title').textContent, '6 editais');
});

test('QUERY-URL-UI-05: URL inválida mostra erro sem pesquisa inicial e pode ser corrigida pela interface', async () => {
  for (const search of ['?pagina=101', '?tipos_documento=contrato&srp=false', '?srp=0', '?q=a&q=b']) {
    const ui = await interfaceFixture({ href: 'https://example.test/' + search });
    assert.equal(ui.requests.length, 0);
    assert.equal(ui.nodes.get('startup-error').hidden, true);
    assert.match(ui.nodes.get('notice-message').textContent, /Parâmetros inválidos na URL/);
    assert.equal(ui.nodes.get('retry-button').hidden, true);
    assert.equal(ui.nodes.get('clear-button').hidden, false);
    assert.equal(ui.nodes.get('export-button').disabled, true);
    assert.equal(ui.browser.href(), 'https://example.test/' + search);
    await ui.nodes.get('clear-button').fire('click');
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].page, 1);
    assert.equal(ui.nodes.get('notice').hidden, true);
    assert.equal(new URL(ui.browser.href()).searchParams.has('srp'), false);
  }
});

test('QUERY-URL-UI-06: navegar no histórico cancela a busca pendente e resposta antiga não muda URL ou resultado', async () => {
  let finish, signal;
  const ui = await interfaceFixture({
    queryHandler: async (input, options, core) => {
      if (input.q === 'atrasada') {
        signal = options.signal;
        await new Promise(resolve => {
          finish = resolve;
        });
      }
      return core.execute({ ...input, q: '' });
    }
  });
  const original = ui.browser.href();
  ui.nodes.get('search').value = 'atrasada';
  const searching = ui.nodes.get('search-form').fire('submit');
  await settle();
  const goingBack = ui.browser.back();
  await settle();
  assert.equal(signal.aborted, true);
  assert.equal(ui.browser.href(), original);
  assert.equal(ui.state().q, '');
  finish();
  await searching;
  await goingBack;
  assert.equal(ui.browser.href(), original);
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
});

test('QUERY-URL-UI: Avançar de uma URL inválida restaura a busca mesmo quando os critérios são iguais', async () => {
  const invalid = 'https://example.test/?pagina=101',
    ui = await interfaceFixture({ href: invalid });
  await ui.nodes.get('clear-button').fire('click');
  const valid = ui.browser.href(),
    query = ui.state(),
    page = ui.renderedPage();
  assert(page.ids.length > 0);
  await ui.browser.back();
  assert.equal(ui.browser.href(), invalid);
  assert.match(ui.nodes.get('notice-message').textContent, /Parâmetros inválidos na URL/);
  assert.equal(ui.nodes.get('clear-button').hidden, false);
  assert.equal(ui.nodes.get('export-button').disabled, true);
  await ui.browser.forward();
  assert.equal(ui.browser.href(), valid);
  assert.deepEqual(ui.state(), query);
  assert.deepEqual(ui.renderedPage(), page);
  assert.equal(ui.nodes.get('notice').hidden, true);
  assert.equal(ui.nodes.get('clear-button').hidden, true);
  assert.equal(ui.nodes.get('export-button').disabled, false);
  assert.equal(ui.nodes.get('export-page-button').disabled, false);
  assert.equal(ui.requests.length, 1, 'A página válida pode ser restaurada do cache');
  assert.equal(ui.browser.entries.length, 2);
  await ui.nodes.get('export-page-button').fire('click');
  assert.deepEqual(ui.exportRequests[0], { query, scope: 'page' });
  assert.equal(ui.downloads.length, 1);
});

test('QUERY-URL-UI-07: navegação durante a inicialização utiliza a URL atual na primeira consulta', async () => {
  const ui = await interfaceFixture({ deferTableReady: true, href: 'https://example.test/?q=antigo' });
  await ui.browser.visit('https://example.test/?tipos_documento=ata&ordenacao=data&pagina=1');
  assert.equal(ui.requests.length, 0);
  await ui.startTable();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].document_type, 'ata');
  assert.equal(ui.requests[0].q, '');
  assert.equal(ui.requests[0].order, 'data');
  assert.equal(ui.nodes.get('result-title').textContent, '24 atas');
});

test('TABLE-FOOTER-01: total real no rodapé, aviso de janela no marcador e demais avisos acima da tabela', async () => {
  let total = 4143240,
    extraWarning = false,
    fail = false;
  const source = service([], {
    handler: u => {
      const size = Number(u.searchParams.get('tam_pagina')),
        page = Number(u.searchParams.get('pagina'));
      return Response.json({
        items: Array.from({ length: size }, (_, i) => document((page - 1) * size + i + 1)),
        total
      });
    }
  });
  const ui = await interfaceFixture({
    queryHandler: async input => {
      if (fail) return { error: { code: 'PNCP_UNAVAILABLE', message: 'PNCP indisponível.' } };
      const result = await source.service.execute(input);
      if (extraWarning)
        result.warnings.push({
          code: 'MISSING_IDENTITY',
          message: 'Há documentos sem identidade de negócio na página.'
        });
      return result;
    }
  });
  assert.equal(ui.footer(), ui.nodes.get('result-info'));
  assert.equal(ui.nodes.get('result-info').hidden, false);
  const result = await ui.request({ page: 1 });
  assert.equal(result.last_row, 10000);
  assert.equal(result.last_page, 100);
  assert.equal(ui.nodes.get('result-range').textContent, 'Exibindo 1-100 de ');
  assert.equal(ui.nodes.get('result-title').textContent, '4.143.240 editais');
  const warning = ui.nodes.get('window-warning');
  assert.equal(warning.hidden, false);
  assert.equal(
    ui.nodes.get('window-warning-tooltip').textContent,
    'Refine a pesquisa para acessar todos os resultados. A janela acessível é de 10000 documentos.'
  );
  assert.equal(ui.nodes.get('window-warning-tooltip').hidden, true);
  assert.equal(ui.nodes.get('notice').hidden, true);
  extraWarning = true;
  await ui.request({ page: 100 });
  assert.equal(ui.nodes.get('result-range').textContent, 'Exibindo 9.901-10.000 de ');
  assert.equal(ui.nodes.get('notice').hidden, false);
  assert.equal(ui.nodes.get('notice-message').textContent, 'Há documentos sem identidade de negócio na página.');
  fail = true;
  await assert.rejects(ui.request({ page: 1 }), e => e.code === 'PNCP_UNAVAILABLE');
  assert.match(ui.nodes.get('notice-message').textContent, /PNCP indisponível/);
  assert.match(ui.nodes.get('notice-message').textContent, /resultado anterior/);
  assert.equal(ui.nodes.get('notice').className, 'notice error');
  assert.equal(warning.hidden, false);
  fail = false;
  extraWarning = false;
  total = 10000;
  await ui.request({ page: 1 });
  assert.equal(warning.hidden, true);
  assert.equal(ui.nodes.get('notice').hidden, true);
});

test('TABLE-FOOTER-02: intervalo usa os dados da página curta e apresenta zero para consulta vazia', async () => {
  const source = service(Array.from({ length: 164 }, (_, i) => document(i + 1))),
    empty = service([]);
  let noResults = false;
  const ui = await interfaceFixture({
    queryHandler: async input => await (noResults ? empty : source).service.execute(input)
  });
  await ui.request({ page: 1 });
  assert.equal(ui.nodes.get('result-range').textContent, 'Exibindo 1-100 de ');
  await ui.request({ page: 2 });
  assert.equal(ui.nodes.get('result-range').textContent, 'Exibindo 101-164 de ');
  assert.equal(ui.nodes.get('result-title').textContent, '164 editais');
  noResults = true;
  await ui.request({ page: 1 });
  assert.equal(ui.nodes.get('result-range').textContent, 'Exibindo 0-0 de ');
  assert.equal(ui.nodes.get('result-title').textContent, '0 editais');
  assert.equal(ui.nodes.get('window-warning').hidden, true);
});

test('TABLE-FOOTER-03: trocar tipo e navegar no histórico reexibe rodapé, inclusive sem resultados', async () => {
  for (const empty of [false, true]) {
    const source = service([]),
      ui = await interfaceFixture(empty ? { queryHandler: input => source.service.execute(input) } : {});
    for (const [type, total, label] of [
      ['ata', 24, 'atas'],
      ['contrato', 32, 'contratos'],
      ['edital', 64, 'editais']
    ]) {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
      assert.equal(ui.nodes.get('result-title').textContent, `${empty ? 0 : total} ${label}`);
      assert.equal(ui.nodes.get('result-info').hidden, false, `${type}, empty=${empty}`);
      assert.equal(ui.nodes.get('result-range').hidden, false);
      assert.equal(ui.nodes.has('result-meta'), false);
    }
    await ui.browser.back();
    assert.equal(ui.state().document_type, 'contrato');
    assert.equal(ui.nodes.get('result-info').hidden, false);
  }
});

test('TABLE-LOADER-01: consulta, atualização e paginação mostram loader; sucesso, falha e cancelamento o removem', async () => {
  const source = service(Array.from({ length: 164 }, (_, i) => document(i + 1))),
    waiting = [];
  const ui = await interfaceFixture({
    deferTableReady: true,
    queryHandler: (input, { signal }) =>
      new Promise((resolve, reject) => {
        const abort = () => reject(new DOMException('Consulta cancelada.', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
        waiting.push({
          finish: async () => {
            signal.removeEventListener('abort', abort);
            resolve(await source.service.execute(input));
          },
          fail: () => {
            signal.removeEventListener('abort', abort);
            resolve({ error: { code: 'PNCP_UNAVAILABLE', message: 'PNCP indisponível.' } });
          }
        });
      })
  });
  const loader = ui.nodes.get('table-loader'),
    table = ui.nodes.get('results-table'),
    title = ui.nodes.get('table-loader-title');
  const busy = value => {
    assert.equal(loader.hidden, !value);
    assert.equal(table.inert, value);
    assert.equal(table.getAttribute('aria-busy'), String(value));
    assert.equal(ui.nodes.get('search-button').hidden, value);
    assert.equal(ui.nodes.get('cancel-button').hidden, !value);
  };
  busy(false);
  const initial = ui.startTable();
  await settle();
  busy(true);
  assert.equal(title.textContent, 'Carregando editais');
  assert.equal(ui.nodes.get('cancel-button').hidden, false);
  await waiting[0].finish();
  await initial;
  busy(false);
  const refresh = ui.nodes.get('refresh-button').fire('click');
  await settle();
  busy(true);
  assert.equal(title.textContent, 'Atualizando editais');
  await waiting[1].finish();
  await refresh;
  busy(false);
  const second = ui.request({ page: 2 });
  await settle();
  busy(true);
  assert.equal(title.textContent, 'Carregando página 2');
  await waiting[2].finish();
  const result = await second;
  assert.equal(result.data.length, 64);
  busy(false);
  const failure = ui.request({ page: 1 }).catch(error => error);
  await settle();
  busy(true);
  waiting[3].fail();
  assert.equal((await failure).code, 'PNCP_UNAVAILABLE');
  busy(false);
  const cancelled = ui.request({ page: 2 }).catch(error => error);
  await settle();
  busy(true);
  await ui.nodes.get('cancel-button').fire('click');
  assert.equal((await cancelled).name, 'AbortError');
  busy(false);
});

test('TABLE-LOADER-02: resposta antiga não oculta o loader da consulta mais recente', async () => {
  const source = service([document(1)]),
    waiting = [];
  const ui = await interfaceFixture({
    deferTableReady: true,
    queryHandler: input =>
      new Promise(resolve => {
        // Simula uma fonte que entrega a resposta mesmo depois do cancelamento.
        waiting.push(async () => resolve(await source.service.execute(input)));
      })
  });
  const first = ui.request({ page: 1 }).catch(error => error);
  await settle();
  const latest = ui.request({ page: 1 });
  await settle();
  await waiting[0]();
  assert.equal((await first).name, 'AbortError');
  assert.equal(ui.nodes.get('table-loader').hidden, false);
  assert.equal(ui.nodes.get('results-table').inert, true);
  assert.equal(ui.nodes.get('search-button').hidden, true);
  assert.equal(ui.nodes.get('cancel-button').hidden, false);
  await waiting[1]();
  await latest;
  assert.equal(ui.nodes.get('table-loader').hidden, true);
  assert.equal(ui.nodes.get('results-table').inert, false);
  assert.equal(ui.nodes.get('search-button').hidden, false);
  assert.equal(ui.nodes.get('cancel-button').hidden, true);
});

test('FILTERS-UI-01: aplicar texto, período e status envia apenas critérios nativos', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.requests.length, 1);
  ui.nodes.get('search').value = 'Oracle';
  ui.nodes.get('filter-data_publicacao_inicio').value = '2026-09-01';
  await ui.nodes.get('filter-data_publicacao_inicio').fire('input');
  ui.nodes.get('filter-data_publicacao_fim').value = '2026-09-30';
  await ui.nodes.get('filter-data_publicacao_fim').fire('input');
  ui.nodes.get('status').value = 'recebendo_proposta';
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, 2);
  assert.deepEqual(ui.requests[1], {
    api_version: '2.0',
    document_type: 'edital',
    q: 'Oracle',
    status: 'recebendo_proposta',
    pncp_filters: { data_publicacao_inicio: '2026-09-01', data_publicacao_fim: '2026-09-30' },
    order: '-data',
    page: 1,
    size: 100
  });
  assert.equal(ui.nodes.get('filters-button').getAttribute('aria-label'), 'Filtros (3 ativos)');
  assert.equal(ui.itemRequests.length, 0);
});

test('FILTERS-UI-02: cancelar mantém a consulta; limpar remove todos os critérios', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('search').value = 'firewall';
  await ui.nodes.get('search-form').fire('submit');
  const before = ui.state();
  await ui.nodes.get('filters-button').fire('click');
  ui.nodes.get('search').value = 'texto cancelado';
  ui.nodes.get('filter-data_publicacao_inicio').value = '2026-09-20';
  await ui.nodes.get('filter-data_publicacao_inicio').fire('input');
  ui.nodes.get('filters-dialog').close();
  assert.deepEqual(ui.state(), before);
  assert.equal(ui.requests.length, 2);
  await ui.nodes.get('clear-button').fire('click');
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.state().q, '');
  assert.equal(ui.state().status, 'todos');
  assert.deepEqual(ui.state().pncp_filters, {});
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
});

test('FILTERS-UI-03: datas removidas do formulário não permanecem na requisição', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  ui.nodes.get('filter-data_publicacao_inicio').value = '2026-09-01';
  await ui.nodes.get('filter-data_publicacao_inicio').fire('input');
  ui.nodes.get('filter-data_publicacao_inicio').value = '';
  await ui.nodes.get('filter-data_publicacao_inicio').fire('input');
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests[1].pncp_filters, {});
});

test('DETAILS-UI-01: abrir uma linha carrega itens automaticamente e projeta o link /app/editais', async () => {
  const ui = await interfaceFixture(),
    doc = project(document(1, { item_url: '/compras/00000000000000/2026/1' }));
  const columns = ui.tableColumns();
  assert.equal(columns[0].field, 'titulo');
  assert.equal(columns[0].visible, true);
  assert.equal(columns.find(c => c.field === 'municipio_nome').visible, true);
  await ui.openDocument(doc);
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(ui.itemRequests.length, 1);
  assert.deepEqual(ui.itemRequests[0], {
    document: { type: 'edital', cnpj: '00000000000000', ano: '2026', sequencial: '1' },
    page: 1,
    size: 10
  });
  assert(ui.all.some(n => n.className === 'item-card'));
  assert.equal(doc.url_pncp, 'https://pncp.gov.br/app/editais/00000000000000/2026/1');
  assert(!ui.all.some(n => n.textContent === 'Atualizar itens'));
  assert.equal(ui.all.find(n => n.textContent === 'Tentar consultar itens').hidden, true);
});
test('DETAILS-UI-02: ausência de identificação mostra aviso sem tentar consultar itens', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(document(1, { orgao_cnpj: null })));
  assert.equal(ui.itemRequests.length, 0);
  assert(ui.all.some(n => n.className === 'items-status' && /não forneceu CNPJ/.test(n.textContent)));
});
test('DETAILS-UI-03: erro no carregamento automático permite repetir a consulta de itens', async () => {
  const ui = await interfaceFixture({ detailFailures: 1 });
  await ui.openDocument(project(document(1)));
  assert.equal(ui.itemRequests.length, 1);
  const retry = ui.all.find(n => n.textContent === 'Tentar consultar itens');
  assert(retry);
  assert.equal(retry.hidden, false);
  await retry.fire('click');
  assert.equal(ui.itemRequests.length, 2);
  assert(ui.all.some(n => n.className === 'item-card'));
  assert.equal(retry.hidden, true);
});

test('DETAILS-UI-04: mostra 19 itens em páginas de dez e mantém a última sem oferecer uma página vazia', async () => {
  let total = 19;
  const itemPages = [];
  const ui = await interfaceFixture({
    itemFetcher: url => {
      const u = new URL(url);
      if (u.pathname.endsWith('/itens/quantidade')) return Promise.resolve(total);
      if (u.pathname.endsWith('/itens')) {
        const page = Number(u.searchParams.get('pagina')),
          size = Number(u.searchParams.get('tamanhoPagina'));
        itemPages.push(page);
        return Promise.resolve(
          Array.from({ length: total }, (_, i) => ({ numeroItem: i + 1, descricao: `Item ${i + 1}` })).slice(
            (page - 1) * size,
            page * size
          )
        );
      }
      return demoFetch(url);
    }
  });
  await ui.openDocument(project(document(1)));
  const section = ui.nodes.get('details-content').children.find(n => n.className === 'items-section');
  const [toolbar, list, itemStatus, pager] = section.children,
    previous = () => paginationButton(pager, 'prev'),
    next = () => paginationButton(pager, 'next');
  assert.equal(toolbar.children[0].textContent, 'Itens da contratação (19)');
  assert.equal(list.children.length, 10);
  assert.match(itemStatus.textContent, /Itens 1–10 de 19/);
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
  assert.equal(previous().disabled, true);
  assert.equal(next().disabled, false);
  await next().fire('click');
  assert.equal(list.children.length, 9);
  assert.equal(list.children[0].children[0].textContent, 'Item 11');
  assert.match(itemStatus.textContent, /Itens 11–19 de 19/);
  assert.equal(paginationButton(pager, 2).getAttribute('aria-current'), 'page');
  assert.equal(next().disabled, true);
  assert.equal(previous().disabled, false);
  assert.deepEqual(itemPages, [1, 2]);
  assert(!ui.all.some(n => /Fim dos itens confirmado/.test(n.textContent || '')));
  await previous().fire('click');
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
  assert.equal(next().disabled, false);
  await next().fire('click');
  await previous().fire('click');
  total = 1;
  await next().fire('click');
  assert.equal(toolbar.children[0].textContent, 'Itens da contratação (1)');
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
  assert.equal(list.children.length, 1);
  assert.equal(pager.hidden, true);
  assert.match(itemStatus.textContent, /Itens 1–1 de 1/);
  assert.equal(next().disabled, true);
});

test('DETAILS-UI-05: contratação sem itens mostra total zero e oculta a paginação', async () => {
  const ui = await interfaceFixture({
    itemFetcher: url => (new URL(url).pathname.endsWith('/itens/quantidade') ? Promise.resolve(0) : demoFetch(url))
  });
  await ui.openDocument(project(document(1)));
  const section = ui.nodes.get('details-content').children.find(n => n.className === 'items-section'),
    [toolbar, list, itemStatus, pager] = section.children;
  assert.equal(toolbar.children[0].textContent, 'Itens da contratação (0)');
  assert.match(itemStatus.textContent, /0 itens/);
  assert.equal(list.children[0].textContent, 'Esta contratação não possui itens.');
  assert.equal(pager.hidden, true);
});

test('DETAIL-PAGES-01: itens permitem saltar páginas e alcançar os limites mantendo até cinco números', async () => {
  const requests = [],
    ui = await interfaceFixture({
      itemFetcher: url => {
        const u = new URL(url);
        if (u.pathname.endsWith('/itens/quantidade')) return Promise.resolve(95);
        if (u.pathname.endsWith('/itens')) {
          const page = Number(u.searchParams.get('pagina')),
            size = Number(u.searchParams.get('tamanhoPagina'));
          requests.push(page);
          return Promise.resolve(
            Array.from({ length: Math.min(size, 95 - (page - 1) * size) }, (_, i) => ({
              numeroItem: (page - 1) * size + i + 1,
              descricao: 'Item de teste'
            }))
          );
        }
        return demoFetch(url);
      }
    });
  await ui.openDocument(project(document(1)));
  const section = ui.nodes.get('detail-panel-itens'),
    pager = section.children[3],
    pages = () => pager.children[2].children.map(button => button.dataset.page);
  assert.deepEqual(pages(), ['1', '2', '3', '4', '5']);
  await paginationButton(pager, 5).fire('click');
  assert.deepEqual(pages(), ['3', '4', '5', '6', '7']);
  assert.match(section.children[2].textContent, /Itens 41–50 de 95/);
  await paginationButton(pager, 'last').fire('click');
  assert.deepEqual(pages(), ['6', '7', '8', '9', '10']);
  assert.equal(section.children[1].children.length, 5);
  assert.equal(paginationButton(pager, 'last').disabled, true);
  await paginationButton(pager, 'prev').fire('click');
  assert.equal(paginationButton(pager, 9).getAttribute('aria-current'), 'page');
  await paginationButton(pager, 'first').fire('click');
  assert.equal(paginationButton(pager, 'prev').disabled, true);
  assert.deepEqual(requests, [1, 5, 10, 9, 1]);
});

test('DETAIL-PAGES-02: troca de página dos itens mostra spinner e volta ao início da lista', async () => {
  let release, startPage;
  const started = new Promise(resolve => {
    startPage = resolve;
  });
  const ui = await interfaceFixture({
    itemFetcher: url => {
      const u = new URL(url);
      if (u.pathname.endsWith('/itens/quantidade')) return Promise.resolve(95);
      if (u.pathname.endsWith('/itens')) {
        const page = Number(u.searchParams.get('pagina')),
          size = Number(u.searchParams.get('tamanhoPagina'));
        if (page === 2)
          return new Promise(resolve => {
            release = () =>
              resolve(
                Response.json(
                  Array.from({ length: 10 }, (_, i) => ({ numeroItem: size + i + 1, descricao: 'Item controlado' }))
                )
              );
            startPage();
          });
        return Promise.resolve(
          Response.json(Array.from({ length: size }, (_, i) => ({ numeroItem: i + 1, descricao: 'Item de teste' })))
        );
      }
      return demoFetch(url);
    }
  });
  await ui.openDocument(project(document(1)));
  const section = ui.nodes.get('detail-panel-itens'),
    list = section.children[1],
    status = section.children[2],
    pager = section.children[3],
    scrolls = [];
  list.scrollIntoView = options => scrolls.push(options);
  assert.equal(scrolls.length, 0);
  assert.equal(status.dataset.loading, 'false');
  const pending = paginationButton(pager, 2).fire('click');
  await started;
  assert.equal(pager.getAttribute('aria-busy'), 'true');
  assert.equal(status.dataset.loading, 'true');
  assert.equal(status.textContent, 'Consultando itens no PNCP…');
  release();
  await pending;
  assert.equal(pager.getAttribute('aria-busy'), 'false');
  assert.equal(status.dataset.loading, 'false');
  assert.match(status.textContent, /Itens 11–20 de 95/);
  assert.equal(scrolls.length, 1);
  assert.deepEqual(scrolls[0], { block: 'start' });
});

test('DETAIL-PAGES-03: falha preserva o resultado consultável e o botão repete a página solicitada', async () => {
  let failPage = true;
  const ui = await interfaceFixture({
    resultFailures: 1,
    itemHandler: ({ page, size }) => {
      if (page === 2 && failPage) throw new Error('Falha temporária dos itens.');
      return {
        data: [{ numeroItem: page === 1 ? 1 : 11, temResultado: page === 1 }],
        page,
        size,
        total_items: 11,
        total_pages: 2,
        has_more: page === 1
      };
    }
  });
  await ui.openDocument(project(document(1)));
  await ui.nodes.get('detail-tab-itens').fire('click');
  const [toolbar, list, status, pager] = ui.nodes.get('detail-panel-itens').children,
    retryPage = toolbar.children[1],
    card = list.children[0],
    result = card.children.find(node => node.className === 'item-results'),
    retryResult = result.children[2];
  assert(await until(() => !retryResult.hidden));
  await paginationButton(pager, 'next').fire('click');
  assert.equal(retryPage.hidden, false);
  assert.equal(status.textContent, 'Falha temporária dos itens.');
  assert.equal(list.children[0], card);
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');

  await retryResult.fire('click');
  assert.deepEqual(
    ui.resultRequests.map(request => request.item),
    [1, 1]
  );
  assert(result.children.some(node => node.className === 'item-results-list'));
  assert.equal(result.getAttribute('aria-busy'), 'false');

  failPage = false;
  await retryPage.fire('click');
  assert.deepEqual(
    ui.itemRequests.map(request => request.page),
    [1, 2, 2]
  );
  assert.equal(paginationButton(pager, 2).getAttribute('aria-current'), 'page');
  assert.equal(list.children[0].children[0].textContent, 'Item 11');
  assert.equal(retryPage.hidden, true);
});

test('DETAIL-PAGES-04: trocar os cartões ou fechar o painel cancela os resultados em andamento', async t => {
  let failPage = true;
  const requests = [],
    ui = await interfaceFixture({
      itemHandler: ({ document, page, size }, { signal }, core) => {
        if (page === 2 && failPage) throw new Error('Falha temporária dos itens.');
        return core.details(document, page, size, signal);
      },
      itemFetcher: (url, { signal }) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname.endsWith('/itens/quantidade')) return 11;
        if (pathname.endsWith('/itens')) {
          const first = searchParams.get('pagina') === '1';
          return Array.from({ length: first ? 10 : 1 }, (_, i) => ({
            numeroItem: first ? i + 1 : 11,
            temResultado: i === 0
          }));
        }
        if (pathname.endsWith('/resultados')) {
          requests.push(signal);
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          );
        }
        return demoFetch(url);
      }
    });
  const dialog = ui.nodes.get('details-dialog');
  t.after(() => {
    if (dialog.open) dialog.close();
  });
  await ui.openDocument(project(document(1)));
  await ui.nodes.get('detail-tab-itens').fire('click');
  const pager = ui.nodes.get('detail-panel-itens').children[3];
  assert(await until(() => requests.length === 1));
  assert.equal(requests[0].aborted, false);
  await paginationButton(pager, 'next').fire('click');
  assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
  assert.equal(requests[0].aborted, false);
  failPage = false;
  await paginationButton(pager, 'next').fire('click');
  assert.equal(paginationButton(pager, 2).getAttribute('aria-current'), 'page');
  assert.equal(requests[0].aborted, true);
  assert(await until(() => requests.length === 2));
  assert.equal(requests[1].aborted, false);
  dialog.close();
  assert.equal(requests[1].aborted, true);
});

test('DETAILS-UI-06: quantidade e valores do PNCP preservam precisão, zero e ausência de informação', async () => {
  const ui = await interfaceFixture({
    itemFetcher: url => {
      const path = new URL(url).pathname;
      if (path.endsWith('/itens/quantidade')) return Promise.resolve(4);
      if (path.endsWith('/itens'))
        return Promise.resolve(
          new Response(
            `[
      {"numeroItem":1,"quantidade":1234.56789,"valorUnitarioEstimado":9007199254740993.12345,"valorTotal":111222333444555666.98765},
      {"numeroItem":2,"quantidade":0,"valorUnitarioEstimado":0,"valorTotal":0},
      {"numeroItem":3,"quantidade":null,"valorTotal":null},
      {"numeroItem":4,"quantidade":30.0000,"valorUnitarioEstimado":3296.01,"valorTotal":98880.3,"unidadeMedida":"HORA "}
    ]`,
            { headers: { 'Content-Type': 'application/json' } }
          )
        );
      return demoFetch(url);
    }
  });
  await ui.openDocument(project(document(1)));
  const values = ui.all.filter(n => n.className === 'item-values');
  assert.equal(values.length, 4);
  assert.deepEqual(
    values[0].children.map(n => n.children[0].textContent),
    ['Quantidade', 'Valor unitário estimado', 'Valor total estimado']
  );
  assert.deepEqual(
    values.map(n => n.children.map(field => field.children[1].textContent)),
    [
      ['1.234,56789', 'R$ 9.007.199.254.740.993,12345', 'R$ 111.222.333.444.555.666,98765'],
      ['0', 'R$ 0,00', 'R$ 0,00'],
      ['—', '—', '—'],
      ['30 HORA', 'R$ 3.296,01', 'R$ 98.880,30']
    ]
  );
});

test('FILTERS-UI-04: mostra todos os filtros compatíveis, agrupados, sem seletor nem botão de adicionar', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const groups = ui.nodes.get('filter-groups').children;
  assert.deepEqual(
    groups.map(group => group.open),
    [true, false, false, false, false]
  );
  assert.deepEqual(
    groups.map(g => g.children[0].textContent),
    ['Principais', 'Contratação', 'Item', 'Resultado do item', 'Fornecedor']
  );
  assert.deepEqual(
    groups[0].children.at(-1).children.map(f => f.id.slice('filter-field-'.length)),
    [
      'data_publicacao_inicio',
      'data_publicacao_fim',
      'data_inicio_vigencia_inicio',
      'data_inicio_vigencia_fim',
      'ufs',
      'municipios',
      'orgaos',
      'modalidades',
      'situacoes',
      'valor_total_estimado_min',
      'valor_total_estimado_max',
      'fornecedores'
    ]
  );
  const caps = schema(config()).capabilities.filter(
    c => !c.reserved && c.state === 'enabled' && c.documents.includes('edital')
  );
  assert.deepEqual(
    ui.fieldNames(),
    groups.flatMap(g => g.children.at(-1).children.map(f => f.id.slice('filter-field-'.length)))
  );
  assert.deepEqual([...ui.fieldNames()].sort(), caps.map(c => c.name).sort());
  assert.equal(ui.fieldNames().length, 72);
  assert.equal(ui.field('tipos_contrato'), undefined);
  assert.equal(ui.nodes.has('add-native'), false);
  assert.equal(ui.nodes.has('native-field'), false);
  for (const cap of caps) {
    const input = ui.field(cap.name);
    assert.equal(input.disabled || false, false);
    assert.equal(input.value, '');
    if (cap.cardinality === 'multiple') assert.equal(input.tagName, 'input');
  }
  assert.deepEqual(ui.draft().pncp_filters, {});
});

test('FILTERS-UI-23: período de propostas em editais e vigência em contratos usam rótulos próprios', async () => {
  const ui = await interfaceFixture();
  const statusTexts = () => ui.nodes.get('status').children.map(option => option.textContent);
  await ui.nodes.get('filters-button').fire('click');
  const labelOf = name => ui.nodes.get(`filter-field-${name}`).children[0].children[0].textContent;
  assert.equal(labelOf('data_inicio_vigencia_inicio'), 'Início do recebimento de propostas a partir de');
  assert.equal(labelOf('data_inicio_vigencia_fim'), 'Início do recebimento de propostas até');
  assert.deepEqual(statusTexts(), [
    'Todos',
    'Recebendo propostas',
    'Em julgamento (propostas encerradas)',
    'Encerradas'
  ]);
  ui.nodes.get('filters-dialog').close();
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(labelOf('data_inicio_vigencia_inicio'), 'Início da vigência a partir de');
  assert.deepEqual(statusTexts(), ['Todos', 'Vigentes', 'Não vigentes']);
});

test('FILTERS-UI-24: busca pelo nome do filtro oculta campos e grupos sem correspondência', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const search = ui.nodes.get('filter-search'),
    groups = ui.nodes.get('filter-groups').children;
  search.value = 'publicacao';
  await search.fire('input');
  const visible = ui.fieldNames().filter(name => !ui.nodes.get(`filter-field-${name}`).hidden);
  assert.deepEqual(visible, ['data_publicacao_inicio', 'data_publicacao_fim']);
  assert.deepEqual(
    groups.filter(group => !group.hidden).map(group => group.children[0].textContent),
    ['Principais']
  );
  search.value = 'nada corresponde';
  await search.fire('input');
  assert.equal(ui.nodes.get('filter-search-empty').hidden, false);
  search.value = '';
  await search.fire('input');
  assert.equal(
    ui.fieldNames().every(name => !ui.nodes.get(`filter-field-${name}`).hidden),
    true
  );
  assert.equal(ui.nodes.get('filter-search-empty').hidden, true);
});

test('FILTER-OPTIONS-UI-01: inicializa todas as listas e reabrir filtros dos três tipos não faz consultas', async () => {
  const storage = memoryStorage(),
    ui = await interfaceFixture({ storage });
  assert.equal(ui.domainRequests.length, 8);
  assert.equal(storage.data.size, 8);
  assert.deepEqual(
    ui.domainRequests.filter(request => request.field === null).map(request => request.type),
    ['edital', 'ata', 'contrato']
  );
  for (const type of ['edital', 'ata', 'contrato']) {
    if (type !== 'edital') {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
    }
    for (let i = 0; i < 2; i++) {
      await ui.nodes.get('filters-button').fire('click');
      assert.equal(ui.field('ufs').disabled, false);
      assert((await ui.options('ufs')).length > 0);
      ui.nodes.get('filters-dialog').close();
    }
  }
  assert.equal(ui.domainRequests.length, 8);
});

test('FILTER-OPTIONS-UI-01B: chips usam o nome da opção assim que o cache de domínios é hidratado', async () => {
  const ui = await interfaceFixture({ href: 'https://example.test/contratos-web/?orgaos=1' });
  const chip = () => ui.nodes.get('native-chips').children[0]?.textContent || '';
  await until(() => chip().includes('Ministério'));
  assert.match(chip(), /^Órgão: Ministério da Gestão e da Inovação$/);
});

test('FILTER-OPTIONS-UI-01C: chips de filtros com uma única opção mostram o nome, não o código', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/contratos-web/?tipos_item=S&tipos_margens_preferencia=1'
  });
  const chips = () =>
    ui.nodes
      .get('native-chips')
      .children.map(node => node.textContent)
      .sort();
  await until(() => chips().some(text => text.includes('Serviço')));
  assert.deepEqual(chips(), ['Tipo de item: Serviço', 'Tipo de margem de preferência: Resolução CIIA-PAC']);
});

test('FILTER-OPTIONS-UI-02: nova inicialização reusa o armazenamento até quatro horas e atualiza depois', async () => {
  const storage = memoryStorage();
  let time = 1000;
  const options = { storage, cacheSettings: { now: () => time } };
  const first = await interfaceFixture(options);
  assert.equal(first.domainRequests.length, 8);
  time += FILTER_OPTIONS_TTL - 1;
  const cached = await interfaceFixture(options);
  assert.equal(cached.domainRequests.length, 0);
  await cached.nodes.get('filters-button').fire('click');
  assert.equal(cached.domainRequests.length, 0);
  time++;
  const refreshed = await interfaceFixture(options);
  assert.equal(refreshed.domainRequests.length, 8);
  await refreshed.nodes.get('filters-button').fire('click');
  assert.equal(refreshed.domainRequests.length, 8);
});

test('FILTER-OPTIONS-UI-03: aba aberta invalida memória após quatro horas e recupera falha de pré-carga', async () => {
  let time = 1000,
    failed = true;
  const ui = await interfaceFixture({
    cacheSettings: { now: () => time },
    domainHandler: (payload, options, core) => {
      if (payload.type === 'edital' && payload.field === null && failed) {
        failed = false;
        throw new Error('Indisponível');
      }
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.nodes.get('startup-error').hidden, true);
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.field('ufs').disabled, false);
  assert.equal(ui.domainRequests.length, 9);
  ui.nodes.get('filters-dialog').close();
  time += FILTER_OPTIONS_TTL;
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.domainRequests.length, 15);
  assert.equal(ui.field('ufs').disabled, false);
});

test('FILTER-OPTIONS-UI-04: pré-carga lenta não bloqueia a tabela e abrir filtros compartilha a chamada pendente', async () => {
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    waitOptions: false,
    domainHandler: async (payload, options, core) => {
      await gate;
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  assert.equal(ui.domainRequests.length, 1);
  const opening = ui.nodes.get('filters-button').fire('click');
  await settle();
  assert.equal(ui.field('ufs').disabled, true);
  // A chamada geral pendente é compartilhada; o domínio próprio do campo não espera a pré-carga.
  assert.deepEqual(
    ui.domainRequests.map(request => request.field),
    [null, 'situacoes_resultado']
  );
  release();
  await opening;
  await ui.optionsReady;
  assert.equal(ui.field('ufs').disabled, false);
  assert.equal(ui.domainRequests.length, 8);
});

test('Filtro de coluna recupera o domínio fechado ausente na pré-carga compartilhada', async () => {
  const gate = Promise.withResolvers();
  let attempts = 0;
  const ui = await interfaceFixture({
    waitOptions: false,
    itemFetcher: async (url, init) => {
      const response = await demoFetch(url, init);
      const parsed = new URL(url);
      if (
        parsed.pathname.endsWith('/filters') &&
        parsed.searchParams.get('tipos_documento') === 'edital' &&
        attempts++ === 0
      ) {
        await gate.promise;
        const domains = await response.json();
        delete domains.filters.modalidades;
        return Response.json(domains);
      }
      return response;
    }
  });
  const opening = ui.columnAction('modalidade_nome', 'filter');
  await settle();
  assert.equal(attempts, 1);
  gate.resolve();
  await opening;
  await ui.optionsReady;
  assert.equal(ui.field('modalidades').disabled, false);
  assert.equal(ui.focusedField(), 'filter-modalidades');
  assert.equal(attempts, 2);
});

test('Retry no painel recupera um domínio fechado ausente dos caches do navegador e do Worker', async () => {
  let attempts = 0;
  const ui = await interfaceFixture({
    itemFetcher: async (url, init) => {
      const response = await demoFetch(url, init);
      const parsed = new URL(url);
      if (
        !parsed.pathname.endsWith('/filters') ||
        parsed.searchParams.get('tipos_documento') !== 'edital' ||
        attempts++ > 0
      )
        return response;
      const data = await response.json();
      data.filters.modalidades = false;
      return Response.json(data);
    }
  });
  const button = ui.nodes.get('filters-button');
  await button.fire('click');
  assert.equal(ui.field('modalidades').disabled, true);
  assert.equal(attempts, 1);
  await ui.nodes.get('filter-error-modalidades').children.at(-1).fire('click');
  assert.equal(ui.field('modalidades').disabled, false);
  assert.equal(attempts, 2);
  ui.nodes.get('filters-dialog').close();
  await button.fire('click');
  assert.equal(ui.field('modalidades').disabled, false);
  assert.equal(attempts, 2);
});

test('FILTERS-UI-05: edição envia Não, ignora campos intocados e só pesquisa ao aplicar', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('srp', false);
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(ui.state().pncp_filters, {});
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, { srp: false });
  assert.equal(ui.nodes.get('result-title').textContent, '32 editais');
});

test('FILTERS-UI-06: enum tem opção neutra e catálogo inativo usa seleção múltipla', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.field('tipos_margens_preferencia').tagName, 'select');
  assert.equal(ui.field('tipos_margens_preferencia').children[0].value, '');
  await ui.editFilter('tipos_margens_preferencia', '2');
  assert.equal(ui.draft().pncp_filters.tipos_margens_preferencia, '2');
  assert.equal(ui.field('naturezas_juridicas').getAttribute('role'), 'combobox');
  const choices = await ui.options('naturezas_juridicas');
  assert.equal(choices[0].dataset.value, '0000');
  assert.match(choices[0].getAttribute('aria-label'), /inativa/);
  assert(ui.domainRequests.some(request => request.field === 'naturezas_juridicas'));
  await ui.editFilter('tipos_margens_preferencia', undefined);
  assert.equal(ui.draft().pncp_filters.tipos_margens_preferencia, undefined);
});

test('FILTERS-UI-07: mudar normativo atualiza opções e remove amparos incompatíveis sem afetar outros domínios', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('amparos_legais', ['1', '19', '98']);
  await ui.editFilter('normativos_base', ['1']);
  assert.deepEqual(ui.draft().pncp_filters, { amparos_legais: ['1', '19'], normativos_base: ['1'] });
  assert.equal(ui.nodes.get('apply-filters').disabled, false);
  assert.equal(ui.nodes.get('legal-error').hidden, false);
  const request = ui.domainRequests.at(-1);
  assert.equal(request.field, 'amparos_legais');
  assert.deepEqual(request.normatives, ['1']);
  assert(!(await ui.options('amparos_legais')).some(o => o.dataset.value === '98'));
  assert((await ui.options('ufs')).some(o => o.dataset.value === 'DF'));
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, { amparos_legais: ['1', '19'], normativos_base: ['1'] });
  assert.equal(ui.nodes.get('result-title').textContent, '32 editais');
});

test('FILTER-LABEL-FRESHNESS: cancelar o modal preserva o nome do amparo aplicado', async () => {
  const ui = await interfaceFixture({ href: 'https://example.test/?amparos_legais=98&normativos_base=5' });
  const chip = () => ui.nodes.get('native-chips').children.find(node => node.textContent.startsWith('Amparo legal:'));
  assert(await until(() => chip() && chip().textContent !== 'Amparo legal: 98'));
  const appliedLabel = chip().textContent;
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('normativos_base', ['1']);
  assert.equal(ui.draft().pncp_filters.amparos_legais, undefined);
  ui.nodes.get('filters-dialog').close();
  assert.equal(chip().textContent, appliedLabel);
  assert.deepEqual(ui.state().pncp_filters.normativos_base, ['5']);
  assert.equal(ui.requests.length, 1);
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('normativos_base', ['1']);
  await ui.editFilter('amparos_legais', ['1']);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(chip().textContent, 'Amparo legal: Amparo sintético 1');
});

test('FILTERS-UI-08: falha de reconciliação bloqueia aplicar e permite tentar novamente', async () => {
  let attempts = 0;
  const ui = await interfaceFixture({
    domainHandler: async (payload, options, core) => {
      if (payload.field === 'amparos_legais' && attempts++ === 0) throw new Error('Indisponível');
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('amparos_legais', ['19', '98']);
  await ui.editFilter('normativos_base', ['1']);
  assert.equal(ui.nodes.get('apply-filters').disabled, true);
  const before = ui.requests.length;
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, before);
  await ui.nodes.get('filter-error-amparos_legais').children.at(-1).fire('click');
  assert.equal(ui.nodes.get('apply-filters').disabled, false);
  assert.deepEqual(ui.draft().pncp_filters.amparos_legais, ['19']);
});

for (const action of ['recuperar as opções', 'remover o filtro']) {
  test(`FILTERS-UI-08B: lista vazia preserva amparos e bloqueia aplicar até ${action}`, async () => {
    let empty = true;
    const ui = await interfaceFixture({
      domainHandler: (payload, options, core) =>
        empty && payload.field === 'amparos_legais' && payload.normatives?.includes('1')
          ? { filters: { amparos_legais: [] } }
          : core.domains(payload.type, payload.normatives, options.signal, null, payload.field)
    });
    await ui.nodes.get('filters-button').fire('click');
    await ui.editFilter('amparos_legais', ['19', '98']);
    await ui.editFilter('normativos_base', ['1']);
    const apply = ui.nodes.get('apply-filters'),
      chips = ui.nodes.get('filter-selected-amparos_legais'),
      before = ui.requests.length;
    assert.deepEqual(ui.draft().pncp_filters.amparos_legais, ['19', '98']);
    assert.equal(chips.children.length, 2);
    assert.equal(apply.disabled, true);
    await apply.fire('click');
    assert.equal(ui.requests.length, before);
    if (action === 'recuperar as opções') {
      empty = false;
      await ui.nodes.get('filter-error-amparos_legais').children.at(-1).fire('click');
      assert.equal(ui.field('amparos_legais').disabled, false);
      assert.deepEqual(ui.draft().pncp_filters.amparos_legais, ['19']);
    } else {
      await chips.children[0].fire('click');
      assert.equal(apply.disabled, true);
      await chips.children[0].fire('click');
      assert.equal(ui.draft().pncp_filters.amparos_legais, undefined);
    }
    assert.equal(apply.disabled, false);
    await apply.fire('click');
    assert.equal(ui.requests.length, before + 1);
    assert.deepEqual(ui.requests.at(-1).pncp_filters, {
      normativos_base: ['1'],
      ...(action === 'recuperar as opções' ? { amparos_legais: ['19'] } : {})
    });
  });
}

test('FILTERS-UI-09: resposta tardia de amparos não altera um novo rascunho', async () => {
  let resolve;
  const ui = await interfaceFixture({
    domainHandler: async (payload, options, core) => {
      if (payload.field === 'amparos_legais' && payload.normatives?.[0] === '1')
        return new Promise(done => {
          resolve = done;
        });
      return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('amparos_legais', ['19', '98']);
  const normative = (await ui.options('normativos_base')).find(button => button.dataset.value === '1');
  const pending = normative.fire('click');
  await settle();
  assert.equal(ui.nodes.get('apply-filters').disabled, true);
  assert.equal(ui.field('amparos_legais').disabled, true);
  await ui.editFilter('amparos_legais', ['19']);
  assert.equal(ui.nodes.get('apply-filters').disabled, true);
  ui.nodes.get('filters-dialog').close();
  await ui.nodes.get('filters-button').fire('click');
  resolve({ filters: { amparos_legais: [{ id: '19', label: 'Amparo' }] } });
  await pending;
  assert.deepEqual(ui.draft().pncp_filters, {});
  assert.equal(ui.nodes.get('apply-filters').disabled, false);
});

test('FILTERS-UI-10: sistemas de origem e modos de disputa usam múltiplos IDs por padrão', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  for (const [name, values] of [
    ['fontes', ['3', '5']],
    ['modos_disputa', ['1', '2']]
  ]) {
    assert.equal(ui.field(name).getAttribute('role'), 'combobox');
    await ui.editFilter(name, values);
  }
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, { fontes: ['3', '5'], modos_disputa: ['1', '2'] });
  assert.equal(ui.nodes.get('result-title').textContent, '43 editais');
});

test('FILTERS-UI-11: condições documentais preservam Não ao reabrir e permitem voltar à opção neutra', async () => {
  const ui = await interfaceFixture(),
    names = [
      'indicador_orcamento_sigiloso',
      'tem_ata_registro_preco',
      'tem_contrato_empenho',
      'tem_nfe_contrato',
      'exigencia_conteudo_nacional'
    ];
  await ui.nodes.get('filters-button').fire('click');
  for (const name of names) {
    assert.equal(ui.nodes.get(`filter-help-${name}`).hidden, true);
    assert.equal(ui.field(name).getAttribute('aria-describedby'), null);
    await ui.editFilter(name, false);
  }
  await ui.nodes.get('apply-filters').fire('click');
  assert(names.every(name => ui.requests.at(-1).pncp_filters[name] === false));
  assert.equal(ui.nodes.get('result-title').textContent, '16 editais');
  assert(ui.nodes.get('native-chips').children.every(n => n.textContent.endsWith(': Não')));
  await ui.nodes.get('filters-button').fire('click');
  for (const name of names) {
    assert.equal(ui.field(name).value, 'false');
    await ui.editFilter(name, undefined);
  }
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, {});
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
});

test('FILTERS-UI-12: falha em /filters preserva /suggest e permite recarregar domínio fechado', async () => {
  let failed = true;
  const ui = await interfaceFixture({
    itemFetcher: url =>
      failed && new URL(url).pathname.endsWith('/filters')
        ? Response.json({ message: 'Origem indisponível' }, { status: 400 })
        : demoFetch(url)
  });
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.field('modalidades').disabled, true);
  assert.equal(ui.nodes.get('filter-error-modalidades').hidden, false);
  const input = ui.field('fontes');
  assert.equal(input.disabled, false);
  input.value = 'Compras.gov';
  await input.fire('input');
  const list = ui.nodes.get('filter-suggestions-fontes');
  assert(await until(() => list.children[0]?.dataset.value === '3'));
  assert.deepEqual(ui.suggestRequests, [{ type: 'edital', field: 'fontes', q: 'Compras.gov', size: 20 }]);
  await list.children[0].fire('click');
  await ui.editFilter('srp', false);
  assert.deepEqual(ui.draft().pncp_filters, { srp: false, fontes: ['3'] });
  failed = false;
  await ui.nodes.get('filter-error-modalidades').children.at(-1).fire('click');
  assert.equal(ui.field('modalidades').disabled, false);
});

test('FILTERS-UI-13: filtros de itens usam domínios', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  for (const [name, ids] of [
    ['criterios_julgamento', ['7']],
    ['categorias_leilao', ['1']],
    ['beneficios', ['1']]
  ]) {
    assert.equal(ui.field(name).getAttribute('role'), 'combobox');
    await ui.editFilter(name, ids);
  }
  for (const name of [
    'possui_emenda_parlamentar',
    'incentivo_produtivo_basico',
    'aplicabilidade_margem_preferencia_normal',
    'aplicabilidade_margem_preferencia_adicional'
  ])
    await ui.editFilter(name, true);
  await ui.nodes.get('apply-filters').fire('click');
  const filters = ui.requests.at(-1).pncp_filters;
  assert.deepEqual(filters.criterios_julgamento, ['7']);
  assert.deepEqual(filters.categorias_leilao, ['1']);
  assert.deepEqual(filters.beneficios, ['1']);
  assert.equal(filters.possui_emenda_parlamentar, true);
  assert.equal(ui.nodes.get('result-title').textContent, '6 editais');
});

test('FILTERS-UI-14: Não é preservado ao editar condições de itens e emenda', async () => {
  const ui = await interfaceFixture(),
    names = [
      'possui_emenda_parlamentar',
      'incentivo_produtivo_basico',
      'aplicabilidade_margem_preferencia_normal',
      'aplicabilidade_margem_preferencia_adicional'
    ];
  await ui.nodes.get('filters-button').fire('click');
  for (const name of names) await ui.editFilter(name, false);
  await ui.nodes.get('apply-filters').fire('click');
  assert(names.every(name => ui.requests.at(-1).pncp_filters[name] === false));
  assert.equal(ui.nodes.get('result-title').textContent, '16 editais');
  await ui.nodes.get('filters-button').fire('click');
  for (const name of names) assert.equal(ui.field(name).value, 'false');
});

test('FILTERS-UI-15: Não é preservado nos booleanos de resultado e em permite_adesao nas atas', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const names = [
    'indicador_subcontratacao',
    'indicador_aplicacao_margem_preferencia',
    'indicador_aplicacao_beneficio_me_epp',
    'indicador_aplicacao_criterio_desempate'
  ];
  for (const name of names) await ui.editFilter(name, false);
  await ui.nodes.get('apply-filters').fire('click');
  assert(names.every(name => ui.requests.at(-1).pncp_filters[name] === false));
  assert.equal(ui.nodes.get('result-title').textContent, '16 editais');
  await ui.nodes.get('filters-button').fire('click');
  for (const name of names) assert.equal(ui.field(name).value, 'false');
  ui.nodes.get('filters-dialog').close();
  ui.nodes.get('document-type').value = 'ata';
  await ui.nodes.get('document-type').fire('change');
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('permite_adesao', false);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.at(-1).pncp_filters.permite_adesao, false);
  assert.equal(ui.nodes.get('result-title').textContent, '6 atas');
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.field('permite_adesao').value, 'false');
});

test('FILTERS-UI-25: valores, percentuais e quantidades usam vírgula decimal e enviam o decimal com ponto à API', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?tipos_documento=edital&valor_total_estimado_max=250000.5&item_quantidade_min=1500.25'
  });
  await ui.nodes.get('filters-button').fire('click');
  // Valores vindos da URL (formato da API) aparecem no padrão brasileiro.
  assert.equal(ui.field('valor_total_estimado_max').value, 'R$ 250.000,50');
  assert.equal(ui.field('item_quantidade_min').value, '1.500,25');
  assert.equal(ui.field('valor_total_estimado_min').placeholder, 'Ex.: R$ 1.000,50');
  assert.equal(ui.field('resultado_percentual_desconto_min').placeholder, 'Ex.: 5,25%');
  const type = async (name, text) => {
    ui.field(name).value = text;
    await ui.field(name).fire('input');
  };
  await type('valor_total_estimado_min', 'R$ 1.234,56');
  await type('valor_total_homologado_min', '1000');
  await type('resultado_percentual_desconto_min', '12,5%');
  await type('item_quantidade_max', '2.000,5');
  await ui.nodes.get('apply-filters').fire('click');
  const filters = ui.requests.at(-1).pncp_filters;
  assert.equal(filters.valor_total_estimado_min, '1234.56');
  assert.equal(filters.valor_total_estimado_max, '250000.5');
  assert.equal(filters.valor_total_homologado_min, '1000');
  assert.equal(filters.resultado_percentual_desconto_min, '12.5');
  assert.equal(filters.item_quantidade_min, '1500.25');
  assert.equal(filters.item_quantidade_max, '2000.5');
});

test('FILTERS-UI-26: decimal com ponto no lugar da vírgula é recusado e bloqueia a aplicação', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const requests = ui.requests.length;
  ui.field('valor_total_estimado_min').value = '1000.50';
  await ui.field('valor_total_estimado_min').fire('input');
  assert.equal(ui.nodes.get('filter-error-valor_total_estimado_min').hidden, false);
  assert.match(ui.nodes.get('filter-error-valor_total_estimado_min').textContent, /R\$ 1\.000,50/);
  assert.equal(ui.field('valor_total_estimado_min').getAttribute('aria-invalid'), 'true');
  assert.equal(ui.draft().pncp_filters.valor_total_estimado_min, undefined);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, requests, 'Nenhuma pesquisa com valor inválido');
  assert.equal(ui.nodes.get('filters-dialog').open, true);
  ui.field('valor_total_estimado_min').value = '1.000,50';
  await ui.field('valor_total_estimado_min').fire('input');
  assert.equal(ui.nodes.get('filter-error-valor_total_estimado_min').hidden, true);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.at(-1).pncp_filters.valor_total_estimado_min, '1000.50');
});

test('FILTERS-UI: sinal negativo oculto impede pesquisar e volta a ficar visível', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const field = ui.field('valor_total_estimado_min');
  field.value = '-1.000,50';
  await field.fire('input');
  const finder = ui.nodes.get('filter-search');
  finder.value = 'modalidade';
  await finder.fire('input');
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.nodes.get('filters-dialog').open, true);
  assert.equal(finder.value, '');
  assert.equal(ui.focusedField(), field.id);
  assert.equal(field.value, '-1.000,50');
  assert.match(ui.nodes.get('filter-error-valor_total_estimado_min').textContent, /sinal negativo/);
  await ui.nodes.get('clear-draft-filters').fire('click');
  assert.equal(field.value, '');
  assert.equal(ui.nodes.get('filter-error-valor_total_estimado_min').hidden, true);
});

test('FILTERS-UI: intervalo invertido mantém o modal e a consulta anterior', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('data_publicacao_inicio', '2026-12-01');
  await ui.editFilter('data_publicacao_fim', '2026-01-01');
  const url = ui.browser.href();
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.browser.href(), url);
  assert.equal(ui.nodes.get('filters-dialog').open, true);
  assert.match(ui.nodes.get('filter-validation-error').textContent, /Publicação.*menor ou igual.*Publicação/i);
  assert.equal(ui.focusedField(), 'filter-data_publicacao_inicio');
});

test('FILTERS-UI-27: campos de data vazios indicam o formato dd/mm/aaaa para navegadores móveis', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?tipos_documento=edital&data_publicacao_fim=2026-10-05'
  });
  await ui.nodes.get('filters-button').fire('click');
  const start = ui.field('data_publicacao_inicio'),
    end = ui.field('data_publicacao_fim');
  assert.equal(start.dataset.placeholder, 'dd/mm/aaaa');
  assert.equal(start.dataset.empty, 'true');
  assert.equal(end.dataset.empty, undefined, 'data preenchida não mostra o formato');
  start.value = '2026-09-01';
  await start.fire('input');
  assert.equal(start.dataset.empty, undefined);
  start.value = '';
  await start.fire('input');
  assert.equal(start.dataset.empty, 'true');
});

test('FILTERS-UI-16: países, reserva, inteiro zero, percentual e data mantêm seus formatos', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  for (const [name, value] of [
    ['paises_fornecedor', ['BRA']],
    ['reservas_remanescentes', ['2']],
    ['ordem_classificacao_min', '0'],
    ['resultado_percentual_desconto_min', '0,00%'],
    ['data_homologacao_inicio', '2026-09-01']
  ])
    await ui.editFilter(name, value);
  await ui.nodes.get('apply-filters').fire('click');
  const filters = ui.requests.at(-1).pncp_filters;
  assert.deepEqual(filters.paises_fornecedor, ['BRA']);
  assert.deepEqual(filters.reservas_remanescentes, ['2']);
  assert.equal(filters.ordem_classificacao_min, 0);
  assert.equal(filters.resultado_percentual_desconto_min, '0.00');
  assert.equal(filters.data_homologacao_inicio, '2026-09-01');
});

test('FILTERS-UI: filtro inteiro mantém o último valor válido até corrigir ou limpar', async () => {
  const ui = await interfaceFixture({ href: 'https://example.test/?ordem_classificacao_min=12' });
  await ui.nodes.get('filters-button').fire('click');
  const name = 'ordem_classificacao_min',
    field = ui.field(name),
    clearField = ui.nodes.get(`filter-field-${name}`).children[0].children[1],
    clearAll = ui.nodes.get('clear-draft-filters'),
    apply = ui.nodes.get('apply-filters'),
    requests = ui.requests.length;
  assert.equal(field.value, '12');
  for (const invalid of ['1.', '1.0', '1.5', '1,5', '1e1', '-1', '+1', '0x10', '  ', '9007199254740992']) {
    await ui.editFilter(name, invalid);
    assert.equal(field.value, invalid);
    assert.equal(field.getAttribute('aria-invalid'), 'true');
    assert.equal(ui.draft().pncp_filters[name], 12);
    await apply.fire('click');
    assert.equal(ui.requests.length, requests);
  }
  await ui.editFilter(name, '0005');
  assert.equal(field.value, '0005');
  assert.equal(field.getAttribute('aria-invalid'), null);
  assert.equal(ui.draft().pncp_filters[name], 5);
  await ui.editFilter(name, '');
  assert.equal(ui.draft().pncp_filters[name], undefined);
  assert.equal(clearField.hidden, true);
  assert.equal(clearAll.disabled, true);

  await ui.editFilter(name, '9007199254740991');
  assert.equal(ui.draft().pncp_filters[name], Number.MAX_SAFE_INTEGER);
  await ui.editFilter(name, '1.5');
  await clearField.fire('click');
  assert.equal(field.value, '');
  assert.equal(field.getAttribute('aria-invalid'), null);
  assert.equal(ui.draft().pncp_filters[name], undefined);

  await ui.editFilter(name, '1.5');
  assert.equal(clearAll.disabled, false);
  await clearAll.fire('click');
  assert.equal(field.value, '');
  assert.equal(field.getAttribute('aria-invalid'), null);
  await apply.fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, {});
});

test('FILTERS-UI-17: normativo atualiza amparos ainda sem seleção e reabrir preserva os outros domínios', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('normativos_base', ['1']);
  assert.equal(ui.field('amparos_legais').disabled, false);
  assert(!(await ui.options('amparos_legais')).some(o => o.dataset.value === '98'));
  await ui.editFilter('ufs', ['DF']);
  await ui.nodes.get('apply-filters').fire('click');
  const before = ui.domainRequests.length;
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.domainRequests.length, before);
  assert((await ui.options('ufs')).some(o => o.dataset.value === 'GO'));
  assert((await ui.options('modalidades')).length > 0);
  assert.deepEqual(ui.draft().pncp_filters, { normativos_base: ['1'], ufs: ['DF'] });
});

test('FILTER-LABELS-URL: recupera Órgão e Unidade sem cache mesmo quando a busca compartilhada está vazia', async () => {
  for (const type of ['edital', 'ata', 'contrato']) {
    let lookups = 0,
      release;
    const namesReady = new Promise(resolve => {
      release = resolve;
    });
    const original = { edital: demoDocuments, ata: demoAtas, contrato: demoContracts }[type][0];
    const ui = await interfaceFixture({
      href: `https://example.test/?tipos_documento=${type}&orgaos=90939&unidades=90939&q=semresultado`,
      itemFetcher: async (url, init) => {
        const parsed = new URL(url);
        if (parsed.pathname.replace(/\/$/, '') === '/api/search') {
          if (parsed.searchParams.get('q')) return Response.json({ items: [], total: 0 });
          lookups++;
          await namesReady;
          return Response.json({
            items: [
              {
                ...original,
                orgao_id: '90939',
                unidade_id: '90939',
                orgao_nome: 'Órgão recuperado',
                unidade_nome: 'Unidade recuperada'
              }
            ],
            total: 1
          });
        }
        return demoFetch(url, init);
      }
    });
    ui.nodes.get('search').value = 'rascunho ainda não pesquisado';
    release();
    const text = () =>
      ui.nodes
        .get('native-chips')
        .children.map(node => node.textContent)
        .join(' ');
    await until(() => text().includes('Unidade recuperada'));
    const chips = text();
    assert(chips.includes('Órgão recuperado'), chips);
    assert(chips.includes('Unidade recuperada'), chips);
    assert.equal(lookups, 2);
    assert.equal(ui.nodes.get('search').value, 'rascunho ainda não pesquisado');
    assert.equal(ui.state().q, 'semresultado');
    await ui.nodes.get('filters-button').fire('click');
    assert.match(ui.nodes.get('filter-selected-orgaos').children[0].textContent, /Órgão recuperado/);
    assert.match(ui.nodes.get('filter-selected-unidades').children[0].textContent, /Unidade recuperada/);
  }
});

test('HEADER-STATUS: status temporal pesquisa imediatamente e sincroniza URL, modal e tipo documental', async () => {
  const ui = await interfaceFixture();
  for (const type of ['edital', 'ata', 'contrato']) {
    if (type !== 'edital') {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
    }
    const status = type === 'edital' ? 'encerradas' : 'vigente';
    assert(ui.nodes.get('status').children.some(option => option.value === status));
    ui.nodes.get('search').value = 'texto preservado';
    ui.nodes.get('status').value = status;
    await ui.nodes.get('status').fire('change');
    assert.equal(ui.state().status, status);
    assert.equal(ui.state().page, 1);
    assert.equal(ui.state().q, 'texto preservado');
    assert.equal(new URL(ui.browser.href()).searchParams.get('status'), status);
    await ui.nodes.get('filters-button').fire('click');
    assert.equal(ui.nodes.get('status').value, status);
    assert.equal(ui.nodes.get('status').value, status);
    ui.nodes.get('filters-dialog').close();
  }
});

test('FILTERS-UI-18B: preserva nomes de sugestões após pesquisar, atualizar e recarregar nos três tipos', async () => {
  let suggested;
  const storage = memoryStorage();
  const ui = await interfaceFixture({
    storage,
    suggestHandler: async payload => {
      suggested();
      return { items: [{ id: '90939', label: `${payload.type}: ${payload.field} selecionado` }] };
    }
  });
  for (const type of ['edital', 'ata', 'contrato']) {
    if (type !== 'edital') {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
    }
    await ui.nodes.get('filters-button').fire('click');
    for (const name of ['orgaos', 'unidades']) {
      const received = new Promise(resolve => {
        suggested = resolve;
      });
      ui.field(name).value = 'incra';
      await ui.field(name).fire('input');
      await received;
      await tick();
      const choice = (await ui.options(name)).find(button => button.dataset.value === '90939');
      assert(choice, `Sugestão remota de ${name} disponível`);
      await choice.fire('click');
    }
    await ui.nodes.get('apply-filters').fire('click');
    const chips = ui.nodes
      .get('native-chips')
      .children.map(node => node.textContent)
      .join(' ');
    for (const name of ['orgaos', 'unidades']) {
      assert(chips.includes(`${type}: ${name} selecionado`));
      assert.deepEqual(ui.state().pncp_filters[name], ['90939']);
    }
    await ui.nodes.get('refresh-button').fire('click');
    await ui.nodes.get('filters-button').fire('click');
    for (const name of ['orgaos', 'unidades']) {
      assert.equal(ui.nodes.get(`filter-selected-${name}`).children[0].textContent, `${type}: ${name} selecionado ×`);
    }
    ui.nodes.get('filters-dialog').close();
    const restored = await interfaceFixture({ storage, href: ui.browser.href() });
    const restoredChips = restored.nodes
      .get('native-chips')
      .children.map(node => node.textContent)
      .join(' ');
    await restored.nodes.get('filters-button').fire('click');
    for (const name of ['orgaos', 'unidades']) {
      assert(restoredChips.includes(`${type}: ${name} selecionado`));
      assert.equal(
        restored.nodes.get(`filter-selected-${name}`).children[0].textContent,
        `${type}: ${name} selecionado ×`
      );
      assert.deepEqual(restored.state().pncp_filters[name], ['90939']);
    }
    assert.equal(restored.suggestRequests.length, 0, 'Recarregar não repete a busca textual de sugestões');
    assert.equal(restored.browser.href(), ui.browser.href());
    restored.nodes.get('filters-dialog').close();
  }
});

test('FILTERS-UI-18: campos com sugestões mantêm seleções independentes e permitem remover uma delas', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const orgao = (await ui.options('orgaos'))[0],
    fornecedor = (await ui.options('fornecedores'))[0];
  await orgao.fire('click');
  const orgaos = ui.draft().pncp_filters.orgaos;
  await fornecedor.fire('click');
  assert.deepEqual(ui.draft().pncp_filters.orgaos, orgaos);
  assert.equal(ui.draft().pncp_filters.fornecedores.length, 1);
  const suppliers = ui.draft().pncp_filters.fornecedores;
  await ui.nodes.get('filter-selected-orgaos').children[0].fire('click');
  assert.equal(ui.draft().pncp_filters.orgaos, undefined);
  assert.deepEqual(ui.draft().pncp_filters.fornecedores, suppliers);
  assert.equal(ui.requests.length, 1);
  ui.nodes.get('filters-dialog').close();
  await ui.nodes.get('filters-button').fire('click');
  assert.deepEqual(ui.draft().pncp_filters, {});
});

test('FILTERS-UI-18C: variantes do PNCP que só diferem por espaços viram uma opção com todos os identificadores', async () => {
  const ui = await interfaceFixture({
    suggestHandler: async payload =>
      payload.field === 'unidades_medida'
        ? {
            items: ['Quilograma', 'Quilograma  ', 'Quilograma ', 'QUILOGRAMA'].map(id => ({ id, label: id }))
          }
        : { items: [] }
  });
  await ui.nodes.get('filters-button').fire('click');
  const input = ui.field('unidades_medida');
  input.value = 'Quilograma';
  await input.fire('input');
  const list = ui.nodes.get('filter-suggestions-unidades_medida');
  assert(await until(() => list.children.length === 2));
  assert.deepEqual(
    list.children.map(child => child.dataset.value),
    ['Quilograma', 'QUILOGRAMA']
  );
  await list.children[0].fire('click');
  assert.deepEqual(ui.draft().pncp_filters.unidades_medida, ['Quilograma', 'Quilograma  ', 'Quilograma ']);
  assert.equal(list.children[0].getAttribute('aria-selected'), 'true');
  const selected = ui.nodes.get('filter-selected-unidades_medida');
  assert.equal(selected.children.length, 1);
  await selected.children[0].fire('click');
  assert.equal(ui.draft().pncp_filters.unidades_medida, undefined);
  // Na lista inicial, variantes além das 20 primeiras opções também entram no grupo.
  const units = ['Quilograma', ...Array.from({ length: 20 }, (_, i) => `Unidade ${i + 1}`), 'Quilograma '];
  const loaded = await interfaceFixture({
    domainHandler: async (payload, options, core) => {
      const result = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      result.filters.item_unidades_medida = units.map(id => ({ id, label: id }));
      return result;
    }
  });
  await loaded.nodes.get('filters-button').fire('click');
  await (await loaded.options('unidades_medida'))[0].fire('click');
  assert.deepEqual(loaded.draft().pncp_filters.unidades_medida, ['Quilograma', 'Quilograma ']);
  // Recentes antigos (um id, inclusive inválido) e sugestões digitadas recebem as variantes já carregadas.
  const storage = memoryStorage();
  storage.setItem(
    RECENT_FILTER_OPTIONS_KEY,
    JSON.stringify({
      unidades_medida: [
        ['Quilograma', 'Quilograma'],
        ['\tQuilograma', 'Quilograma']
      ]
    })
  );
  const enriched = await interfaceFixture({
    storage,
    domainHandler: async (payload, options, core) => {
      const result = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      result.filters.item_unidades_medida = ['Quilograma', 'Quilograma '].map(id => ({ id, label: id }));
      return result;
    },
    suggestHandler: async () => ({ items: [{ id: 'Quilograma', label: 'Quilograma' }] })
  });
  await enriched.nodes.get('filters-button').fire('click');
  const recent = await enriched.options('unidades_medida');
  assert.equal(recent.length, 1);
  await recent[0].fire('click');
  assert.deepEqual(enriched.draft().pncp_filters.unidades_medida, ['Quilograma', 'Quilograma ']);
  await recent[0].fire('click');
  const typed = enriched.field('unidades_medida');
  typed.value = 'Quilograma';
  await typed.fire('input');
  const typedList = enriched.nodes.get('filter-suggestions-unidades_medida');
  assert(await until(() => typedList.children[0]?.dataset.value === 'Quilograma'));
  await typedList.children[0].fire('click');
  assert.deepEqual(enriched.draft().pncp_filters.unidades_medida, ['Quilograma', 'Quilograma ']);
  // Um link restaurado com só uma das variantes aparece marcado e é removido pela mesma opção.
  const restored = await interfaceFixture({
    href: 'https://example.test/?unidades_medida=Quilograma%20%20',
    suggestHandler: async () => ({ items: [{ id: 'Quilograma', label: 'Quilograma' }] })
  });
  await restored.nodes.get('filters-button').fire('click');
  const field = restored.field('unidades_medida');
  field.value = 'Quilograma';
  await field.fire('input');
  const options = restored.nodes.get('filter-suggestions-unidades_medida');
  assert(await until(() => options.children[0]?.getAttribute('aria-selected') === 'true'));
  await options.children[0].fire('click');
  assert.equal(restored.draft().pncp_filters.unidades_medida, undefined);
});

test('FILTERS-UI-19: lista vazia de amparos sem seleção permite aplicar só o normativo e recuperar as opções', async () => {
  const ui = await interfaceFixture({
    domainHandler: (payload, options, core) =>
      payload.normatives?.length
        ? { filters: { amparos_legais: [] } }
        : core.domains(payload.type, payload.normatives, options.signal, null, payload.field)
  });
  await ui.nodes.get('filters-button').fire('click');
  await ui.editFilter('normativos_base', ['1']);
  assert.equal(ui.nodes.get('apply-filters').disabled, false);
  assert.equal(ui.field('amparos_legais').disabled, true);
  await ui.editFilter('normativos_base', []);
  assert.equal(ui.field('amparos_legais').disabled, false);
  assert.deepEqual(ui.draft().pncp_filters, {});
});

test('FILTERS-UI-20: limpar campos remove false, zero e listas sem pesquisar antes de aplicar', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  for (const [name, value] of [
    ['srp', false],
    ['ordem_classificacao_min', 0],
    ['ufs', ['DF']]
  ]) {
    await ui.editFilter(name, value);
    const clear = ui.nodes.get(`filter-field-${name}`).children[0].children[1];
    assert.equal(clear.hidden, false);
    await clear.fire('click');
    assert.equal(clear.hidden, true);
    assert.equal(ui.draft().pncp_filters[name], undefined);
  }
  assert.deepEqual(ui.draft().pncp_filters, {});
  assert.equal(ui.requests.length, 1);
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters, {});
});

test('FILTERS-UI-21: múltiplos usam busca local sem acentos, alternam opções e preservam a consulta', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const input = ui.field('modalidades'),
    popup = ui.nodes.get('filter-suggestions-modalidades');
  assert.equal(input.tagName, 'input');
  assert.equal(input.getAttribute('role'), 'combobox');
  assert.equal(popup.getAttribute('aria-multiselectable'), 'true');
  input.focus();
  await input.fire('focus');
  input.value = 'eletronico';
  await input.fire('input');
  const choices = popup.children.filter(node => node.tagName === 'button');
  assert.equal(choices.length, 1);
  assert.match(choices[0].getAttribute('aria-label'), /Eletrônico/);
  assert.equal(ui.suggestRequests.length, 0);
  assert.deepEqual(ui.draft().pncp_filters, {});
  await input.fire('keydown', { key: 'ArrowDown' });
  await input.fire('keydown', { key: 'Enter' });
  assert.deepEqual(ui.draft().pncp_filters.modalidades, [choices[0].dataset.value]);
  assert.equal(choices[0].getAttribute('aria-selected'), 'true');
  await input.fire('keydown', { key: 'Enter' });
  assert.equal(ui.draft().pncp_filters.modalidades, undefined);
  await input.fire('keydown', { key: 'Escape' });
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(ui.nodes.get('filters-dialog').open, true);
  assert.equal(ui.requests.length, 1);
});

test(
  'FILTERS-UI-23: sem a relação local de municípios, o município do fornecedor volta às sugestões do PNCP',
  { timeout: 10000 },
  async () => {
    const storage = memoryStorage(),
      suggestUrls = [];
    let suggested;
    const called = new Promise(resolve => {
      suggested = resolve;
    });
    const provider = async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/suggest')) {
        suggestUrls.push(parsed);
        suggested();
        if (suggestUrls.length === 1) return Response.json({}, { status: 503 });
        return Response.json({ items: [{ id: 5300108, nome: 'Brasília - DF' }] });
      }
      const response = await demoFetch(url, init);
      if (!parsed.pathname.endsWith('/filters')) return response;
      const data = await response.json();
      delete data.filters.municipios_fornecedor;
      delete data.filters.modalidades;
      return Response.json(data);
    };
    const offline = () =>
      createMunicipalityCatalog(async () => {
        throw new Error('Relação indisponível');
      });
    const ui = await interfaceFixture({ storage, itemFetcher: provider, municipalityCatalog: offline() });
    await ui.nodes.get('filters-button').fire('click');
    const input = ui.field('municipios_fornecedor');
    assert.equal(input.disabled, false);
    assert.equal(ui.nodes.get('filter-error-municipios_fornecedor').hidden, true);
    assert.equal(ui.field('modalidades').disabled, true);
    assert.match(ui.nodes.get('filter-error-modalidades').children[0].textContent, /O PNCP não forneceu opções/);
    await ui.options('municipios_fornecedor');
    input.value = 'Br';
    await input.fire('input');
    assert.equal(ui.suggestRequests.length, 0);
    input.value = 'Brasília';
    await input.fire('input');
    await called;
    assert(await until(() => !ui.nodes.get('filter-error-municipios_fornecedor').hidden));
    await input.fire('keydown', { key: 'Escape' });
    await input.fire('click');
    assert(
      await until(() =>
        ui.nodes.get('filter-suggestions-municipios_fornecedor').children.some(node => node.dataset.value === '5300108')
      )
    );
    assert.equal(suggestUrls.length, 2);
    const url = suggestUrls[0];
    assert.equal(url.origin, 'https://pncp.gov.br');
    assert.equal(url.pathname, '/api/search/suggest');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      tipos_documento: 'edital',
      campo: 'municipios_fornecedor',
      q: 'Brasília',
      tam_pagina: '20'
    });
    const option = (await ui.options('municipios_fornecedor'))[0];
    assert.equal(option.dataset.value, '5300108');
    assert.equal(option.getAttribute('aria-label'), 'Brasília - DF');
    await option.fire('click');
    await ui.nodes.get('apply-filters').fire('click');
    assert.deepEqual(ui.requests.at(-1).pncp_filters.municipios_fornecedor, ['5300108']);
    assert.equal(new URL(ui.browser.href()).searchParams.get('municipios_fornecedor'), '5300108');
    const restored = await interfaceFixture({
      storage,
      itemFetcher: provider,
      href: ui.browser.href(),
      municipalityCatalog: offline()
    });
    assert.equal(restored.domainRequests.length, 0);
    await restored.nodes.get('filters-button').fire('click');
    assert.equal(restored.field('municipios_fornecedor').disabled, false);
    assert.deepEqual(restored.draft().pncp_filters.municipios_fornecedor, ['5300108']);
  }
);

test('FILTER-LABEL-FRESHNESS: atualiza a etiqueta da busca quando o modal recarrega o domínio completo', async () => {
  const storage = memoryStorage();
  storage.setItem(FILTER_LABELS_KEY, JSON.stringify([[JSON.stringify(['edital', 'modalidades', '8']), 'Antiga']]));
  let now = 1000,
    label = 'Antiga';
  const ui = await interfaceFixture({
    storage,
    href: 'https://example.test/?modalidades=8',
    cacheSettings: { now: () => now },
    domainHandler: async (payload, options, core) => {
      const domains = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      return {
        ...domains,
        filters: {
          ...domains.filters,
          ...(domains.filters.modalidades ? { modalidades: [{ id: '8', label }] } : {})
        }
      };
    }
  });
  const chip = () => ui.nodes.get('native-chips').children[0]?.textContent;
  assert.match(chip(), /Antiga/);
  label = 'Atualizada';
  now += FILTER_OPTIONS_TTL;
  await ui.nodes.get('filters-button').fire('click');
  assert.match(chip(), /Atualizada/);
  assert.equal((await ui.options('modalidades'))[0].getAttribute('aria-label'), 'Atualizada');
});

test('FILTER-LABEL-FRESHNESS: mantém o nome da fonte quando o domínio parcial é omitido ou vazio', async () => {
  let now = 1000,
    omit;
  const ui = await interfaceFixture({
    href: 'https://example.test/?fontes=3',
    cacheSettings: { now: () => now },
    domainHandler: async (payload, options, core) => {
      const domains = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      const filters = { ...domains.filters };
      if (omit === 'omitido') delete filters.fontes;
      else if (omit === 'vazio') filters.fontes = [];
      else if (!payload.field || payload.field === 'fontes') filters.fontes = [{ id: '3', label: 'Compras.gov.br' }];
      return { ...domains, filters };
    }
  });
  const chip = () => ui.nodes.get('native-chips').children[0]?.textContent;
  assert(await until(() => chip()?.includes('Compras.gov.br')));
  for (omit of ['omitido', 'vazio']) {
    now += FILTER_OPTIONS_TTL;
    await ui.nodes.get('filters-button').fire('click');
    assert.match(chip(), /Compras.gov.br/);
    await ui.nodes.get('apply-filters').fire('click');
    assert.match(chip(), /Compras.gov.br/);
  }
});

test('FILTER-LABEL-FRESHNESS: resposta atrasada de normativos anteriores não altera a etiqueta aplicada', async () => {
  const storage = memoryStorage();
  let release;
  const delayed = new Promise(resolve => {
    release = resolve;
  });
  const domainHandler = async (payload, options, core) => {
    if (payload.normatives?.length) {
      const old = payload.normatives.length > 1;
      if (old) await delayed;
      return { filters: { amparos_legais: [{ id: '19', label: old ? 'Antiga' : 'Nova' }] } };
    }
    return core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
  };
  const options = { storage, domainHandler, cacheSettings: { now: () => 1000 } };
  const warmed = await interfaceFixture({
    ...options,
    href: 'https://example.test/?amparos_legais=19&normativos_base=1'
  });
  assert(
    await until(() => warmed.nodes.get('native-chips').children.some(node => node.textContent === 'Amparo legal: Nova'))
  );
  const ui = await interfaceFixture({
    ...options,
    href: 'https://example.test/?amparos_legais=19&normativos_base=1|5'
  });
  const chip = () =>
    ui.nodes.get('native-chips').children.find(node => node.textContent.startsWith('Amparo legal:'))?.textContent;
  const opening = ui.nodes.get('filters-button').fire('click');
  try {
    assert(await until(() => ui.domainRequests.some(payload => payload.normatives?.length > 1)));
    assert(await until(() => !ui.field('normativos_base').disabled));
    await ui.editFilter('normativos_base', ['1']);
    await ui.nodes.get('apply-filters').fire('click');
    assert.equal(chip(), 'Amparo legal: Nova');
  } finally {
    release();
    await opening;
  }
  await settle();
  assert.equal(chip(), 'Amparo legal: Nova');
});

test('FILTER-LABEL-FRESHNESS: aplicar antes de as opções chegarem conserva a resolução do rótulo', async () => {
  let release;
  const delayed = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    href: 'https://example.test/?modalidades=8',
    waitOptions: false,
    domainHandler: async () => {
      await delayed;
      return { filters: { modalidades: [{ id: '8', label: 'Dispensa' }] } };
    }
  });
  const opening = ui.nodes.get('filters-button').fire('click');
  const chip = () => ui.nodes.get('native-chips').children[0]?.textContent;
  try {
    assert(await until(() => ui.field('modalidades')?.disabled));
    await ui.nodes.get('apply-filters').fire('click');
    assert.equal(chip(), 'Modalidade: 8');
  } finally {
    release();
    await opening;
  }
  assert(await until(() => chip() === 'Modalidade: Dispensa'));
});

test('FILTER-LABEL-FRESHNESS: outro filtro não substitui o amparo específico do normativo', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?normativos_base=1&amparos_legais=19&modos_disputa=1',
    domainHandler: async (payload, options, core) => {
      const domains = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      domains.filters.amparos_legais = [{ id: '19', label: payload.normatives?.length ? 'Específica' : 'Geral' }];
      return domains;
    }
  });
  const chip = () =>
    ui.nodes.get('native-chips').children.find(node => node.textContent.startsWith('Amparo legal:'))?.textContent;
  assert(await until(() => chip() !== 'Amparo legal: 19'));
  assert.equal(chip(), 'Amparo legal: Específica');
});

test('FILTER-LABEL-FRESHNESS: aplicar durante a atualização de um domínio vencido atualiza a etiqueta', async () => {
  let now = 1000,
    release;
  const delayed = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    href: 'https://example.test/?modalidades=8',
    cacheSettings: { now: () => now },
    domainHandler: async (payload, options, core) => {
      const expired = now > 1000;
      if (expired) await delayed;
      const domains = await core.domains(payload.type, payload.normatives, options.signal, null, payload.field);
      if (domains.filters.modalidades)
        domains.filters.modalidades = [{ id: '8', label: expired ? 'Atualizada' : 'Antiga' }];
      return domains;
    }
  });
  const chip = () => ui.nodes.get('native-chips').children[0]?.textContent;
  assert(await until(() => chip() === 'Modalidade: Antiga'));
  now += FILTER_OPTIONS_TTL;
  const opening = ui.nodes.get('filters-button').fire('click');
  try {
    assert(await until(() => ui.field('modalidades')?.disabled));
    await ui.nodes.get('apply-filters').fire('click');
    assert.equal(chip(), 'Modalidade: Antiga');
  } finally {
    release();
    await opening;
  }
  assert(await until(() => chip() === 'Modalidade: Atualizada'));
});

test(
  'FILTERS-UI-24: sistema de origem ausente ou vazio aceita sugestões e múltiplos IDs com cache e URL',
  { timeout: 10000 },
  async () => {
    for (const type of ['edital', 'contrato']) {
      const expected = type === 'edital' ? ['3', '6'] : ['3', '10'];
      const storage = memoryStorage(),
        suggestUrls = [];
      let suggested;
      const called = new Promise(resolve => {
        suggested = resolve;
      });
      const provider = async (url, init) => {
        const parsed = new URL(url);
        if (parsed.pathname.endsWith('/suggest')) {
          suggestUrls.push(parsed);
          suggested();
          return Response.json(pncpOptions.suggestions[type]);
        }
        const response = await demoFetch(url, init);
        if (!parsed.pathname.endsWith('/filters')) return response;
        const data = await response.json();
        if (type === 'edital') return Response.json(pncpOptions.filters);
        data.filters.fontes = [];
        return Response.json(data);
      };
      const ui = await interfaceFixture({
        storage,
        itemFetcher: provider,
        href: `https://example.test/contratos-web/?tipos_documento=${type}`
      });
      await ui.nodes.get('filters-button').fire('click');
      const input = ui.field('fontes');
      assert.equal(input.disabled, false);
      assert.equal(input.placeholder, 'Digite ao menos 3 caracteres');
      assert.equal(ui.nodes.get('filter-error-fontes').hidden, true);
      await ui.options('fontes');
      input.value = 'Co';
      await input.fire('input');
      assert.equal(suggestUrls.length, 0);
      input.value = 'Compras';
      await input.fire('input');
      await called;
      await settle();
      assert.deepEqual(Object.fromEntries(suggestUrls[0].searchParams), {
        tipos_documento: type,
        campo: 'fontes',
        q: 'Compras',
        tam_pagina: '20'
      });
      const options = await ui.options('fontes');
      assert.deepEqual(
        options.map(option => option.dataset.value),
        expected
      );
      assert.equal(options[0].getAttribute('aria-label'), 'Compras.gov.br');
      for (const option of options) await option.fire('click');
      await ui.nodes.get('apply-filters').fire('click');
      assert.deepEqual(ui.requests.at(-1).pncp_filters.fontes, expected);
      assert.equal(new URL(ui.browser.href()).searchParams.get('fontes'), expected.join('|'));
      const restored = await interfaceFixture({ storage, itemFetcher: provider, href: ui.browser.href() });
      assert.equal(restored.domainRequests.length, 0, 'O cache existente continua válido mesmo sem fontes');
      await restored.nodes.get('filters-button').fire('click');
      assert.equal(restored.field('fontes').disabled, false);
      assert.deepEqual(restored.draft().pncp_filters.fontes, expected);
    }
  }
);

test('FILTERS-UI-22: refocar uma busca remota pendente preserva o carregamento e aguarda as novas opções', async () => {
  let started, finish;
  const called = new Promise(resolve => {
    started = resolve;
  });
  const ui = await interfaceFixture({
    suggestHandler: () =>
      new Promise(resolve => {
        finish = resolve;
        started();
      })
  });
  await ui.nodes.get('filters-button').fire('click');
  const input = ui.field('orgaos'),
    popup = ui.nodes.get('filter-suggestions-orgaos');
  input.focus();
  await input.fire('focus');
  input.value = 'novo órgão';
  await input.fire('input');
  await called;
  await input.fire('blur');
  await input.fire('focus');
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.equal(popup.children.filter(node => node.tagName === 'button').length, 0);
  assert.match(popup.children[0].textContent, /Consultando opções/);
  await input.fire('click');
  assert.equal(popup.children.filter(node => node.tagName === 'button').length, 0);
  finish({ items: [{ id: '77', label: 'Novo órgão' }] });
  await settle();
  const option = popup.children.find(node => node.tagName === 'button');
  assert.equal(option.dataset.value, '77');
  await option.fire('click');
  assert.deepEqual(ui.draft().pncp_filters.orgaos, ['77']);
  assert.equal(ui.requests.length, 1);
});

const optionTexts = async (ui, name) => {
  await ui.options(name);
  const list = ui.nodes.get(`filter-suggestions-${name}`);
  // A relação de municípios é lida do disco; aguarda até sair do estado de carregamento.
  await settle();
  await until(() => list.children[0]?.textContent !== 'Carregando municípios…');
  return list.children.map(node => ({
    tag: node.tagName,
    text: node.tagName === 'button' ? node.getAttribute('aria-label') : node.textContent,
    value: node.dataset.value
  }));
};

test('FILTERS-UI-25: municípios usam a relação do IBGE desde a primeira letra, priorizando as UFs escolhidas', async () => {
  const storage = memoryStorage(),
    ui = await interfaceFixture({ storage });
  await ui.nodes.get('filters-button').fire('click');
  const input = ui.field('municipios');
  assert.equal(input.placeholder, 'Buscar município');
  // Sem texto e sem UF: capitais, com a orientação para buscar.
  let items = await optionTexts(ui, 'municipios');
  const buttons = items.filter(item => item.tag === 'button');
  assert.equal(buttons.length, 27);
  assert(buttons.some(item => item.text === 'Brasília/DF' && item.value === '5300108'));
  assert.match(items.at(-1).text, /Digite para buscar entre os 5\.571 municípios/);
  // Uma letra já busca localmente, sem consultar o PNCP.
  input.value = 'b';
  await input.fire('input');
  items = (await optionTexts(ui, 'municipios')).filter(item => item.tag === 'button');
  assert.equal(items.length, 50);
  assert(items.every(item => /^B/i.test(item.text)));
  assert.equal(ui.suggestRequests.length, 0);
  input.value = 'bom jesus pi';
  await input.fire('input');
  items = (await optionTexts(ui, 'municipios')).filter(item => item.tag === 'button');
  assert.equal(items[0].text, 'Bom Jesus/PI');
  // Com UF escolhida, a lista sem texto mostra os municípios dessa UF.
  await ui.editFilter('ufs', ['DF']);
  input.value = '';
  await input.fire('input');
  items = await optionTexts(ui, 'municipios');
  assert.deepEqual(
    items.filter(item => item.tag === 'button').map(item => item.text),
    ['Brasília/DF']
  );
  // Com texto, municípios das UFs escolhidas vêm antes dos demais.
  input.value = 'bras';
  await input.fire('input');
  items = (await optionTexts(ui, 'municipios')).filter(item => item.tag === 'button');
  assert.equal(items[0].text, 'Brasília/DF');
  assert(items.length > 1);
  const brasilia = (await ui.options('municipios')).find(button => button.dataset.value === '5300108');
  await brasilia.fire('click');
  await ui.nodes.get('apply-filters').fire('click');
  assert.deepEqual(ui.requests.at(-1).pncp_filters.municipios, ['5300108']);
  assert.equal(ui.suggestRequests.length, 0);
  // Um link compartilhado mostra o nome do município, sem consultar o PNCP.
  const restored = await interfaceFixture({ href: ui.browser.href() });
  assert(
    await until(() =>
      restored.nodes.get('native-chips').children.some(chip => chip.textContent === 'Município: Brasília/DF')
    ),
    'chip com o nome do município'
  );
  // A escolha vira recente e aparece primeiro ao reabrir.
  const again = await interfaceFixture({ storage });
  await again.nodes.get('filters-button').fire('click');
  items = await optionTexts(again, 'municipios');
  assert.equal(items[0].text, 'Usados recentemente');
  assert.equal(items[1].value, '5300108');
  assert.equal(items[2].text, 'Capitais');
  assert.equal(items.filter(item => item.value === '5300108').length, 1);
});

test('FILTERS-UI-26: campos com sugestão do PNCP mostram as opções usadas recentemente antes de digitar', async () => {
  const storage = memoryStorage();
  const withoutOrgans = async (url, init) => {
    const response = await demoFetch(url, init);
    if (!new URL(url).pathname.endsWith('/filters')) return response;
    const data = await response.json();
    delete data.filters.orgaos;
    return Response.json(data);
  };
  let ui = await interfaceFixture({ storage, itemFetcher: withoutOrgans });
  await ui.nodes.get('filters-button').fire('click');
  let items = await optionTexts(ui, 'orgaos');
  assert.deepEqual(items, [{ tag: 'p', text: 'Digite ao menos 3 caracteres para buscar no PNCP.', value: undefined }]);
  // Seleções feitas em outro momento (aqui, gravadas por uma sessão anterior) ficam disponíveis.
  storage.setItem(
    RECENT_FILTER_OPTIONS_KEY,
    JSON.stringify({
      orgaos: [
        ['7', 'Ministério da Demonstração'],
        ['8', 'Tribunal de Exemplo']
      ]
    })
  );
  ui = await interfaceFixture({ storage, itemFetcher: withoutOrgans });
  await ui.nodes.get('filters-button').fire('click');
  items = await optionTexts(ui, 'orgaos');
  assert.deepEqual(
    items.map(item => item.text),
    [
      'Usados recentemente',
      'Ministério da Demonstração',
      'Tribunal de Exemplo',
      'Digite ao menos 3 caracteres para buscar outras opções no PNCP.'
    ]
  );
  const input = ui.field('orgaos');
  input.value = 'ex';
  await input.fire('input');
  items = await optionTexts(ui, 'orgaos');
  assert.deepEqual(
    items.filter(item => item.tag === 'button').map(item => item.value),
    ['8']
  );
  assert.equal(ui.suggestRequests.length, 0);
  await (await ui.options('orgaos'))[0].fire('click');
  assert.deepEqual(ui.draft().pncp_filters.orgaos, ['8']);
  // A opção escolhida passa a ser a mais recente.
  assert.deepEqual(JSON.parse(storage.getItem(RECENT_FILTER_OPTIONS_KEY)).orgaos[0], ['8', 'Tribunal de Exemplo']);
});

test('CONTRACTS-UI-01: trocar o tipo reinicia critérios, colunas e status e permite consultar e exportar contratos', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  await ui.setFilter('srp', true);
  await ui.nodes.get('apply-filters').fire('click');
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  assert.equal(ui.state().document_type, 'contrato');
  assert.deepEqual(ui.state().pncp_filters, {});
  assert.equal(ui.nodes.get('result-title').textContent, '32 contratos');
  assert(ui.tableColumns().some(c => c.field === 'valor_global'));
  assert(!ui.tableColumns().some(c => c.field === 'valor_total_estimado'));
  assert.deepEqual(
    ui.nodes.get('status').children.map(o => o.value),
    ['todos', 'vigente', 'nao_vigente']
  );
  const domainsBefore = ui.domainRequests.length;
  await ui.nodes.get('filters-button').fire('click');
  assert(ui.field('tipos_contrato'));
  assert.equal(ui.field('item_quantidade_min'), undefined);
  assert.equal(ui.domainRequests.length, domainsBefore);
  assert(ui.domainRequests.some(request => request.type === 'contrato' && request.field === null));
  await ui.editFilter('tipos_contrato', ['1']);
  await ui.editFilter('possui_nfe', true);
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.nodes.get('result-title').textContent, '8 contratos');
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.exportRequests.at(-1).query.document_type, 'contrato');
  assert.deepEqual(ui.exportRequests.at(-1).query.pncp_filters, { tipos_contrato: ['1'], possui_nfe: true });
  await ui.nodes.get('clear-button').fire('click');
  assert.equal(ui.state().document_type, 'contrato');
  assert.equal(ui.nodes.get('result-title').textContent, '32 contratos');
  ui.nodes.get('document-type').value = 'edital';
  await ui.nodes.get('document-type').fire('change');
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  assert(ui.tableColumns().some(c => c.field === 'valor_total_estimado'));
});

test('CONTRACTS-UI-02: detalhes de contratos exibem os campos próprios sem buscar itens com o sequencial do contrato', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  await ui.openDocument(project(demoContracts[0]));
  assert.equal(ui.nodes.get('details-kind').textContent, demoContracts[0].title);
  assert.equal(ui.itemRequests.length, 0);
  assert(!ui.all.some(n => n.className === 'items-section'));
  const values = ui.nodes.get('detail-panel-detalhes').children[0].children.map(wrap => wrap.children[1].textContent);
  assert(values.includes('R$ 10.000,50'));
  assert(values.includes('01.234.567/0001-89'), 'CNPJ do fornecedor com máscara');
});

test('CONTRACTS-UI-03: resposta de contrato atrasada não substitui a pesquisa após voltar a edital', async () => {
  let finishContract;
  const ui = await interfaceFixture({
    queryHandler: async (input, options, core) =>
      input.document_type === 'contrato'
        ? new Promise(resolve => {
            finishContract = async () => resolve(await core.execute(input));
          })
        : await core.execute(input)
  });
  const selector = ui.nodes.get('document-type');
  selector.value = 'contrato';
  const toContract = selector.listeners.change[0]();
  await settle();
  assert(finishContract);
  selector.value = 'edital';
  const toEdital = selector.listeners.change[0]();
  await settle();
  await finishContract();
  await toContract;
  await toEdital;
  await settle();
  assert.equal(ui.state().document_type, 'edital');
  assert.equal(ui.nodes.get('result-title').textContent, '64 editais');
  assert.equal(ui.nodes.get('export-button').disabled, false);
});

test('ATAS-UI-01: trocar para atas ajusta status, colunas, filtros, contagem e CSV', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('document-type').value = 'ata';
  await ui.nodes.get('document-type').fire('change');
  assert.equal(ui.state().document_type, 'ata');
  assert.equal(ui.nodes.get('result-title').textContent, '24 atas');
  assert(ui.tableColumns().some(c => c.field === 'cancelado'));
  assert(!ui.tableColumns().some(c => c.field === 'valor_total_estimado'));
  assert.deepEqual(
    ui.nodes.get('status').children.map(c => c.value),
    ['todos', 'vigente', 'nao_vigente']
  );
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.fieldNames().length, 24);
  assert.equal(ui.field('situacoes_item'), undefined);
  ui.nodes.get('status').value = 'vigente';
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.nodes.get('result-title').textContent, '12 atas');
  await ui.nodes.get('export-all-button').fire('click');
  assert.equal(ui.exportRequests.at(-1).query.document_type, 'ata');
  assert.equal(ui.exportRequests.at(-1).query.status, 'vigente');
  await ui.nodes.get('clear-button').fire('click');
  assert.equal(ui.state().document_type, 'ata');
  assert.equal(ui.nodes.get('result-title').textContent, '24 atas');
});

test('ATAS-UI-02: o painel de ata carrega detalhes completos e quatro listas com identidades corretas', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(demoAtas[2]));
  assert.equal(ui.itemRequests.length, 0);
  assert.equal(ui.documentRequests.length, 1);
  assert.equal(ui.relatedRequests.length, 4);
  assert.deepEqual(ui.documentRequests[0], {
    document: { type: 'ata', cnpj: '00000000000000', ano: '2026', sequencial_compra: '3', sequencial: '3' }
  });
  assert(
    ui.relatedRequests.every(
      r =>
        r.document.type === 'ata' &&
        r.document.sequencial_compra === '3' &&
        r.document.sequencial === '3' &&
        r.size === 10
    )
  );
  const tabs = ui.nodes.get('details-content').children.find(n => n.className === 'detail-tabs');
  assert.deepEqual(
    tabs.children.map(b => b.textContent),
    ['Detalhes (19)', 'Partes envolvidas (1)', 'Contratos (2)', 'Arquivos (12)', 'Histórico (12)']
  );
  assert.equal(ui.nodes.get('details-kind').textContent, demoAtas[2].title);
  const titles = ui.nodes.get('detail-panel-detalhes').children[0].children.map(f => f.children[0].textContent);
  assert(titles.includes('Número da ata'));
  assert(titles.includes('Permite adesão'));
  assert(!titles.includes('Valor estimado'));
  assert(!titles.includes('Fornecedor'));
  const origin = ui.nodes
    .get('detail-panel-detalhes')
    .children[0].children.find(f => f.children[0].textContent === 'Contratação de origem');
  const originControl = origin.children[1].children[0];
  assert.equal(originControl.tagName, 'button');
  assert.equal(originControl.getAttribute('aria-label'), 'Abrir 00000000000000-1-000003/2026 no Contratos Web');
  await ui.nodes.get('detail-tab-partesenvolvidas').fire('click');
  const parties = ui.nodes.get('detail-panel-partesenvolvidas');
  assert.equal(parties.hidden, false);
  assert.equal(ui.relatedRequests.length, 4);
});

test('CONTRACTS-UI-04: os dados nativos e cinco listas do contrato carregam antes da seleção das abas', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(demoContracts[0]));
  assert.equal(ui.documentRequests.length, 1);
  assert.equal(ui.relatedRequests.length, 5);
  assert.equal(ui.itemRequests.length, 0);
  const tabs = ui.nodes.get('details-content').children.find(n => n.className === 'detail-tabs');
  assert.deepEqual(
    tabs.children.map(b => b.textContent),
    ['Detalhes (31)', 'Empenhos (1)', 'Instrumentos de cobrança (1)', 'Termos (1)', 'Arquivos (12)', 'Histórico (12)']
  );
  assert(
    ui.relatedRequests.every(r => r.document.type === 'contrato' && r.document.sequencial === '1' && r.size === 10)
  );
  const fields = ui.nodes
    .get('detail-panel-detalhes')
    .children[0].children.map(w => [w.children[0].textContent, w.children[1].textContent]);
  assert(fields.some(([label, value]) => label === 'Valor da parcela' && value === 'R$ 100,0000'));
  assert(fields.some(([label, value]) => label === 'Processo' && value === 'DEMO-1/2026'));
  assert(!fields.some(([label]) => label === 'Modalidade'));
});

test('CONTRACTS-UI-05: filhos da página confirmada podem ser consultados após falha na paginação', async () => {
  const resources = ['termos', 'empenhos', 'instrumentocobranca'],
    ui = await interfaceFixture({
      relatedHandler: async (payload, options, core) => {
        if (payload.page === 2) throw new Error('Falha temporária na listagem.');
        const result = await core.documentRelated(
          payload.document,
          payload.resource,
          payload.page,
          payload.size,
          options.signal
        );
        return resources.includes(payload.resource) ? { ...result, total: 11, total_pages: 2 } : result;
      }
    });
  await ui.openDocument(project(demoContracts[0]));
  assert.equal(ui.childRequests.length, 0);
  for (const resource of resources) {
    await ui.nodes.get(`detail-tab-${resource}`).fire('click');
    const [, , list, status, pager] = ui.nodes.get(`detail-panel-${resource}`).children,
      card = list.children[0],
      button = card.children[2],
      extra = card.children[3];
    await paginationButton(pager, 'next').fire('click');
    assert.equal(status.textContent, 'Falha temporária na listagem.');
    assert.equal(list.children[0], card);
    assert.equal(paginationButton(pager, 1).getAttribute('aria-current'), 'page');
    await button.fire('click');
    assert.equal(extra.hidden, false);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert(extra.children.some(child => ['article', 'dl'].includes(child.tagName)));
    assert.deepEqual(ui.childRequests.at(-1), {
      document: { type: 'contrato', cnpj: '00000000000000', ano: '2026', sequencial: '1' },
      resource,
      sequence: '1'
    });
    await button.fire('click');
    assert.equal(extra.hidden, true);
    await button.fire('click');
    assert.equal(extra.hidden, false);
  }
  assert.equal(ui.childRequests.length, 3);
  assert.equal(ui.relatedRequests.length, 8);
});

test('CONTRACTS-UI: uma consulta filha é cancelada quando seu cartão sai da página ou os detalhes são fechados', async () => {
  let failPage = true;
  const children = [],
    ui = await interfaceFixture({
      relatedHandler: async (payload, options, core) => {
        if (payload.resource !== 'termos')
          return core.documentRelated(payload.document, payload.resource, payload.page, payload.size, options.signal);
        if (payload.page === 2 && failPage) throw new Error('Falha temporária na listagem.');
        const first = await core.documentRelated(payload.document, payload.resource, 1, payload.size, options.signal);
        return { ...first, page: payload.page, total: 11, total_pages: 2 };
      },
      childHandler: (_payload, { signal }) => {
        const { promise, resolve } = Promise.withResolvers();
        children.push({ signal, resolve });
        return promise;
      }
    });
  await ui.openDocument(project(demoContracts[0]));
  await ui.nodes.get('detail-tab-termos').fire('click');
  const [, toolbar, list, status, pager] = ui.nodes.get('detail-panel-termos').children,
    firstCard = list.children[0],
    firstLoad = firstCard.children[2].fire('click');
  assert(await until(() => children.length === 1));
  await paginationButton(pager, 'next').fire('click');
  assert.equal(status.textContent, 'Falha temporária na listagem.');
  assert.equal(children[0].signal.aborted, false);

  failPage = false;
  await toolbar.children[0].fire('click');
  assert.deepEqual(
    ui.relatedRequests.filter(request => request.resource === 'termos').map(request => request.page),
    [1, 2, 2]
  );
  assert.equal(paginationButton(pager, 2).getAttribute('aria-current'), 'page');
  const secondCard = list.children[0];
  assert.notEqual(secondCard, firstCard);
  assert.equal(children[0].signal.aborted, true);
  children[0].resolve({ files: [{ titulo: 'Resposta da primeira página' }] });
  await firstLoad;
  assert.equal(secondCard.children[3].hidden, true);
  assert(!ui.all.some(node => node.textContent === 'Resposta da primeira página'));

  const secondLoad = secondCard.children[2].fire('click');
  assert(await until(() => children.length === 2));
  ui.nodes.get('details-dialog').close();
  assert.equal(children[1].signal.aborted, true);
  children[1].resolve({ files: [{ titulo: 'Resposta após fechar os detalhes' }] });
  await secondLoad;
  assert(!ui.all.some(node => node.textContent === 'Resposta após fechar os detalhes'));
});

test('CONTRACTS-UI-06: HTTP 404 de empenhos e instrumentos de cobrança exibe abas vazias sem erro', async () => {
  const ui = await interfaceFixture({
    itemFetcher: (url, init) =>
      /\/contratos\/\d+\/\d+\/(empenhos|instrumentocobranca)(?:\?|$)/.test(url)
        ? Promise.resolve(new Response(null, { status: 404 }))
        : demoFetch(url, init)
  });
  await ui.openDocument(project(demoContracts[0]));
  for (const [resource, title] of [
    ['empenhos', 'Empenhos'],
    ['instrumentocobranca', 'Instrumentos de cobrança']
  ]) {
    const tab = ui.nodes.get(`detail-tab-${resource}`),
      panel = ui.nodes.get(`detail-panel-${resource}`);
    assert.equal(tab.textContent, `${title} (0)`);
    assert.equal(tab.dataset.state, 'loaded');
    assert.equal(panel.children[1].children[0].hidden, true);
    assert.match(panel.children[3].textContent, /^0 registros/);
    assert.equal(panel.children[2].children[0].textContent, `Nenhum registro em ${title}.`);
    assert.equal(panel.children[4].hidden, true);
    await tab.fire('click');
    assert.equal(panel.hidden, false);
  }
  assert.equal(ui.nodes.get('detail-tab-termos').dataset.state, 'loaded');
  assert.equal(ui.nodes.get('detail-tab-arquivos').textContent, 'Arquivos (12)');
  assert.equal(ui.nodes.get('detail-tab-historico').textContent, 'Histórico (12)');
  assert.equal(ui.relatedRequests.length, 5);
});

test('CONTRACTS-UI-07: emenda parlamentar booleana carrega os detalhes e exibe Não ou Sim', async () => {
  for (const [value, label] of [
    [false, 'Não'],
    [true, 'Sim']
  ]) {
    const ui = await interfaceFixture({
      itemFetcher: async (url, init) => {
        const response = await demoFetch(url, init);
        return new URL(url).pathname === '/api/pncp/v1/orgaos/00000000000000/contratos/2026/1'
          ? Response.json({ ...(await response.json()), emendaParlamentar: value })
          : response;
      }
    });
    await ui.openDocument(project(demoContracts[0]));
    const panel = ui.nodes.get('detail-panel-detalhes'),
      field = panel.children[0].children.find(f => f.children[0].textContent === 'Emenda parlamentar');
    assert(field);
    assert.equal(field.children[1].textContent, label);
    assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'loaded');
    assert.equal(panel.children[2].hidden, true);
    assert.equal(ui.documentRequests.length, 1);
    assert.equal(ui.relatedRequests.length, 5);
  }
});

test('O histórico permite investigar além da última página cheia e conserva eventos se a consulta falhar', async () => {
  for (const extra of [0, 1]) {
    let fail = true;
    const ui = await interfaceFixture({
      itemFetcher: (url, init) => {
        const u = new URL(url);
        if (u.pathname.endsWith('/contratos/2026/1/historico/quantidade')) return Response.json(10);
        if (!u.pathname.endsWith('/contratos/2026/1/historico')) return demoFetch(url, init);
        const page = Number(u.searchParams.get('pagina'));
        if (page === 2 && fail) return new Response(null, { status: 500 });
        return Response.json(
          Array.from({ length: page === 1 ? 10 : extra }, (_, i) => ({ tipoLogManutencaoNome: `Evento ${i + 1}` }))
        );
      }
    });
    await ui.openDocument(project(demoContracts[0]));
    const tab = ui.nodes.get('detail-tab-historico'),
      panel = ui.nodes.get('detail-panel-historico'),
      [, toolbar, list, status, pager] = panel.children,
      [retry] = toolbar.children;
    await tab.fire('click');
    assert.equal(tab.textContent, 'Histórico (10)');
    assert.equal(pager.hidden, false);
    assert.equal(paginationButton(pager, 'next').disabled, false);
    await paginationButton(pager, 'next').fire('click');
    assert.equal(list.children.length, 10);
    assert.match(status.textContent, /HTTP 500/);
    assert.equal(retry.hidden, false);
    fail = false;
    await retry.fire('click');
    assert.equal(ui.relatedRequests.at(-1).pagination_mode, 'until_empty');
    if (extra) {
      assert.equal(list.children.length, 1);
      assert.equal(tab.textContent, 'Histórico (?)');
      assert.equal(pager.children[1].textContent, 'Página 2');
    } else {
      assert.equal(list.children.length, 10);
      assert.equal(tab.textContent, 'Histórico (10)');
      assert.equal(paginationButton(pager, 'next').disabled, true);
      assert.match(status.textContent, /Nenhum evento após esta página/);
    }
  }
});

test('CONTRACTS-UI-08: histórico com total desconhecido preserva navegação manual e para somente na página vazia', async () => {
  let counts = 0;
  const ui = await interfaceFixture({
    itemFetcher: (url, init) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/contratos/2026/1/historico/quantidade')) {
        counts++;
        return Response.json(1);
      }
      if (u.pathname.endsWith('/contratos/2026/1/historico'))
        return Response.json(
          Array.from({ length: [2, 1, 0][Number(u.searchParams.get('pagina')) - 1] }, (_, i) => ({
            tipoLogManutencaoNome: `Evento ${i + 1}`
          }))
        );
      return demoFetch(url, init);
    }
  });
  await ui.openDocument(project(demoContracts[0]));
  await ui.nodes.get('detail-tab-historico').fire('click');
  const tab = ui.nodes.get('detail-tab-historico'),
    panel = ui.nodes.get('detail-panel-historico'),
    pager = panel.children[4];
  assert.equal(pager.children.length, 3);
  assert.equal(paginationButton(pager, 'first'), undefined);
  assert.equal(paginationButton(pager, 'last'), undefined);
  assert.equal(paginationButton(pager, 1), undefined);
  assert.equal(tab.textContent, 'Histórico (?)');
  assert.equal(tab.dataset.state, 'loaded');
  assert.equal(panel.children[0].textContent, 'Histórico (?)');
  assert.equal(panel.children[1].children[0].hidden, true);
  assert.match(panel.children[3].textContent, /Quantidade desconhecida/);
  assert.equal(panel.children[2].children.length, 2);
  assert.equal(pager.hidden, false);
  assert.equal(pager.children[1].textContent, 'Página 1');
  assert.equal(pager.children[0].disabled, true);
  assert.equal(pager.children[2].disabled, false);
  await pager.children[2].fire('click');
  assert.equal(pager.children[1].textContent, 'Página 2');
  assert.equal(panel.children[2].children.length, 1);
  assert.equal(pager.children[2].disabled, false);
  assert.equal(tab.textContent, 'Histórico (?)');
  assert.equal(ui.relatedRequests.at(-1).pagination_mode, 'until_empty');
  await pager.children[2].fire('click');
  assert.equal(pager.children[1].textContent, 'Página 3');
  assert.equal(pager.children[2].disabled, true);
  assert.equal(pager.children[0].disabled, false);
  assert.equal(pager.hidden, false);
  assert.match(panel.children[2].children[0].textContent, /Nenhum registro/);
  assert.match(panel.children[3].textContent, /Fim do histórico/);
  assert.equal(counts, 1);
  await pager.children[0].fire('click');
  assert.equal(pager.children[1].textContent, 'Página 2');
  assert.equal(panel.children[2].children.length, 1);
  assert.equal(pager.children[2].disabled, false);
  await ui.openDocument(project(demoContracts[1]));
  assert.equal(ui.nodes.get('detail-tab-historico').textContent, 'Histórico (12)');
  assert.equal(ui.relatedRequests.at(-1).pagination_mode, undefined);
});

test('DOCUMENTS-UI-01: falha de detalhes conserva a busca, permite tentar novamente e não impede as listas', async () => {
  let failed = true;
  const ui = await interfaceFixture({
    documentHandler: async (url, options, core) => {
      if (failed) return { error: { message: 'Falha de detalhes.' } };
      return await core.documentDetails(project(demoAtas[0])._document, options.signal);
    }
  });
  await ui.openDocument(project(demoAtas[0]));
  const panel = ui.nodes.get('detail-panel-detalhes');
  assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'error');
  // UF e Município aparecem juntos como Localidade da Unidade.
  assert.equal(panel.children[0].children.length, 12);
  assert.match(panel.children[1].textContent, /Falha de detalhes/);
  assert.equal(panel.children[2].hidden, false);
  assert.equal(ui.relatedRequests.length, 4);
  assert.equal(ui.nodes.get('detail-tab-arquivos').dataset.state, 'loaded');
  failed = false;
  await panel.children[2].fire('click');
  assert.equal(ui.nodes.get('detail-tab-detalhes').textContent, 'Detalhes (19)');
  assert.equal(ui.documentRequests.length, 2);
  assert.equal(ui.relatedRequests.length, 4);
});

test('DOCUMENTS-UI-02: fechar ou trocar o documento cancela detalhes pendentes e ignora respostas antigas', async () => {
  let finish, signal;
  const ui = await interfaceFixture({
    documentHandler: (payload, options, core) => {
      if (payload.document.type === 'ata') {
        signal = options.signal;
        return new Promise(resolve => {
          finish = () => resolve({ fields: [{ title: 'Registro antigo', value: 'Antigo' }], objeto: 'Objeto antigo' });
        });
      }
      return core.documentDetails(payload.document, options.signal);
    }
  });
  const opening = ui.openDocument(project(demoAtas[0]));
  await settle();
  assert(signal);
  ui.nodes.get('details-dialog').close();
  assert.equal(signal.aborted, true);
  await ui.openDocument(project(demoContracts[0]));
  finish();
  await opening;
  assert.equal(ui.nodes.get('details-kind').textContent, demoContracts[0].title);
  assert(!ui.all.some(n => n.textContent === 'Registro antigo'));
  assert.equal(ui.itemRequests.length, 0);
});

test('DOCUMENTS-UI-03: ausência de identificadores originais preserva campos da busca sem fazer consultas', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project({ ...demoAtas[0], numero_sequencial_compra_ata: null }));
  assert.equal(ui.documentRequests.length, 0);
  assert.equal(ui.relatedRequests.length, 0);
  assert.equal(ui.itemRequests.length, 0);
  assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'unavailable');
  assert.equal(ui.nodes.get('detail-panel-detalhes').children[0].children.length, 12);
  for (const name of ['partesenvolvidas', 'contratos', 'arquivos', 'historico'])
    assert.equal(ui.nodes.get(`detail-tab-${name}`).dataset.state, 'unavailable');
});

test('CONTRACTS-UI-09: o fallback de contrato preserva máscara do CPF/CNPJ e link do Controle PNCP', async () => {
  const ui = await interfaceFixture({
    documentHandler: async () => {
      throw new Error('Detalhes indisponíveis.');
    }
  });
  await ui.openDocument(project(demoContracts[0]));
  const fields = ui.nodes.get('detail-panel-detalhes').children[0].children,
    byLabel = label => fields.find(field => field.children[0].textContent === label);
  assert.equal(byLabel('CPF/CNPJ do fornecedor').children[1].textContent, '01.234.567/0001-89');
  const control = byLabel('Controle PNCP').children[1].children[0];
  assert.equal(control.tagName, 'a');
  assert.match(control.href, /\/app\/contratos\//);
});

test('DOCUMENTS-UI-04: falha em arquivos de termo fica visível e uma nova tentativa consulta somente esse registro', async () => {
  let failed = true;
  const ui = await interfaceFixture({
    itemFetcher: url =>
      url.includes('/termos/1/arquivos') && failed
        ? Promise.resolve(new Response(null, { status: 503 }))
        : demoFetch(url)
  });
  await ui.openDocument(project(demoContracts[0]));
  const card = ui.nodes.get('detail-panel-termos').children[2].children[0],
    button = card.children[2],
    extra = card.children[3];
  await button.fire('click');
  assert.equal(extra.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.match(extra.children[0].textContent, /PNCP/);
  assert.equal(button.textContent, 'Tentar novamente');
  failed = false;
  await button.fire('click');
  assert.equal(extra.hidden, false);
  assert.equal(extra.children.length, 2);
  assert.equal(button.textContent, 'Arquivos do termo');
  assert.equal(button.getAttribute('aria-controls'), extra.id);
  assert.equal(ui.childRequests.length, 2);
  assert.equal(ui.relatedRequests.length, 5);
});
test('DETAIL-LINK-UI-01: links diretos dos três tipos restauram documento e aba mesmo com busca vazia', async () => {
  for (const [type, path, tab] of [
    ['edital', 'edital/00000000000000/2026/1', 'itens'],
    ['ata', 'ata/00000000000000/2026/3/3', 'partesenvolvidas'],
    ['contrato', 'contrato/00000000000000/2026/1', 'historico']
  ]) {
    const ui = await interfaceFixture({
      href:
        'https://example.test/contratos-web/?demo=1&utm_source=teste&detalhe=' + path + '&aba=' + tab + '#resultados',
      queryHandler: async (input, options, core) => ({
        ...(await core.execute(input, options.signal)),
        data: [],
        total: 0,
        last_page: 1,
        last_row: 0
      })
    });
    assert.equal(ui.state().document_type, type);
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.nodes.get('details-dialog').open, true);
    assert.equal(ui.nodes.get('detail-tab-' + tab).getAttribute('aria-selected'), 'true');
    assert.equal(ui.documentRequests.length, 1);
    assert.equal(ui.documentRequests[0].document.type, type);
    assert.equal(ui.relatedRequests.length, type === 'contrato' ? 5 : 4);
    assert.equal(ui.itemRequests.length, type === 'edital' ? 1 : 0);
    assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'loaded');
    assert(!ui.nodes.get('details-kind').textContent.includes('00000000000000'));
    const url = new URL(ui.browser.href());
    assert.equal(url.searchParams.get('detalhe'), path);
    assert.equal(url.searchParams.get('aba'), tab);
    assert.equal(url.searchParams.get('tipos_documento'), type);
    assert.equal(url.searchParams.get('utm_source'), 'teste');
    assert.equal(url.hash, '#resultados');
    assert.equal(ui.browser.entries.length, 1);
  }
});

test('DETAIL-LINK-UI-02: abrir, trocar abas e fechar sincroniza parâmetros sem repetir a busca no histórico', async () => {
  const ui = await interfaceFixture({ href: 'https://example.test/contratos-web/?demo=1&ufs=DF#resultados' }),
    search = ui.browser.href();
  await ui.openDocument(project(demoDocuments[0]));
  const opened = ui.browser.href();
  assert.equal(new URL(opened).searchParams.get('aba'), 'detalhes');
  await ui.nodes.get('detail-tab-arquivos').fire('click');
  const files = ui.browser.href();
  await ui.nodes.get('detail-tab-arquivos').fire('keydown', { key: 'End' });
  assert.equal(new URL(ui.browser.href()).searchParams.get('aba'), 'historico');
  const requests = ui.requests.length,
    items = ui.itemRequests.length,
    related = ui.relatedRequests.length,
    length = ui.browser.entries.length;
  await ui.browser.back();
  assert.equal(ui.browser.href(), files);
  assert.equal(ui.nodes.get('detail-tab-arquivos').getAttribute('aria-selected'), 'true');
  await ui.browser.back();
  assert.equal(ui.browser.href(), opened);
  assert.equal(ui.nodes.get('detail-tab-detalhes').getAttribute('aria-selected'), 'true');
  await ui.browser.back();
  assert.equal(ui.browser.href(), search);
  assert.equal(ui.nodes.get('details-dialog').open, false);
  assert.equal(ui.requests.length, requests);
  assert.equal(ui.itemRequests.length, items);
  assert.equal(ui.relatedRequests.length, related);
  await ui.browser.forward();
  assert.equal(ui.browser.href(), opened);
  assert.equal(ui.nodes.get('details-dialog').open, true);
  await ui.browser.forward();
  assert.equal(ui.browser.href(), files);
  assert.equal(ui.nodes.get('detail-tab-arquivos').getAttribute('aria-selected'), 'true');
  assert.equal(ui.browser.entries.length, length);
  assert.equal(ui.requests.length, requests);
  ui.nodes.get('details-dialog').close();
  const closed = new URL(ui.browser.href());
  assert.equal(closed.searchParams.has('detalhe'), false);
  assert.equal(closed.searchParams.has('aba'), false);
  assert.equal(closed.searchParams.get('ufs'), 'DF');
  assert.equal(closed.hash, '#resultados');
  await ui.browser.back();
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(ui.nodes.get('detail-tab-arquivos').getAttribute('aria-selected'), 'true');
});

test('Identidade conflitante exibe dados indexados sem links ou consultas de detalhes', async () => {
  const conflict = document(2, {
    title: 'Edital com identidade conflitante',
    numero_controle_pncp: '00000000000000-1-000001/2026',
    item_url: '/compras/00000000000000/2026/2',
    usuario_nome: 'Fonte testada',
    link_sistema_origem: 'https://example.test/edital/1'
  });
  const source = service([document(3), conflict]),
    ui = await interfaceFixture({
      queryHandler: (input, { signal }) => source.service.execute(input, signal),
      documentHandler: () => {
        throw new Error('Detalhe indisponível');
      }
    });
  assert.equal(ui.nodes.get('notice').className, 'notice warning');
  assert.match(ui.nodes.get('notice-message').textContent, /identificadores conflitantes/);
  const [, row] = ui.rows();
  const href = ui.browser.href();
  for (const displayed of [row, { ...row, _raw: undefined }]) {
    await ui.openDocument(displayed);
    assert.equal(ui.nodes.get('details-dialog').open, true);
    const [grid] = ui.nodes.get('detail-panel-detalhes').children;
    assert(grid.children.every(field => field.children[1].children.length === 0));
    assert.equal(ui.browser.href(), href);
    assert.deepEqual(ui.documentRequests, []);
    assert.deepEqual(ui.relatedRequests, []);
    assert.deepEqual(ui.itemRequests, []);
    ui.nodes.get('details-dialog').close();
  }
  const directUrl = new URL(href);
  directUrl.searchParams.set('detalhe', 'edital/00000000000000/2026/1');
  await ui.browser.visit(directUrl.href);
  assert.equal(ui.documentRequests.length, 1);
  assert.match(ui.nodes.get('detail-panel-detalhes').children[1].textContent, /Detalhe indisponível/);
  assert.notEqual(ui.nodes.get('details-kind').textContent, conflict.title);
});

test('DETAIL-LINK-UI-03: nova busca fecha detalhes e não transporta o documento para os próximos critérios', async () => {
  const ui = await interfaceFixture();
  await ui.openDocument(project(demoDocuments[0]));
  await ui.nodes.get('detail-tab-itens').fire('click');
  ui.nodes.get('document-type').value = 'contrato';
  await ui.nodes.get('document-type').fire('change');
  assert.equal(ui.nodes.get('details-dialog').open, false);
  const url = new URL(ui.browser.href());
  assert.equal(url.searchParams.has('detalhe'), false);
  assert.equal(url.searchParams.has('aba'), false);
  assert.equal(ui.state().document_type, 'contrato');
  await ui.browser.back();
  assert.equal(ui.state().document_type, 'edital');
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(ui.nodes.get('detail-tab-itens').getAttribute('aria-selected'), 'true');
});

test('DETAIL-LINK-UI-04: link inválido não consulta detalhes e pode ser corrigido ao limpar os critérios', async () => {
  for (const parameters of [
    'aba=itens',
    'detalhe=edital/123/2026/1',
    'detalhe=contrato/00000000000000/2026/1&aba=itens',
    'detalhe=ata/00000000000000/2026/1'
  ]) {
    const ui = await interfaceFixture({ href: 'https://example.test/?' + parameters });
    assert.equal(ui.requests.length, 0);
    assert.equal(ui.documentRequests.length, 0);
    assert.equal(ui.nodes.get('details-dialog').open, false);
    assert.match(ui.nodes.get('notice-message').textContent, /Parâmetros inválidos na URL/);
    await ui.nodes.get('clear-button').fire('click');
    assert.equal(ui.requests.length, 1);
    assert.equal(new URL(ui.browser.href()).searchParams.has('detalhe'), false);
    assert.equal(new URL(ui.browser.href()).searchParams.has('aba'), false);
  }
});

test('DETAIL-LINK-UI-05: falha da busca não impede carregar o documento identificado no link', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?detalhe=contrato/00000000000000/2026/1&aba=arquivos',
    queryHandler: () => Promise.reject(new Error('Pesquisa indisponível'))
  });
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'loaded');
  assert.equal(ui.nodes.get('detail-tab-arquivos').textContent, 'Arquivos (12)');
  assert.match(ui.nodes.get('notice-message').textContent, /Pesquisa indisponível/);
});

test('DETAIL-LINK-UI-06: navegar para outro documento cancela a carga antiga e ignora sua resposta', async () => {
  let finish, signal;
  const ui = await interfaceFixture({
    deferTableReady: true,
    href: 'https://example.test/?detalhe=contrato/00000000000000/2026/1&aba=arquivos',
    documentHandler: (payload, options, core) => {
      if (payload.document.type === 'contrato') {
        signal = options.signal;
        return new Promise(resolve => {
          finish = () =>
            resolve({
              fields: [{ title: 'Antigo', value: 'Antigo' }],
              objeto: 'Objeto antigo',
              titulo: 'Título antigo'
            });
        });
      }
      return core.documentDetails(payload.document, options.signal);
    }
  });
  const opening = ui.startTable();
  await settle();
  assert.equal(ui.nodes.get('details-dialog').open, true);
  await ui.browser.visit('https://example.test/?detalhe=ata/00000000000000/2026/3/3&aba=historico');
  assert.equal(signal.aborted, true);
  const title = ui.nodes.get('details-kind').textContent;
  finish();
  await opening;
  assert.equal(ui.nodes.get('details-kind').textContent, title);
  assert.equal(ui.nodes.get('detail-tab-historico').getAttribute('aria-selected'), 'true');
  assert.equal(new URL(ui.browser.href()).searchParams.get('detalhe'), 'ata/00000000000000/2026/3/3');
});

test('DETAIL-LINK-UI-07: fechar durante a carga remove a seleção e impede reabertura por resposta atrasada', async () => {
  let finish, signal;
  const ui = await interfaceFixture({
    deferTableReady: true,
    href: 'https://example.test/?detalhe=contrato/00000000000000/2026/1',
    documentHandler: (payload, options) => {
      signal = options.signal;
      return new Promise(resolve => {
        finish = () => resolve({ fields: [], objeto: 'Antigo', titulo: 'Antigo' });
      });
    }
  });
  const opening = ui.startTable();
  await settle();
  ui.nodes.get('details-dialog').close();
  assert.equal(signal.aborted, true);
  assert.equal(new URL(ui.browser.href()).searchParams.has('detalhe'), false);
  finish();
  await opening;
  assert.equal(ui.nodes.get('details-dialog').open, false);
  assert.equal(new URL(ui.browser.href()).searchParams.has('detalhe'), false);
});
test('DETAIL-LINK-UI-08: falha dos detalhes nativos usa os dados da busca no link direto', async () => {
  const ui = await interfaceFixture({
    href: 'https://example.test/?demo=1&ufs=GO&detalhe=edital/00000000000000/2026/1',
    queryHandler: async (input, options, core) =>
      input.q
        ? { data: [project(demoDocuments[0])], total: 1, page: 1, size: 10, last_page: 1, last_row: 1 }
        : core.execute(input, options.signal),
    documentHandler: () =>
      Promise.reject(Object.assign(new Error('PNCP retornou HTTP 404.'), { code: 'PNCP_HTTP_ERROR' }))
  });
  assert.equal(ui.documentRequests.length, 1);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].q, '00000000000000-1-000001/2026');
  assert.equal(ui.nodes.get('details-dialog').open, true);
  assert.equal(ui.nodes.get('details-kind').textContent, 'Edital de demonstração nº 1/2026');
  const object = ui.all.find(node => node.className === 'detail-object');
  assert.match(object.textContent, /firewall/i);
  assert.equal(ui.nodes.get('detail-tab-detalhes').dataset.state, 'loaded');
  assert.match(ui.nodes.get('detail-tab-detalhes').textContent, /Detalhes \(\d+\)/);
  assert(ui.all.some(node => node.className === 'items-status' && /dados da busca/.test(node.textContent)));
});

test('TABLE-STATE-01: falha de outra página preserva linhas e página confirmadas na view', async () => {
  let failed = false;
  const ui = await interfaceFixture({
    queryHandler: (input, options, core) =>
      failed ? Promise.reject(new Error('Fonte indisponível')) : core.execute(input, options.signal)
  });
  const confirmed = ui.renderedPage();
  failed = true;
  await assert.rejects(ui.request({ page: 2 }), /Fonte indisponível/);
  assert.deepEqual(ui.renderedPage(), confirmed);
  assert.equal(ui.state().page, 2);
  assert.equal(ui.nodes.get('table-loader').hidden, true);
  assert.equal(ui.nodes.get('results-table').inert, false);
});

test('TABLE-STATE-02: após falha de novos critérios, repetir usa a busca falha e paginar usa a tabela confirmada', async () => {
  const source = service(Array.from({ length: 164 }, (_, i) => document(i + 1))),
    ui = await interfaceFixture({
      href: 'https://example.test/?q=busca+A',
      queryHandler: (input, { signal }) => {
        if (input.q === 'busca B') throw new Error('Fonte indisponível');
        return source.service.execute(input, signal);
      }
    });
  const confirmed = ui.renderedPage();
  ui.nodes.get('search').value = 'busca B';
  await ui.nodes.get('search-form').fire('submit');
  assert.deepEqual(ui.renderedPage(), confirmed);
  const retry = ui.nodes.get('retry-button');
  assert.equal(retry.hidden, false);
  await retry.fire('click');
  assert.deepEqual(
    ui.requests.slice(1).map(({ q, page }) => [q, page]),
    [
      ['busca B', 1],
      ['busca B', 1]
    ]
  );
  await ui.pageChange(2);
  assert.equal(ui.requests.at(-1).q, 'busca A');
  assert.equal(ui.requests.at(-1).page, 2);
  assert.equal(ui.renderedPage().page, 2);
  assert.equal(ui.nodes.get('search').value, 'busca A');
  assert.equal(retry.hidden, true);
  const params = new URL(ui.browser.href()).searchParams;
  assert.equal(params.get('q'), 'busca A');
  assert.equal(params.get('pagina'), '2');
});

test('Atualizar invalida páginas em cache da mesma busca quando o total muda', async () => {
  const docs = Array.from({ length: 201 }, (_, i) => document(i + 1));
  let source = service(docs);
  const ui = await interfaceFixture({ queryHandler: (input, { signal }) => source.service.execute(input, signal) });
  await ui.pageChange(2);
  await ui.pageChange(1);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.nodes.get('result-title').textContent, '201 editais');
  source = service(docs.slice(0, 101));
  await ui.nodes.get('refresh-button').fire('click');
  assert.equal(ui.nodes.get('result-title').textContent, '101 editais');
  await ui.pageChange(2);
  assert.equal(ui.requests.length, 4);
  assert.equal(ui.rows().length, 1);
  assert.equal(ui.nodes.get('result-title').textContent, '101 editais');
});

test('Voltar e Avançar não restauram páginas após o PNCP confirmar que o intervalo diminuiu', async () => {
  const docs = Array.from({ length: 201 }, (_, i) => document(i + 1));
  let source = service(docs);
  const ui = await interfaceFixture({ queryHandler: (input, { signal }) => source.service.execute(input, signal) });
  await ui.pageChange(2);
  source = service(docs.slice(0, 80));
  await ui.nodes.get('refresh-button').fire('click');
  const retry = ui.nodes.get('retry-button');
  assert.equal(retry.textContent, 'Ir para a página 1');
  await ui.browser.back();
  assert.equal(ui.nodes.get('result-title').textContent, '80 editais');
  await ui.browser.forward();
  assert.deepEqual(
    ui.requests.map(query => query.page),
    [1, 2, 2, 1, 2]
  );
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, 'Ir para a página 1');
  assert.equal(ui.renderedPage().page, 1);
});

test('CACHE-UI-02: página em cache preserva detalhes indexados de editais com ou sem identidade conflitante', async () => {
  const source = service([
    document(1, { informacao_complementar: 'Condições da contratação', usuario_nome: 'Fonte regular' }),
    document(2, {
      informacao_complementar: 'Condições do edital com conflito',
      valor_global: 'não informado',
      usuario_nome: 'Fonte com conflito',
      link_sistema_origem: 'https://example.test/edital/2',
      numero_controle_pncp: '00000000000000-1-000001/2026'
    }),
    ...Array.from({ length: 99 }, (_, i) => document(i + 3))
  ]);
  const ui = await interfaceFixture({
    queryHandler: (input, { signal }) => source.service.execute(input, signal)
  });
  const inspect = async () => {
    const rows = ui.rows().slice(0, 2);
    assert.equal(rows[1]._identity_conflict, true);
    const snapshots = [];
    for (const row of rows) {
      await ui.openDocument(row);
      const [grid] = ui.nodes.get('detail-panel-detalhes').children;
      if (row._identity_conflict) assert(grid.children.every(field => field.children[1].children.length === 0));
      snapshots.push(grid.children.map(({ children: [label, value] }) => [label.textContent, value.textContent]));
      ui.nodes.get('details-dialog').close();
    }
    return snapshots;
  };
  const original = await inspect();
  assert(
    original[0].some(([label, value]) => label === 'Informações complementares' && value === 'Condições da contratação')
  );
  assert(
    original[1].some(
      ([label, value]) => label === 'Informações complementares' && value === 'Condições do edital com conflito'
    )
  );
  await ui.pageChange(2);
  await ui.pageChange(1);
  assert(ui.rows().every(row => !Object.hasOwn(row, '_raw')));
  assert.deepEqual(await inspect(), original);
  assert.deepEqual(
    ui.requests.map(query => query.page),
    [1, 2]
  );
  assert.deepEqual(ui.documentRequests, []);
});

test('CACHE-UI-01: revisitar uma página em cache não repete a consulta', async () => {
  const ui = await interfaceFixture();
  const first = ui.requests.length;
  await ui.pageChange(2);
  const second = ui.requests.length;
  assert.equal(second, first + 1);
  await ui.pageChange(1);
  assert.equal(ui.requests.length, second);
  assert.equal(ui.state().page, 1);
});

test('CACHE-UI-03: atualizar invalida as outras páginas mesmo com o mesmo total', async () => {
  let shift = 0;
  const ui = await interfaceFixture({
    queryHandler: async ({ page, size }) => {
      const start = (page - 1) * size;
      return {
        data: Array.from({ length: Math.min(size, 201 - start) }, (_, i) => project(document(start + i + 1 - shift))),
        total: 201,
        page,
        size,
        last_page: 3,
        last_row: 201,
        warnings: []
      };
    }
  });
  await ui.pageChange(2);
  await ui.pageChange(1);
  shift = 1;
  await ui.nodes.get('refresh-button').fire('click');
  const last = ui.rows().at(-1).id;
  await ui.pageChange(2);
  assert.equal(last, '99');
  assert.equal(ui.rows()[0].id, '100');
  assert.equal(ui.requests.length, 4);
});

test('FILTER-LABELS-UI: a linha da busca resolve o nome enquanto a consulta auxiliar está pendente', async () => {
  let release;
  const delayed = new Promise(resolve => {
    release = resolve;
  });
  const ui = await interfaceFixture({
    deferTableReady: true,
    href: 'https://example.test/?orgaos=90939&q=software',
    domainHandler: async () => ({ filters: { ufs: [] } }),
    queryHandler: async query => {
      if (!query.q) {
        await delayed;
        throw new Error('Consulta auxiliar indisponível');
      }
      const row = { ...project(document(1)), orgao_id: '90939', orgao_nome: 'Órgão presente na busca' };
      return { data: [row], total: 1, page: 1, size: query.size, last_page: 1, last_row: 1, warnings: [] };
    }
  });
  try {
    assert(await until(() => ui.requests.some(query => !query.q)));
    await ui.startTable();
    assert.match(ui.nodes.get('native-chips').children[0].textContent, /Órgão presente na busca/);
  } finally {
    release();
  }
  await settle();
  assert.match(ui.nodes.get('native-chips').children[0].textContent, /Órgão presente na busca/);
});

test('FILTER-LABELS-UI: nomes da página aparecem antes da consulta auxiliar de outro ID', async () => {
  const domains = Promise.withResolvers(),
    auxiliary = Promise.withResolvers();
  const ui = await interfaceFixture({
    waitOptions: false,
    href: 'https://example.test/?orgaos=100|200&q=software',
    domainHandler: () => domains.promise,
    queryHandler: async query => {
      if (!query.q) return auxiliary.promise;
      const row = { ...project(document(1)), orgao_id: '200', orgao_nome: 'Órgão da página' };
      return { data: [row], total: 1, page: 1, size: query.size, last_page: 1, last_row: 1, warnings: [] };
    }
  });
  try {
    assert(await until(() => ui.requests.some(query => !query.q && query.pncp_filters.orgaos[0] === '100')));
    assert.equal(ui.nodes.get('native-chips').children[0].textContent, 'Órgão: 100, Órgão da página');
  } finally {
    auxiliary.resolve({ data: [] });
    domains.resolve({ filters: { ufs: [] } });
  }
});

test('COLUMNS-UI-01: visibilidade das colunas é persistida por tipo documental', async () => {
  const storage = memoryStorage(),
    ui = await interfaceFixture({ storage });
  const label = ui.nodes.get('column-list').children.find(node => node.children?.[1] === 'Objeto');
  assert(label);
  label.children[0].checked = false;
  await label.children[0].fire('change');
  assert.equal(ui.tableColumns().find(column => column.field === 'objeto_compra').visible, false);
  const restored = await interfaceFixture({ storage });
  assert.equal(restored.tableColumns().find(column => column.field === 'objeto_compra').visible, false);
});

test('COLUMNS-UI-02: configuração inválida não impede iniciar a pesquisa nem trocar o tipo documental', async () => {
  for (const invalid of [
    { order: [], visible: null, width: {} },
    { order: [], visible: {}, width: null },
    { order: [5], visible: {}, width: {} },
    { order: [], visible: { titulo: 'false' }, width: {} },
    { order: [], visible: {}, width: { titulo: -1 } }
  ]) {
    const storage = memoryStorage();
    for (const type of ['edital', 'ata', 'contrato'])
      storage.setItem('contratos-web:columns:v1:' + type, JSON.stringify(invalid));
    storage.setItem('preferencia-do-usuario', 'preservar');
    const ui = await interfaceFixture({ storage });
    assert.equal(ui.nodes.get('startup-error').hidden, true);
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.tableColumns().find(column => column.field === 'titulo').visible, true);
    for (const type of ['ata', 'contrato']) {
      ui.nodes.get('document-type').value = type;
      await ui.nodes.get('document-type').fire('change');
      assert.equal(ui.tableColumns().find(column => column.field === 'titulo').visible, true);
    }
    assert.equal(storage.getItem('preferencia-do-usuario'), 'preservar');
  }
});

test('DRAFT-FILTERS-UI-01: contador de ativos e limpeza do rascunho', async () => {
  const ui = await interfaceFixture();
  assert.equal(ui.nodes.has('draft-search'), false);
  assert.equal(ui.nodes.has('draft-status'), false);
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.focusedField(), 'filter-search');
  assert.equal(ui.nodes.get('filter-active-count').hidden, true);
  assert.equal(ui.nodes.get('clear-draft-filters').disabled, true);
  await ui.setFilter('srp', false);
  assert.equal(ui.nodes.get('filter-active-count').textContent, '1');
  assert.equal(ui.nodes.get('filter-active-count').hidden, false);
  assert.equal(ui.nodes.get('filter-active-count').getAttribute('aria-label'), '1 filtro ativo');
  assert.equal(ui.nodes.get('clear-draft-filters').disabled, false);
  await ui.nodes.get('clear-draft-filters').fire('click');
  assert.deepEqual(ui.draft().pncp_filters, {});
  assert.equal(ui.nodes.get('filter-active-count').hidden, true);
  assert.equal(ui.nodes.get('clear-draft-filters').disabled, true);
});

test('DRAFT-FILTERS-UI-02: limpar o modal preserva texto e status do cabeçalho', async () => {
  const ui = await interfaceFixture();
  ui.nodes.get('search').value = 'Oracle';
  ui.nodes.get('status').value = 'recebendo_proposta';
  await ui.nodes.get('status').fire('change');
  await ui.nodes.get('filters-button').fire('click');
  assert.equal(ui.nodes.get('filter-active-count').hidden, true);
  await ui.setFilter('srp', false);
  assert.equal(ui.nodes.get('filter-active-count').textContent, '1');
  await ui.nodes.get('clear-draft-filters').fire('click');
  assert.deepEqual(ui.draft().pncp_filters, {});
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.state().q, 'Oracle');
  assert.equal(ui.state().status, 'recebendo_proposta');
});

test('NOTICE-UI-01: fecha o aviso e o reexibe em uma nova mensagem', async () => {
  const ui = await interfaceFixture(),
    cancelExport = ui.nodes.get('cancel-export-button');
  await cancelExport.fire('click');
  assert.equal(ui.nodes.get('notice').hidden, false);
  await ui.nodes.get('notice-close').fire('click');
  assert.equal(ui.nodes.get('notice').hidden, true);
  assert.equal(ui.nodes.get('notice-message').textContent, '');
  await cancelExport.fire('click');
  assert.equal(ui.nodes.get('notice').hidden, false);
  assert.equal(ui.nodes.get('notice-message').textContent, 'Exportação cancelada.');
});

test('EXPORT-PAGE-UI-01: exporta somente a página atual sem alterar o CSV completo', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('search-form').fire('submit');
  const completed = ui.state();
  assert.equal(ui.nodes.get('export-page-button').disabled, false);
  await ui.nodes.get('export-page-button').fire('click');
  assert.equal(ui.exportRequests.length, 1);
  assert.deepEqual(ui.exportRequests[0], { query: { ...completed, page: 1 }, scope: 'page' });
  assert.equal(ui.downloads.length, 1);
});

test('EXPORT-CLEANUP-UI-01: libera a URL do CSV somente após o prazo de limpeza', async t => {
  const revoked = [],
    revoke = URL.revokeObjectURL.bind(URL);
  t.mock.method(URL, 'revokeObjectURL', href => {
    revoked.push(href);
    revoke(href);
  });
  const ui = await interfaceFixture();
  await ui.nodes.get('export-page-button').fire('click');
  assert.equal(ui.downloads.length, 1);
  assert.deepEqual(revoked, []);
  assert.equal(ui.downloadCleanups.length, 1);
  assert.equal(ui.downloadCleanups[0].delay, 10000);
  ui.downloadCleanups[0].callback();
  assert.deepEqual(revoked, [ui.downloads[0].href]);
});

test('DETAILS-RESULTS-01: resultados homologados carregam ao abrir a aba Itens, separados do estimado', async () => {
  const ui = await interfaceFixture({
    itemFetcher: url => {
      const path = new URL(url).pathname;
      if (path.endsWith('/itens/quantidade')) return Promise.resolve(3);
      if (path.endsWith('/itens'))
        return Promise.resolve(
          new Response(
            `[{"numeroItem":"01","descricao":"Memória","valorUnitarioEstimado":1719.81,"quantidade":2,"valorTotal":3439.62,"temResultado":true},
              {"numeroItem":2,"descricao":"Cabo","valorUnitarioEstimado":10,"quantidade":1,"valorTotal":10,"temResultado":false},
              {"numeroItem":9007199254740993,"descricao":"Monitor","temResultado":true}]`,
            { headers: { 'Content-Type': 'application/json' } }
          )
        );
      if (path.endsWith('/itens/1/resultados'))
        return Promise.resolve(
          new Response(
            `[{"sequencialResultado":1,"nomeRazaoSocialFornecedor":"PTN Parts Ltda","niFornecedor":"41358941000189","tipoPessoa":"PJ","porteFornecedorNome":"ME","situacaoCompraItemResultadoNome":"Informado","ordemClassificacaoSrp":1,"quantidadeHomologada":2.00000,"valorUnitarioHomologado":1000.0000,"valorTotalHomologado":2000.0000,"percentualDesconto":0.0000,"dataResultado":"2026-10-14","dataCancelamento":null},
              {"sequencialResultado":2,"nomeRazaoSocialFornecedor":"Fulano de Tal","niFornecedor":"12345678909","tipoPessoa":"PF","situacaoCompraItemResultadoNome":"Informado","ordemClassificacaoSrp":2,"quantidadeHomologada":1,"valorUnitarioHomologado":1900.1234,"valorTotalHomologado":1900.1234,"dataResultado":"2026-10-14","dataCancelamento":null}]`,
            { headers: { 'Content-Type': 'application/json' } }
          )
        );
      return demoFetch(url);
    }
  });
  await ui.openDocument(project(document(1)));
  assert.deepEqual(
    ui.all.filter(n => n.className === 'item-card').map(n => n.children[0].textContent),
    ['Item 01', 'Item 2', 'Item 9007199254740993']
  );
  assert.equal(ui.resultRequests.length, 0, 'A aba Detalhes visível não consulta resultados');
  await ui.nodes.get('detail-tab-itens').fire('click');
  assert(await until(() => ui.all.some(n => n.className === 'item-results-list')));
  assert.deepEqual(ui.resultRequests, [
    { document: { type: 'edital', cnpj: '00000000000000', ano: '2026', sequencial: '1' }, item: 1 }
  ]);
  const suppliers = ui.all.filter(n => n.className === 'item-result-supplier').map(n => n.textContent);
  assert.deepEqual(suppliers, ['PTN Parts Ltda · CNPJ 41.358.941/0001-89', 'Fulano de Tal · Pessoa física']);
  assert(!ui.all.some(n => /123\.456\.789-09|12345678909/.test(n.textContent ?? '')), 'CPF não é exibido');
  const values = ui.all
    .filter(n => n.className === 'item-values item-result-values')
    .map(n => n.children.map(field => [field.children[0].textContent, field.children[1].textContent]));
  assert.deepEqual(values[0], [
    ['Valor unitário homologado', 'R$ 1.000,00'],
    ['Quantidade homologada', '2'],
    ['Valor total homologado', 'R$ 2.000,00'],
    ['Data do resultado', '14/10/2026'],
    ['Comparação com o estimado', '41,9% abaixo do estimado']
  ]);
  assert.equal(values[1][0][1], 'R$ 1.900,1234');
  assert.equal(values[1][4][1], '10,5% acima do estimado');
  assert(ui.all.some(n => n.className === 'item-meta' && n.textContent === 'Informado · Porte ME · 1º classificado'));
  // Rever a aba não repete a consulta.
  await ui.nodes.get('detail-tab-detalhes').fire('click');
  await ui.nodes.get('detail-tab-itens').fire('click');
  await tick();
  assert.equal(ui.resultRequests.length, 1);
});

test('DETAILS-RESULTS-02: falha no resultado permite repetir só aquele item', async () => {
  const ui = await interfaceFixture({ resultFailures: 1 });
  await ui.openDocument(project(document(1)));
  await ui.nodes.get('detail-tab-itens').fire('click');
  const retry = () => ui.all.find(n => n.textContent === 'Tentar consultar o resultado');
  assert(await until(() => retry()?.hidden === false));
  assert.equal(retry().hidden, false);
  assert(ui.all.some(n => /Não foi possível consultar o resultado. Falha temporária/.test(n.textContent ?? '')));
  await retry().fire('click');
  assert(await until(() => ui.all.some(n => n.className === 'item-results-list')));
  assert.equal(ui.resultRequests.length, 2);
  assert.equal(retry().hidden, true);
  assert(ui.all.some(n => n.className === 'item-result-supplier'));
});

test('UI-FIX-01: remoção de chip desabilitado em amparos_legais e fallback de campos da busca em link direto de contrato', async () => {
  // 1) Chip de amparos_legais pode ser removido mesmo quando o campo ficou desabilitado após falha em normativos_base.
  let failLegal = true;
  const ui = await interfaceFixture({
    domainHandler: async (payload, options, core) => {
      if (payload.field === 'amparos_legais' && failLegal) throw new Error('Amparos indisponíveis.');
      return core.domains(payload.type, payload.normatives, options.signal, undefined, payload.field);
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  await ui.setFilter('amparos_legais', ['1', '2']);
  await ui.setFilter('normativos_base', ['1']);
  assert.equal(ui.nodes.get('apply-filters').disabled, true);
  assert.equal(ui.nodes.get('filter-amparos_legais').disabled, true);
  // Remover apenas um dos dois amparos mantém o bloqueio de legalError.
  await ui.nodes.get('filter-selected-amparos_legais').children[0].fire('click');
  assert.deepEqual(ui.draft().pncp_filters.amparos_legais, ['2']);
  assert.equal(ui.nodes.get('apply-filters').disabled, true);
  // Remover o último amparo libera o botão Aplicar.
  await ui.nodes.get('filter-selected-amparos_legais').children[0].fire('click');
  assert.equal(ui.draft().pncp_filters.amparos_legais, undefined);
  assert.equal(ui.nodes.get('apply-filters').disabled, false);

  // 2) Link direto de contrato com falha em documentDetails usa os campos projetados da busca em vez de traços.
  const direct = await interfaceFixture({
    href: 'https://example.test/contratos-web/?tipos_documento=contrato&detalhe=contrato/00000000000000/2026/1',
    documentHandler: async () => {
      throw new Error('Detalhes indisponíveis.');
    }
  });
  const fields = direct.nodes.get('detail-panel-detalhes').children[0].children,
    byLabel = label => fields.find(field => field.children[0].textContent === label);
  assert.equal(byLabel('CPF/CNPJ do fornecedor').children[1].textContent, '01.234.567/0001-89');
  assert.equal(byLabel('Fornecedor').children[1].textContent, 'Fornecedor sintético A');
});

test('FILTERS-UI: decimais malformados são preservados e bloqueiam a aplicação até a correção', async () => {
  const ui = await interfaceFixture();
  await ui.nodes.get('filters-button').fire('click');
  const requests = ui.requests.length;
  for (const [name, invalid, corrected, displayed] of [
    ['resultado_percentual_desconto_min', ['0.050%', '1e1%'], '0,050%', '0,05%'],
    ['valor_total_estimado_min', ['1,2,3'], 'R$ 1.234,50', 'R$ 1.234,50'],
    ['item_quantidade_min', ['1,2,3'], '1.234,50', '1.234,5']
  ]) {
    const input = ui.field(name),
      error = ui.nodes.get(`filter-error-${name}`);
    for (const text of invalid) {
      await ui.editFilter(name, text);
      await input.fire('blur');
      assert.equal(input.value, text);
      assert.equal(input.getAttribute('aria-invalid'), 'true');
      assert.equal(error.hidden, false);
      await ui.nodes.get('apply-filters').fire('click');
      assert.equal(ui.requests.length, requests);
      assert.equal(ui.nodes.get('filters-dialog').open, true);
    }
    await ui.editFilter(name, corrected);
    await input.fire('blur');
    assert.equal(input.value, displayed);
    assert.equal(error.hidden, true);
  }
  await ui.nodes.get('apply-filters').fire('click');
  assert.equal(ui.requests.length, requests + 1);
  assert.deepEqual(ui.requests.at(-1).pncp_filters, {
    resultado_percentual_desconto_min: '0.050',
    valor_total_estimado_min: '1234.50',
    item_quantidade_min: '1234.50'
  });
});

test('FILTER-LABELS-UI: cancela rótulos pendentes quando muda o termo no mesmo tipo documental', async () => {
  const empty = service([]).service,
    lookups = [],
    newSearch = Promise.withResolvers();
  const ui = await interfaceFixture({
    deferTableReady: true,
    href: 'https://example.test/?q=antigo&orgaos=90939&unidades=90939',
    queryHandler: async (query, { signal }) => {
      if (query.q === 'novo') return newSearch.promise;
      if (query.q) return empty.execute(query);
      const response = Promise.withResolvers();
      lookups.push({ field: Object.keys(query.pncp_filters)[0], signal, response });
      return response.promise;
    }
  });
  const chips = ui.nodes.get('native-chips');
  const chipText = () => chips.children.map(node => node.textContent).join(' ');
  const names = (orgao, unidade) => ({
    data: [{ orgao_id: '90939', orgao_nome: orgao, unidade_id: '90939', unidade_orgao_nome_unidade: unidade }]
  });

  assert(await until(() => lookups.length === 1), 'A hidratação inicia a consulta de órgão');
  await ui.startTable();
  await ui.nodes.get('refresh-button').fire('click');
  assert.equal(lookups.length, 1, 'Hidratação, resultado e atualização compartilham a consulta em andamento');
  const old = lookups[0];
  assert.equal(old.field, 'orgaos');
  assert.equal(old.signal?.aborted, false);

  ui.nodes.get('search').value = 'novo';
  const searching = ui.nodes.get('search-form').fire('submit');
  await settle();
  assert.equal(old.signal.aborted, true, 'A consulta auxiliar é cancelada antes de o novo resultado chegar');

  newSearch.resolve(await empty.execute(ui.state()));
  await searching;
  assert.equal(lookups.length, 2, 'O mesmo ID pode iniciar uma consulta para os critérios novos');
  const current = lookups[1];
  assert.equal(current.field, 'orgaos');
  assert.equal(current.signal.aborted, false);

  old.response.resolve(names('Órgão anterior', 'Unidade anterior'));
  await settle();
  assert.equal(lookups.length, 2, 'A resolução cancelada não inicia a consulta seguinte');
  assert.doesNotMatch(chipText(), /anterior/);
  await ui.nodes.get('refresh-button').fire('click');
  assert.equal(lookups.length, 2, 'A resposta anterior não remove a consulta atual da deduplicação');

  current.response.resolve(names('Órgão atual', 'Unidade atual'));
  assert(await until(() => lookups.length === 3), 'A resolução atual também busca o nome da unidade');
  assert.equal(lookups[2].field, 'unidades');
  lookups[2].response.resolve(names('Órgão atual', 'Unidade atual'));
  assert(await until(() => chipText().includes('Unidade atual')));
  assert.match(chipText(), /Órgão atual/);
  assert.doesNotMatch(chipText(), /anterior/);
});

test('DETAIL-RESULTS-SCHEDULER: resultados de itens usam 1 slot, cedem prioridade para paginação e pausam com Itens oculta', async () => {
  const resultGates = new Map(),
    startedResults = [],
    pageRequests = [],
    relatedGates = new Map();
  let activeResults = 0,
    maxActiveResults = 0;
  const pageItems = page =>
    Array.from({ length: page === 1 ? 10 : 2 }, (_, i) => ({
      numeroItem: (page - 1) * 10 + i + 1,
      descricao: `Item ${(page - 1) * 10 + i + 1}`,
      materialOuServico: 'M',
      temResultado: true,
      quantidade: 1,
      valorUnitarioEstimado: 10,
      valorTotal: 10
    }));
  const ui = await interfaceFixture({
    navigator: { connection: { saveData: true } },
    itemFetcher: async (url, { signal }) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/itens/quantidade')) return 12;
      if (u.pathname.endsWith('/itens')) {
        const page = Number(u.searchParams.get('pagina'));
        pageRequests.push(page);
        return pageItems(page);
      }
      const resMatch = u.pathname.match(/\/itens\/(\d+)\/resultados$/);
      if (resMatch) {
        const num = Number(resMatch[1]);
        startedResults.push(num);
        activeResults++;
        maxActiveResults = Math.max(maxActiveResults, activeResults);
        const gate = Promise.withResolvers();
        resultGates.set(num, gate);
        signal?.addEventListener('abort', () => gate.reject(new DOMException('Abort', 'AbortError')), { once: true });
        try {
          return await gate.promise;
        } finally {
          activeResults--;
        }
      }
      if (u.pathname.endsWith('/arquivos/quantidade')) return 0;
      if (u.pathname.endsWith('/arquivos')) {
        const gate = Promise.withResolvers();
        relatedGates.set('arquivos', gate);
        return gate.promise;
      }
      return demoFetch(url, { signal });
    }
  });
  try {
    await ui.openDocument(project(document(1)));
    // Abre a aba Itens: os 10 resultados entram na fila, mas apenas 1 roda por vez.
    ui.nodes.get('detail-tab-itens').fire('click');
    assert(await until(() => startedResults.length === 1), 'Apenas o primeiro resultado inicia');
    await settle();
    assert.equal(maxActiveResults, 1, 'Resultados ocupam no máximo 1 slot');
    assert.deepEqual(startedResults, [1]);

    // Trocar para Arquivos pausa a fila de resultados: mesmo após o item 1 concluir, o item 2 não dispara com Itens oculta.
    ui.nodes.get('detail-tab-arquivos').fire('click');
    await settle();
    resultGates.get(1).resolve([]);
    await settle();
    assert.deepEqual(startedResults, [1], 'Com Itens oculta, o próximo resultado enfileirado não dispara');

    // Ao voltar para Itens, o resultado 2 retoma imediatamente.
    ui.nodes.get('detail-tab-itens').fire('click');
    assert(await until(() => startedResults.length === 2 && startedResults[1] === 2), 'Fila retoma ao exibir Itens');

    // Paginar para a página 2 não espera os resultados restantes da página 1.
    const pager = ui.all.find(n => n.className?.includes('item-pager'));
    const nextPage = paginationButton(pager, 2);
    nextPage.fire('click');
    assert(await until(() => pageRequests.includes(2)), 'Página 2 inicia imediatamente sem aguardar resultados 2..10');
    assert(!startedResults.some(n => n >= 3 && n <= 10), 'Resultados 3..10 da página 1 foram cancelados sem iniciar');
  } finally {
    ui.nodes.get('details-dialog').close();
  }
});

test('DETAIL-FOCUS-RESTORE: restaurar aba move foco da aba ativa e restaurar outro documento preserva foco no diálogo', async () => {
  const ui = await interfaceFixture();
  const dialog = ui.nodes.get('details-dialog'),
    content = ui.nodes.get('details-content'),
    back = ui.nodes.get('details-back');
  const closeBtn = new dialog.constructor('button');
  closeBtn.id = 'test-details-close';
  closeBtn.className = 'close-dialog';
  // Conecta a árvore mínima de diálogo no stub para exercitar dialog.contains() e querySelector('.close-dialog').
  dialog.contains = target => {
    const has = (root, node) =>
      root === node || (root.children || []).some(child => typeof child === 'object' && has(child, node));
    return has(dialog, target) || has(content, target) || target === back || target === closeBtn;
  };
  dialog.querySelector = selector => (selector === '.close-dialog' ? closeBtn : null);

  await ui.openDocument(project(document(1)));
  const tabItens = ui.nodes.get('detail-tab-itens'),
    tabArquivos = ui.nodes.get('detail-tab-arquivos');
  await tabItens.fire('click');
  tabArquivos.focus();
  await tabArquivos.fire('click');
  assert.equal(ui.focusedField(), 'detail-tab-arquivos');

  // Voltar no histórico para a aba Itens do mesmo documento move o foco para #detail-tab-itens.
  await ui.browser.back();
  assert.equal(tabItens.getAttribute('aria-selected'), 'true');
  assert.equal(tabItens.tabIndex, 0);
  assert.equal(tabArquivos.tabIndex, -1);
  assert.equal(
    ui.focusedField(),
    'detail-tab-itens',
    'Foco acompanha a aba restaurada para que ArrowRight não pule Arquivos'
  );

  // Restaurar outro documento enquanto uma aba está focada move o foco para controle visível do diálogo.
  await ui.openDocument(project(document(2)));
  ui.nodes.get('detail-tab-detalhes').focus();
  await ui.browser.back();
  assert.equal(
    ui.focusedField(),
    'test-details-close',
    'Foco vai para controle visível do diálogo em vez de cair no body'
  );
});

test('FILTERS-RETRY-OPTIONS: retentar UF após resposta parcial ignora cache parcial e habilita o campo', async () => {
  let upstreamCalls = 0,
    recovered = false;
  const ui = await interfaceFixture({
    itemFetcher: async (url, init) => {
      if (String(url).includes('/api/search/filters')) {
        upstreamCalls++;
        const filters = { modalidades: [{ id: '6', nome: 'Pregão - Eletrônico' }] };
        if (recovered) filters.ufs = [{ id: 'DF', nome: 'Distrito Federal' }];
        return Response.json({ filters });
      }
      return demoFetch(url, init);
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  const ufInput = ui.nodes.get('filter-ufs'),
    ufError = ui.nodes.get('filter-error-ufs');
  assert.equal(ufInput.disabled, true);
  assert.equal(ufError.hidden, false);
  const retry = ufError.children.find(node => node.tagName === 'button');
  assert(retry, 'Botão Tentar novamente presente para UF ausente');

  recovered = true;
  const before = upstreamCalls;
  await retry.fire('click');
  assert(upstreamCalls > before, 'Retentativa de UF consulta o PNCP novamente em vez de reutilizar cache parcial');
  assert.equal(ufInput.disabled, false);
  assert.equal(ufError.hidden, true);
  ui.nodes.get('filters-dialog').close();
});

test('FILTERS-MUNICIPALITIES-RECOVERY: reabrir filtros após recuperar catálogo IBGE volta a usar busca local', async () => {
  let catalogAttempts = 0;
  const catalogData = JSON.parse(await readFile(municipalityFile, 'utf8'));
  const municipalities = createMunicipalityCatalog(async () => {
    catalogAttempts++;
    if (catalogAttempts === 1) throw new Error('Falha temporária no catálogo');
    return catalogData;
  });
  const ui = await interfaceFixture({
    municipalityCatalog: municipalities,
    itemFetcher: (url, init) =>
      String(url).includes('/suggest')
        ? Response.json({ items: [{ id: 5300108, nome: 'Brasília - DF' }] })
        : demoFetch(url, init)
  });
  await ui.nodes.get('filters-button').fire('click');
  const input = ui.nodes.get('filter-municipios');
  await input.fire('focus');
  assert(await until(() => catalogAttempts === 1));

  // Sem catálogo local, seleciona Brasília via PNCP e aplica o filtro (o que recarrega o catálogo em resolveLabels).
  input.value = 'Bra';
  await input.fire('input');
  assert(
    await until(() =>
      ui.nodes.get('filter-suggestions-municipios').children.some(node => node.dataset?.value === '5300108')
    ),
    'Fallback consultou /suggest do PNCP'
  );
  assert(ui.suggestRequests.length >= 1);
  const brasilia = ui.nodes.get('filter-suggestions-municipios').children.find(n => n.dataset?.value === '5300108');
  await brasilia.fire('click');
  await ui.nodes.get('apply-filters').fire('click');
  assert(await until(() => Boolean(municipalities.list)), 'Catálogo IBGE carregou ao resolver rótulos');

  // Reabrir o painel usa a relação local e não consulta mais o PNCP.
  const suggestsBefore = ui.suggestRequests.length;
  await ui.nodes.get('filters-button').fire('click');
  const reopened = ui.nodes.get('filter-municipios');
  reopened.value = 'Brasília';
  await reopened.fire('input');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(ui.suggestRequests.length, suggestsBefore, 'Catálogo recuperado não consulta mais /suggest');
  assert(
    ui.nodes.get('filter-suggestions-municipios').children.some(n => n.dataset?.value === '5300108'),
    'Busca local exibe Brasília/DF'
  );
  ui.nodes.get('filters-dialog').close();
});

test('FILTERS-CHIP-FOCUS: remover chip por teclado mantém foco no próximo chip ou no campo e preserva foco ao atualizar rótulo', async () => {
  let resolveOrg;
  const ui = await interfaceFixture({
    queryHandler: async input => {
      if (input.pncp_filters?.orgaos?.includes('100') && input.size === 10)
        return await new Promise(done => {
          resolveOrg = done;
        });
      return {
        api_version: '2.0',
        request_id: 'r1',
        document_type: 'edital',
        source: 'pncp',
        query: input,
        data: [],
        total: 0,
        page: 1,
        size: input.size || 100,
        last_page: 1,
        last_row: 0,
        warnings: [],
        queried_at: new Date().toISOString(),
        upstream_requests: 1
      };
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  const ufInput = ui.nodes.get('filter-ufs');
  const ufOptions = await ui.options('ufs');
  assert(ufOptions.length >= 2);
  await ufOptions[0].fire('click');
  await ufOptions[1].fire('click');

  const selectedArea = ui.nodes.get('filter-selected-ufs');
  assert.equal(selectedArea.children.length, 2);
  const secondKey = selectedArea.children[1].dataset.key;
  // Foca o primeiro chip e remove -> foco vai para o chip restante.
  selectedArea.children[0].focus();
  await selectedArea.children[0].fire('click');
  assert.equal(selectedArea.children.length, 1);
  assert.equal(ui.activeElement(), selectedArea.children[0]);
  assert.equal(selectedArea.children[0].dataset.key, secondKey);

  // Remove o último chip -> foco volta para o campo de UF.
  await selectedArea.children[0].fire('click');
  assert.equal(selectedArea.children.length, 0);
  assert.equal(ui.activeElement(), ufInput);
  ui.nodes.get('filters-dialog').close();

  // Atualização assíncrona de rótulo preserva o foco no mesmo chip.
  await ui.browser.visit('https://example.test/contratos-web/?orgaos=100');
  assert(await until(() => typeof resolveOrg === 'function'));
  await ui.nodes.get('filters-button').fire('click');
  const orgArea = ui.nodes.get('filter-selected-orgaos');
  assert.equal(orgArea.children.length, 1);
  orgArea.children[0].focus();
  resolveOrg({
    api_version: '2.0',
    request_id: 'r2',
    document_type: 'edital',
    source: 'pncp',
    query: {},
    data: [{ orgao_id: '100', orgao_nome: 'Órgão Resolvido' }],
    total: 1,
    page: 1,
    size: 10,
    last_page: 1,
    last_row: 1,
    warnings: [],
    queried_at: new Date().toISOString(),
    upstream_requests: 1
  });
  assert(await until(() => /Órgão Resolvido/.test(orgArea.children[0]?.textContent || '')));
  assert.equal(ui.activeElement(), orgArea.children[0]);
  ui.nodes.get('filters-dialog').close();
});

test('EXPORT-FOCUS-AND-WINDOW-TOOLTIP: exportação desktop preserva foco e tooltip de janela permanece ao passar o ponteiro', async () => {
  let exportGate = Promise.withResolvers(),
    queryGate = null;
  const baseService = service([document(1)]);
  const ui = await interfaceFixture({
    exportHandler: () => exportGate.promise,
    queryHandler: async input => {
      if (queryGate) await queryGate.promise;
      return baseService.service.execute(input);
    }
  });
  await ui.request({ page: 1 });
  const exportAll = ui.nodes.get('export-all-button'),
    cancelExport = ui.nodes.get('cancel-export-button');

  // Iniciar exportação focado em item do menu desktop move o foco para Cancelar (S37).
  exportAll.focus();
  const running = exportAll.fire('click');
  await tick();
  assert.equal(cancelExport.hidden, false);
  assert.equal(ui.focusedField(), 'cancel-export-button');

  // Cancelar enquanto Cancelar está focado devolve o foco para Exportar (S37).
  await cancelExport.fire('click');
  assert.equal(cancelExport.hidden, true);
  assert.equal(ui.focusedField(), 'export-button');
  exportGate.resolve({ chunks: [], metadata: { exported_rows: 0 } });
  await running;

  // Voltar para consulta não em cache enquanto Cancelar está focado passa o foco para os controles de busca (S37).
  exportGate = Promise.withResolvers();
  exportAll.focus();
  const runningAgain = exportAll.fire('click');
  await tick();
  assert.equal(ui.focusedField(), 'cancel-export-button');
  queryGate = Promise.withResolvers();
  const visiting = ui.browser.visit('https://example.test/contratos-web/?q=nova');
  await tick();
  assert.equal(cancelExport.hidden, true);
  assert.equal(ui.focusedField(), 'cancel-button');
  queryGate.resolve();
  queryGate = null;
  await visiting;
  assert.equal(ui.focusedField(), 'search-button');
  exportGate.resolve({ chunks: [], metadata: { exported_rows: 0 } });
  await runningAgain;

  // Tooltip de janela de resultados continua visível quando o ponteiro entra no próprio tooltip (S39).
  const warning = ui.nodes.get('window-warning'),
    tooltip = ui.nodes.get('window-warning-tooltip');
  warning.hidden = false;
  warning.getBoundingClientRect = () => ({ left: 100, top: 200, width: 20, height: 20, bottom: 220, right: 120 });
  tooltip.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 60, bottom: 60, right: 200 });
  tooltip.textContent = 'A janela acessível é de 10000 documentos.';
  tooltip.style = {};
  await warning.fire('mouseenter');
  assert.equal(tooltip.hidden, false);
  await warning.fire('mouseleave', { relatedTarget: null });
  await tooltip.fire('mouseenter');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(tooltip.hidden, false, 'Entrar no tooltip cancela o fechamento agendado');
  await tooltip.fire('mouseleave', { relatedTarget: null });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(tooltip.hidden, true, 'Sair do tooltip oculta o aviso após o atraso curto');

  // Foco no marcador + ponteiro sobre o tooltip: blur (ex.: clique para selecionar texto) mantém o aviso até mouseleave (S47).
  await warning.fire('focus');
  assert.equal(tooltip.hidden, false);
  await tooltip.fire('mouseenter');
  await warning.fire('blur');
  assert.equal(tooltip.hidden, false, 'Blur não oculta o tooltip enquanto o ponteiro está sobre ele');
  await tooltip.fire('mouseleave', { relatedTarget: null });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(tooltip.hidden, true);
});

test('FOCUS-CLEAR-CHILD-01: limpar filtro e expandir detalhes de empenho preservam foco de teclado', async () => {
  let childGate = Promise.withResolvers();
  const ui = await interfaceFixture({
    childHandler: async (payload, options, core) => {
      await childGate.promise;
      return core.contractChild(payload.document, payload.resource, payload.sequence, options.signal);
    }
  });
  await ui.nodes.get('filters-button').fire('click');
  const srpField = ui.nodes.get('filter-field-srp'),
    srpInput = ui.nodes.get('filter-srp'),
    srpClear = srpField.children[0].children[1];
  srpInput.value = 'true';
  await srpInput.fire('change');
  assert.equal(srpClear.hidden, false);
  srpClear.focus();
  await srpClear.fire('click');
  assert.equal(srpClear.hidden, true);
  assert.equal(ui.focusedField(), 'filter-srp');

  // Quando o controle está desabilitado ao limpar, o foco permanece no bloco do campo.
  srpInput.value = 'true';
  await srpInput.fire('change');
  srpInput.disabled = true;
  srpClear.focus();
  await srpClear.fire('click');
  assert.equal(srpClear.hidden, true);
  assert.equal(ui.focusedField(), 'filter-field-srp');
  assert.equal(srpField.tabIndex, -1);

  await ui.openDocument(project(demoContracts[0]));
  const card = ui.nodes.get('detail-panel-empenhos').children[2].children[0],
    button = card.children[2];
  button.focus();
  const pending = button.fire('click');
  await tick();
  assert.notEqual(button.disabled, true);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(ui.activeElement(), button);
  await button.fire('click');
  assert.equal(ui.childRequests.length, 1);
  childGate.resolve();
  await pending;
  assert.equal(button.getAttribute('aria-disabled'), null);
  assert.equal(ui.activeElement(), button);
});
