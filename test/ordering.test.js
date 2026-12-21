import test from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '../src/schema.js';
import { validateQuery } from '../src/validation.js';
import { readQueryUrl, writeQueryUrl } from '../src/browser/query-url.js';
import { config, document, service, query, csvBytes } from './helpers.js';

// Opções oferecidas por ResultPanel.setOrder no portal oficial do PNCP.
const expected = {
  irp: ['-data', 'data', 'relevancia', 'numero_controle_pncp'],
  pcaorgao: ['-data', 'data', 'relevancia'],
  edital: ['-data', 'data', 'relevancia', 'numero_controle_pncp', '-valor_total_estimado'],
  ata: ['-data', 'data', 'relevancia'],
  contrato: [
    '-data',
    'data',
    'relevancia',
    'numero_contratacao',
    'numero_controle_pncp',
    'data_inicio_vigencia',
    'valor_global'
  ]
};
const catalog = schema(config()),
  base = 'https://example.test/contratos-web/';

test('ORDER-01: catálogo publica as opções oficiais por documento e seus rótulos', () => {
  assert.deepEqual(catalog.orders_by_document, expected);
  assert.deepEqual(catalog.orders, expected.edital);
  for (const order of new Set(Object.values(expected).flat()))
    assert.equal(typeof catalog.order_labels[order], 'string');
});

test('ORDER-02: critérios válidos preservam o código nativo em consultas e URLs', () => {
  for (const [document_type, orders] of Object.entries(expected))
    for (const order of orders)
      for (const q of order === 'relevancia' ? ['', '   ', 'software'] : ['']) {
        const input = validateQuery(query({ document_type, order, q }), config());
        assert.equal(input.order, order);
        const href = writeQueryUrl(base, input, catalog);
        assert.equal(new URL(href).searchParams.get('ordenacao'), order);
        assert.deepEqual(readQueryUrl(href, catalog, 10), input);
      }
});

test('ORDER-03: ordenação incompatível é rejeitada antes da rede, inclusive no CSV e nos links', async () => {
  const s = service([]),
    orders = new Set([...Object.values(expected).flat(), 'valor', '-valor']);
  for (const [document_type, allowed] of Object.entries(expected))
    for (const order of orders) {
      if (allowed.includes(order)) continue;
      for (const method of ['execute', 'export'])
        await assert.rejects(
          s.service[method](query({ document_type, order })),
          error => error.code === 'INVALID_ORDER'
        );
      assert.throws(
        () => readQueryUrl(`${base}?tipos_documento=${document_type}&ordenacao=${order}`, catalog),
        error => error.code === 'INVALID_ORDER'
      );
    }
  assert.equal(s.requests.length, 0);
});

test('ORDER-04: ordenações nativas chegam ao PNCP sem reordenar a página ou o CSV localmente', async () => {
  for (const [document_type, orders] of Object.entries(expected))
    for (const order of ['relevancia', ...orders.slice(3)]) {
      const docs = [3, 1, 2].map(index =>
          document(index, { document_type, title: `Registro ${index}`, ano: String(2020 + index) })
        ),
        s = service(docs);
      const result = await s.service.execute(query({ document_type, order }));
      assert.deepEqual(
        result.data.map(row => row.titulo),
        document_type === 'pcaorgao' ? ['PCA 2023', 'PCA 2021', 'PCA 2022'] : ['Registro 3', 'Registro 1', 'Registro 2']
      );
      assert.equal(result.effective_filters.ordenacao, order);
      const exported = await s.service.export(query({ document_type, order })),
        csv = csvBytes(exported).toString('utf8');
      const titles = result.data.map(row => csv.indexOf(row.titulo));
      assert(titles[0] >= 0 && titles[0] < titles[1] && titles[1] < titles[2]);
      for (const request of s.requests) {
        assert.equal(request.searchParams.get('tipos_documento'), document_type);
        assert.equal(request.searchParams.get('ordenacao'), order);
      }
    }
});
