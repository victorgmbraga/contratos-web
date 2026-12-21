import test from 'node:test';
import assert from 'node:assert/strict';
import { config, csvBytes, query, service, json } from './helpers.js';
import { demoFetch, demoPlan } from './demo-fixtures.js';
import { schema } from '../src/schema.js';
import { readDetailUrl, writeDetailUrl } from '../src/browser/detail-url.js';
import { fullExport } from '../src/full-export.js';

const plan = { type: 'pcaorgao', cnpj: demoPlan.orgao_cnpj, ano: '2026' };
const unit = { ...plan, sequencial: '7' };
const input = query({ document_type: plan.type });
const fixture = (override = () => null) =>
  service([demoPlan], { handler: url => override(url) ?? demoFetch(url) }).service;

test('PCA por órgão e exercício tem filtros próprios, link canônico e CSV sem sequencial fictício', async () => {
  const catalog = schema(config());
  assert.deepEqual(
    catalog.capabilities
      .filter(c => !c.reserved && c.documents.includes(plan.type))
      .map(c => c.name)
      .sort(),
    ['anos', 'esferas', 'orgaos', 'poderes']
  );
  const s = fixture();
  const {
    data: [row]
  } = await s.execute({ ...input, pncp_filters: { anos: ['2026'] } });
  assert.deepEqual(row._document, plan);
  assert.equal(row.url_pncp, 'https://pncp.gov.br/app/pca/00000000000000/2026');
  assert.equal(row.valor_global, '110.00');
  assert.match(csvBytes(await s.export(input)).toString(), /"PCA 2026","2026".*"110.00"/);
  await assert.rejects(s.execute({ ...input, pncp_filters: { ufs: ['GO'] } }), { code: 'DOCUMENT_FILTER_UNAVAILABLE' });
  await assert.rejects(service([demoPlan, { ...demoPlan, id: 'other' }]).service.export(input), {
    code: 'SOURCE_CHANGED'
  });
  const conflict = service([{ ...demoPlan, item_url: '/pca/00000000000000/2025' }]).service;
  assert.equal((await conflict.execute(input)).data[0]._identity_conflict, true);
});

test('PCA separa as abas do órgão e da unidade nos links e nas consultas', async () => {
  for (const [document, tab] of [
    [plan, 'unidades'],
    [plan, 'categorias'],
    [unit, 'itens'],
    [unit, 'detalhes']
  ]) {
    const selection = { document, tab };
    assert.deepEqual(readDetailUrl(writeDetailUrl('https://example.test/', selection)), selection);
  }
  assert.throws(() => readDetailUrl('https://example.test/?detalhe=pcaorgao/00000000000000/2026&aba=itens'));
  assert.throws(() => readDetailUrl('https://example.test/?detalhe=pcaorgao/00000000000000/2026/0'));
  const s = fixture();
  await assert.rejects(s.documentRelated(unit, 'unidades', 1, 10), { code: 'NOT_FOUND' });
  await assert.rejects(s.documentRelated(plan, 'itens', 1, 10), { code: 'NOT_FOUND' });
  assert.match((await s.documentDetails(unit)).objeto, /Educação/);
  const last = await s.documentRelated(unit, 'itens', 2, 10);
  assert.equal(last.total, 11);
  assert.equal(last.data[0].sequencial, '11');
  assert.equal(last.has_more, false);
});

test('PCA preserva valores do índice e do consolidado, categorias e itens por unidade no JSON', async () => {
  const run = async s =>
    JSON.parse(csvBytes(await fullExport(s, input, new AbortController().signal, 'pca'))).documentos[0];
  const doc = await run(fixture());
  assert.deepEqual(doc.erros, []);
  assert.equal(doc.documento.valor_global, '110.00');
  assert.equal(doc.detalhes.fields.find(f => f.field === 'valorTotal').value, '120.0000');
  assert.equal(doc.listagens.categorias[0].fields[0].value, 'Material');
  const [record] = doc.listagens.unidades;
  assert.equal(record.sequencial, '7');
  assert.match(record.detalhes.objeto, /Educação/);
  assert.equal(record.itens.length, 11);
  assert.equal(record.itens[0].valorUnitario, '3.4500');
  const wrong = await run(
    fixture(u =>
      u.pathname.endsWith('/itens')
        ? json(Array(11).fill({ cnpj: plan.cnpj, anoPca: 2026, sequencialPca: 8, numeroItem: 1 }))
        : null
    )
  );
  assert.equal(wrong.erros[0].secao, 'unidades/7/itens');
  assert.equal(wrong.erros[0].codigo, 'INVALID_UPSTREAM');
  assert.equal(wrong.listagens.unidades[0].itens, undefined);
  const changed = fixture(u => (u.pathname.endsWith('/consolidado') ? json({ cnpj: plan.cnpj, anoPca: 2025 }) : null));
  await assert.rejects(changed.documentDetails(plan), { code: 'INVALID_UPSTREAM' });
});
