// Verificação de contrato contra o PNCP real (os demais testes usam dados sintéticos).
// Confere se a API ainda tem os campos, filtros, operadores e limites dos quais a aplicação
// depende, usando o mesmo serviço do Worker com o fetch do Node:
//   node test/pncp-contract.mjs
// CONTRATOS_PNCP_REPORT=arquivo.md grava um relatório em Markdown (usado pelo workflow semanal).
import { createRuntime } from '../src/browser/runtime.js';
import { MAX_QUERY_TEXT } from '../src/schema.js';
import { readFile, writeFile } from 'node:fs/promises';
import { parsePresets, presetSearch, readSearch } from '../public/search-library.js';
import {
  checkCors,
  checkDescendingValue,
  checkDocumentDetail,
  checkFilterDomains,
  checkFilterSample,
  checkTemporalStatus,
  expect,
  fmt,
  probePncpStatus,
  runChecks
} from './pncp-contract-checks.js';

const settings = { PNCP_MAX_RETRIES: 4, PNCP_READ_TIMEOUT_SECONDS: 60, PNCP_OPERATION_TIMEOUT_SECONDS: 180 };
const runtime = createRuntime(settings);
const deadline = new AbortController();
const { signal } = deadline;
let serial = 0;
const call = (method, payload) => runtime.run(`contrato-${++serial}`, method, payload);
const checks = [];
const check = (name, run) => checks.push({ name, run });
const total = async (type, q = '', pncp_filters = {}, extra = {}) =>
  (await call('execute', { query: { document_type: type, q, pncp_filters, size: 10, ...extra } })).total;

const schema = await call('schema', {});
const recent = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);

// Documentos públicos de referência, os mesmos da página de diagnóstico.
const documents = [
  { type: 'edital', cnpj: '00394452000103', ano: '2026', sequencial: '21678' },
  { type: 'ata', cnpj: '88585518000185', ano: '2026', sequencial_compra: '469', sequencial: '1' },
  { type: 'contrato', cnpj: '10870883000144', ano: '2021', sequencial: '30' }
];
for (const [label, run] of [
  [
    'busca',
    async (service, signal) => {
      const { data } = await service.execute({ document_type: 'edital', size: 10 }, signal);
      expect(data.length, 'busca sem documentos na amostra');
    }
  ],
  ['filtros', async (service, signal) => checkFilterDomains(await service.domains('edital', null, signal))],
  [
    'detalhes da compra',
    async (service, signal) => checkDocumentDetail(await service.documentDetails(documents[0], signal))
  ],
  [
    'detalhes do contrato',
    async (service, signal) => checkDocumentDetail(await service.documentDetails(documents[2], signal))
  ]
])
  check(`CORS em ${label} a partir da origem publicada`, () => checkCors(run, { signal }));

for (const type of ['edital', 'ata', 'contrato', 'pcaorgao']) {
  check(`Busca e colunas padrão de ${type}`, async () => {
    const result = await call('execute', { query: { document_type: type, size: 100 } });
    expect(
      result.total > 1000 && result.data.length === 100,
      `esperava 100 de mais de mil, veio ${result.data.length}`
    );
    // Uma coluna exibida por padrão sem nenhum valor em 100 documentos indica campo renomeado ou removido.
    const empty = schema.columns_by_document[type]
      .filter(column => column.visible)
      .filter(column =>
        result.data.every(
          row => row[column.field] === null || row[column.field] === undefined || row[column.field] === ''
        )
      )
      .map(column => column.field);
    expect(!empty.length, `colunas padrão sem nenhum valor: ${empty.join(', ')}`);
    return `${fmt(result.total)} documentos`;
  });
}

check('IRP com identidade e prazo de manifestação', async () => {
  const result = await call('execute', { query: { document_type: 'irp', size: 10 } });
  expect(
    result.data.some(row => row._document && row.prazo_manifestacao_interesse),
    'Nenhuma IRP identificada com prazo'
  );
  return `${fmt(result.total)} intenções`;
});
check('Ordenação decrescente por valor em edital', () => checkDescendingValue(call, 'edital'));

// Um filtro de cada tipo deve restringir o resultado sem zerá-lo: se o PNCP ignorar o parâmetro
// (nome trocado), o total volta a ser o da consulta sem filtro.
const filterChecks = [
  ['edital', 'lista (UF)', { ufs: ['DF'] }],
  ['edital', 'enumeração (tipo de item)', { tipos_item: 'S' }],
  ['edital', 'booleano (registro de preços)', { srp: true }],
  ['edital', 'data (publicação recente)', { data_publicacao_inicio: recent }],
  ['edital', 'decimal (valor estimado mínimo)', { valor_total_estimado_min: '1000000' }],
  ['edital', 'situação dos itens', { situacoes_item: ['2'] }],
  ['ata', 'lista (UF)', { ufs: ['SP'] }],
  ['contrato', 'lista (UF)', { ufs: ['RJ'] }]
];
const baseTotals = {};
for (const [type, label, filters] of filterChecks)
  check(`Filtro ${label} em ${type}`, async () => {
    baseTotals[type] ??= await total(type);
    const filtered = await call('execute', { query: { document_type: type, pncp_filters: filters, size: 10 } });
    return checkFilterSample(filtered, baseTotals[type], filters);
  });

check('Status temporal de editais e contratos', () => checkTemporalStatus(total, baseTotals));

// Operadores documentados nas dicas de busca.
check('Operadores de busca (E, OR, NOT, aspas)', async () => {
  const [microsoft, office, both, either, not, phrase] = [
    await total('edital', 'microsoft'),
    await total('edital', 'office'),
    await total('edital', 'microsoft office'),
    await total('edital', 'microsoft OR office'),
    await total('edital', 'office NOT microsoft'),
    await total('edital', '"microsoft office"')
  ];
  expect(both < microsoft && both < office, `E: "microsoft office" (${fmt(both)}) deveria ser menor que cada termo`);
  expect(either > microsoft && either > office, `OR: ${fmt(either)} deveria ser maior que cada termo`);
  expect(not < office && not > 0, `NOT: ${fmt(not)} deveria ficar entre 0 e ${fmt(office)}`);
  expect(phrase <= both, `aspas: ${fmt(phrase)} deveria ser no máximo ${fmt(both)}`);
  return `microsoft ${fmt(microsoft)}, office ${fmt(office)}, E ${fmt(both)}, OR ${fmt(either)}, NOT ${fmt(not)}, frase ${fmt(phrase)}`;
});

check(`Busca textual com ${fmt(MAX_QUERY_TEXT)} caracteres`, async () => {
  let q = 'microsoft';
  for (let i = 0; q.length < MAX_QUERY_TEXT; i++) q += ` OR termo${i}`;
  q = q.slice(0, MAX_QUERY_TEXT);
  expect(q.length === MAX_QUERY_TEXT, `a consulta tem ${q.length} caracteres`);
  return `${fmt(await total('edital', q))} documentos`;
});

check('Buscas prontas abaixo da janela de 10.000 resultados', async () => {
  const totals = [];
  const presets = parsePresets(
    JSON.parse(await readFile(new URL('../public/search-presets.json', import.meta.url), 'utf8'))
  );
  for (const preset of presets) {
    const query = readSearch(presetSearch(preset), schema, 10);
    const count = (await call('execute', { query })).total;
    expect(count > 0, `${preset.name} não trouxe resultados`);
    expect(count <= 10000, `${preset.name}: ${fmt(count)} resultados, acima da janela navegável`);
    totals.push(`${preset.name} ${fmt(count)}`);
  }
  return totals.join('; ');
});

check('Listas de filtros e catálogos', async () => {
  const domains = await call('domains', { type: 'edital' });
  checkFilterDomains(domains);
  const paises = await call('domains', { type: 'edital', field: 'paises_fornecedor' });
  expect(
    paises.filters.paises_fornecedor?.some(option => option.id === 'BRA'),
    'catálogo de países sem BRA'
  );
  return `${Object.keys(domains.filters).length} listas`;
});

check('Sugestões exigem três caracteres e usam IDs do IBGE nos municípios', async () => {
  const status = await probePncpStatus(
    'https://pncp.gov.br/api/search/suggest?tipos_documento=edital&campo=orgaos&q=un&tam_pagina=5',
    { signal }
  );
  expect(
    status === 400,
    `com dois caracteres o PNCP respondeu ${status}; a busca local de municípios e os recentes supõem 400`
  );
  const organs = await call('suggest', { type: 'edital', field: 'orgaos', q: 'universidade', size: 5 });
  expect(organs.items.length > 0, 'sem sugestões de órgãos');
  // A sugestão do PNCP diferencia acentos: "brasilia" não encontra Brasília.
  const cities = await call('suggest', { type: 'edital', field: 'municipios', q: 'brasília', size: 5 });
  expect(
    cities.items.some(option => option.id === '5300108'),
    'Brasília não veio com o código IBGE 5300108; os filtros de município usam a relação do IBGE'
  );
  return `${organs.items.length} órgãos; Brasília 5300108`;
});

for (const document of documents)
  check(`Detalhes de ${document.type} de referência`, async () =>
    checkDocumentDetail(await call('documentDetails', { document }))
  );
check('Itens de edital de referência', async () => {
  const items = await call('details', { document: documents[0], page: 1, size: 10 });
  expect(items.data.length > 0 && items.total_items > 0, 'sem itens');
  return `${items.total_items} itens`;
});

check('Resultado homologado de item de referência', async () => {
  const results = await call('itemResults', { document: documents[0], item: 1 });
  expect(results.data.length > 0, 'item homologado sem resultado');
  const [first] = results.data;
  expect(
    /^\d+(\.\d+)?$/.test(first.valor_unitario_homologado ?? '') && first.fornecedor && first.tipo_pessoa,
    'resultado sem valor unitário homologado, fornecedor ou tipo de pessoa'
  );
  return `${results.data.length} resultado(s); unitário ${first.valor_unitario_homologado}`;
});

check('Recursos relacionados de documentos de referência', async () => {
  const [arquivos, historicoEdital, historicoContrato] = [
    await call('documentRelated', { document: documents[0], resource: 'arquivos', page: 1, size: 10 }),
    await call('documentRelated', { document: documents[0], resource: 'historico', page: 1, size: 10 }),
    await call('documentRelated', { document: documents[2], resource: 'historico', page: 1, size: 10 })
  ];
  expect(Array.isArray(arquivos.data) && arquivos.data.length > 0, 'edital de referência sem arquivos');
  expect(Array.isArray(historicoEdital.data) && historicoEdital.data.length > 0, 'edital de referência sem histórico');
  expect(
    Array.isArray(historicoContrato.data) && historicoContrato.data.length > 0,
    'contrato de referência sem histórico'
  );
  const count = ({ total }) => {
    expect(total === null || Number.isInteger(total), 'listagem relacionada sem total válido');
    return total === null ? 'total nulo' : `total ${fmt(total)}`;
  };
  return `edital: arquivos (${count(arquivos)}), histórico (${count(historicoEdital)}); contrato: histórico (${count(historicoContrato)})`;
});

// Reserva tempo no job de 30 minutos para setup, relatório e registro de falhas.
const budgetMinutes = 24;
const timer = setTimeout(
  () => deadline.abort(new Error(`Prazo global de ${budgetMinutes} minutos esgotado.`)),
  budgetMinutes * 60000
);
try {
  const { report, summary, exitCode } = await runChecks(
    checks,
    runtime,
    signal,
    ({ name, status, detail }, seconds) => {
      const label = status === 'ok' ? 'PASS' : status === 'falhou' ? 'FAIL' : 'SKIP';
      console.log(`${label} ${name}${detail ? ` — ${detail}` : ''}`);
      if (status !== 'não executada') console.log(`TIME ${name}: ${seconds.toFixed(1)} s`);
    }
  );
  if (process.env.CONTRATOS_PNCP_REPORT) await writeFile(process.env.CONTRATOS_PNCP_REPORT, report + '\n');
  console.log(`\n${summary}`);
  process.exitCode = exitCode;
} finally {
  clearTimeout(timer);
}
