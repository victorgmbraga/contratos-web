import test from 'node:test';
import assert from 'node:assert/strict';
import { identity, project } from '../src/adapter.js';
import { validateDomains, validateFilters, validateQuery, validateQueryForSchema } from '../src/validation.js';
import { schema } from '../src/schema.js';
import { config, document, service, query, json, csvBytes } from './helpers.js';

test('SEARCH-01: resposta com _doc e document_type=edital funciona em busca e CSV', async () => {
  const s = service([document(1)]);
  {
    const result = await s.service.execute(query());
    assert.equal(result.total, 1);
    assert.equal(result.data[0].tipo_documento, 'edital');
    assert.equal(result.data[0]._identity, 'edital:test-1');
    assert.equal(result.data[0]._raw.doc_type, '_doc');
    assert.equal(result.data[0]._raw.document_type, 'edital');
  }
  const csv = csvBytes(await s.service.export(query()));
  assert.match(csv.toString('utf8'), /\r\n"1","edital","test-1"/);
  assert(s.requests.every(url => url.searchParams.get('tipos_documento') === 'edital'));
});

test('SEARCH-02: contrato em uma consulta de edital continua rejeitado com diagnóstico específico', async () => {
  const s = service([document(1, { document_type: 'contrato' })]);
  await assert.rejects(s.service.execute(query()), error => {
    assert.equal(error.code, 'INVALID_UPSTREAM');
    assert.equal(error.status, 502);
    assert.match(error.message, /document_type/);
    assert.equal(error.details.field, 'document_type');
    assert.equal(error.details.expected_document_type, 'edital');
    assert.deepEqual(error.details.received_document_types, ['contrato']);
    return true;
  });
});

test('SEARCH-03: não inferir tipo funcional a partir de doc_type quando document_type é ausente ou inválido', async () => {
  for (const document_type of [undefined, null, {}, ['edital'], false, 1, '']) {
    const s = service([document(1, { doc_type: 'edital', document_type })]);
    await assert.rejects(
      s.service.execute(query()),
      error => error.code === 'INVALID_UPSTREAM' && error.details.field === 'document_type'
    );
  }
});

test('SEARCH-04: excesso de documentos mantém validação de tamanho independente do tipo', async () => {
  const items = Array.from({ length: 11 }, (_, i) => document(i + 1));
  const s = service([], { handler: () => json({ items, total: 11 }) });
  await assert.rejects(s.service.execute(query()), error => {
    assert.equal(error.code, 'INVALID_UPSTREAM');
    assert.match(error.message, /tamanho solicitado/);
    assert.deepEqual(error.details, { requested_size: 10, received_size: 11 });
    return true;
  });
});

test('SEARCH-05: tipo projetado e identidade usam document_type; _doc permanece só no original', () => {
  const edital = document(1),
    contrato = document(1, { document_type: 'contrato' });
  assert.equal(identity(edital), 'edital:test-1');
  assert.equal(identity(contrato), 'contrato:test-1');
  assert.equal(project(edital).tipo_documento, 'edital');
  assert.equal(identity(document(1, { document_type: undefined })), null);
  assert.throws(
    () => project(document(1, { document_type: {} })),
    error => error.code === 'INVALID_UPSTREAM'
  );
});

test('Busca conserva a página com identidade conflitante e CSV mantém validação estrita nos dois escopos', async () => {
  const conflict = document(2, {
    item_url: '/compras/00000000000000/2026/1',
    link_sistema_origem: 'https://example.test/edital/1'
  });
  const s = service([document(1, { item_url: '/compras/00000000000000/2026/1' }), conflict]).service;
  const result = await s.execute(query());
  assert.equal(result.total, 2);
  assert.deepEqual(
    result.data.map(row => row.objeto_compra),
    ['Objeto 1', 'Objeto 2']
  );
  assert.deepEqual(
    result.warnings.map(warning => warning.code),
    ['IDENTITY_CONFLICT']
  );
  const [valid, flagged] = result.data;
  assert.equal(valid._document.sequencial, '1');
  assert.equal(valid.url_pncp, 'https://pncp.gov.br/app/editais/00000000000000/2026/1');
  assert.equal(flagged._identity_conflict, true);
  assert.equal(flagged._document, null);
  assert.equal(flagged._purchase, null);
  assert.equal(flagged.url_pncp, null);
  assert.equal(flagged.link_sistema_origem, null);
  for (const scope of ['page', 'all'])
    await assert.rejects(s.export(query(), undefined, undefined, { scope }), { code: 'INVALID_UPSTREAM' });
  await assert.rejects(service([{ ...conflict, valor_total_estimado: false }]).service.execute(query()), {
    code: 'INVALID_UPSTREAM',
    message: /Campo monetário/
  });
});

test('Busca e CSV detectam divergência entre controle e URL mesmo sem o sequencial indexado', async () => {
  const incomplete = document(1, {
    numero_sequencial: null,
    numero_controle_pncp: '00000000000000-1-000001/2026',
    link_sistema_origem: 'https://example.test/edital/1'
  });
  const s = service([
    { ...incomplete, item_url: '/compras/00000000000000/2026/0002' },
    {
      ...incomplete,
      id: '3',
      numero_controle_pncp: '00000000000000-1-000003/2026',
      item_url: '/compras/00000000000000/2026/0003/'
    }
  ]).service;
  const result = await s.execute(query());
  assert.equal(result.total, 2);
  assert.deepEqual(
    result.warnings.map(warning => warning.code),
    ['IDENTITY_CONFLICT']
  );
  const [conflict, consistent] = result.data;
  assert.equal(conflict.objeto_compra, 'Objeto 1');
  assert.equal(conflict._identity_conflict, true);
  assert.equal(conflict._document, null);
  assert.equal(conflict._purchase, null);
  assert.equal(conflict.url_pncp, null);
  assert.equal(conflict.link_sistema_origem, null);
  assert.equal(consistent._identity_conflict, undefined);
  assert.equal(consistent._document, null);
  assert.equal(consistent.url_pncp, 'https://pncp.gov.br/app/editais/00000000000000/2026/0003/');
  for (const scope of ['page', 'all'])
    await assert.rejects(s.export(query(), undefined, undefined, { scope }), { code: 'INVALID_UPSTREAM' });
});

test('Busca e CSV comparam os componentes disponíveis quando o índice está incompleto', async () => {
  const cnpj = '00000000000000',
    other = '00509968000148';
  const incomplete = document(1, { numero_sequencial: null, numero_controle_pncp: null });
  const s = service([
    { ...incomplete, item_url: `/compras/${other}/2026/1` },
    { ...incomplete, item_url: `/compras/${cnpj}/2025/1` },
    { ...incomplete, item_url: `/contratos/${cnpj}/2026/1` },
    { ...incomplete, orgao_cnpj: null, numero_sequencial: '2', item_url: `/compras/${cnpj}/2026/1` },
    { ...incomplete, numero_controle_pncp: `${other}-1-000001/2026` },
    { ...incomplete, item_url: `/compras/${cnpj}/2026/0001/` }
  ]).service;
  const result = await s.execute(query());
  const consistent = result.data.at(-1);
  assert.equal(result.data.length, 6);
  assert(result.data.slice(0, -1).every(row => row._identity_conflict && row.url_pncp === null));
  assert(result.data.every(row => row._document === null));
  assert.equal(consistent._identity_conflict, undefined);
  assert.equal(consistent.url_pncp, `https://pncp.gov.br/app/editais/${cnpj}/2026/0001/`);
  await assert.rejects(s.export(query(), undefined, undefined, { scope: 'page' }), { code: 'INVALID_UPSTREAM' });
});

test('SEARCH-07: arrays esparsos e normativos acima do limite são rejeitados na validação', () => {
  const cfg = config(),
    catalog = schema(cfg);
  const holeOnly = new Array(1);
  // eslint-disable-next-line no-sparse-arrays
  const withHole = [, '1'];
  for (const sparse of [holeOnly, withHole]) {
    assert.throws(() => validateFilters({ modalidades: sparse }, cfg), { code: 'INVALID_TYPE' });
    assert.throws(() => validateQuery(query({ pncp_filters: { modalidades: sparse } }), cfg), {
      code: 'INVALID_TYPE'
    });
    assert.throws(() => validateQueryForSchema(query({ pncp_filters: { modalidades: sparse } }), catalog), {
      code: 'INVALID_TYPE'
    });
    assert.throws(() => validateDomains('edital', sparse, null, cfg), { code: 'INVALID_DOMAIN' });
  }
  assert.throws(() => validateDomains('edital', ['1'.repeat(257)], null, cfg), { code: 'INVALID_DOMAIN' });
  assert.doesNotThrow(() => validateDomains('edital', ['1'.repeat(256)], null, cfg));
});

test('Erros de valor de filtro indicam o campo para o painel mostrar e focar', () => {
  for (const [name, value, code] of [
    ['codigo_ibge', '530010', 'INVALID_DOMAIN'],
    ['resultado_percentual_desconto_min', '101', 'INVALID_DOMAIN'],
    ['data_publicacao_inicio', '10000-01-01', 'INVALID_DATE']
  ])
    assert.throws(() => validateFilters({ [name]: value }, config(), 'edital'), { code, details: { field: name } });
});
