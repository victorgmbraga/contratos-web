import test from 'node:test';
import assert from 'node:assert/strict';
import { csvBytes, query, service, json } from './helpers.js';
import { demoFetch, demoIrp } from './demo-fixtures.js';
import { fullExport } from '../src/full-export.js';

const doc = { type: 'irp', cnpj: demoIrp.orgao_cnpj, ano: '2026', sequencial: '3' };
const input = query({ document_type: doc.type });
const fixture = (override = () => null) => service([demoIrp], { handler: url => override(url) ?? demoFetch(url) });
const run = async s =>
  JSON.parse(csvBytes(await fullExport(s, input, new AbortController().signal, 'irp'))).documentos[0];

test('IRP envia prazo, município do PNCP e adesão, com identidade e colunas próprias no CSV', async () => {
  const { service: s, requests } = fixture();
  const {
    data: [row]
  } = await s.execute({
    ...input,
    status: 'vigente',
    pncp_filters: { municipios: ['3341'], data_fim_vigencia_inicio: '2026-11-01', permite_adesao: false }
  });
  const params = requests[0].searchParams;
  assert.equal(params.get('status'), 'vigente');
  assert.equal(params.get('municipios'), '3341');
  assert.equal(params.get('data_fim_vigencia_inicio'), '2026-11-01');
  assert.equal(params.get('permite_adesao'), 'false');
  assert.deepEqual(row._document, doc);
  assert.equal(row.url_pncp, 'https://pncp.gov.br/app/irp/00000000000000/2026/3');
  assert.equal(row.prazo_manifestacao_interesse, demoIrp.prazo_manifestacao_interesse);
  assert.equal(row.tipo_item_irp, 'Material');
  const csv = csvBytes(await s.export(input)).toString();
  assert.match(csv, /2026-11-09T17:30/);
  assert.match(csv, /"Material"/);
  await assert.rejects(s.execute({ ...input, status: 'recebendo_proposta' }), { code: 'INVALID_STATUS' });
  await assert.rejects(s.execute({ ...input, pncp_filters: { data_assinatura_inicio: '2026-01-01' } }), {
    code: 'DOCUMENT_FILTER_UNAVAILABLE'
  });
  const conflict = service([{ ...demoIrp, item_url: '/irp/00000000000000/2026/4' }]).service;
  assert.equal((await conflict.execute(input)).data[0]._identity_conflict, true);
});

test('IRP exporta seus itens sem valores sigilosos, links de arquivos e eventos', async () => {
  const { service: s, requests } = fixture();
  const entry = await run(s);
  assert.deepEqual(entry.erros, []);
  assert.equal(entry.detalhes.objeto, demoIrp.description);
  const { itens, historico } = entry.listagens;
  assert.equal(itens.length, 11);
  const value = item => item.fields.find(f => f.field === 'valorUnitarioEstimado')?.value;
  assert.equal(value(itens[0]), undefined);
  assert.equal(value(itens[1]), '15.3500');
  assert.match(entry.arquivos[0].url, /\/irp\/2026\/3\/arquivos\/1$/);
  assert.equal(historico[0].nome, 'Item 1');
  assert.ok(!requests.some(u => /compras|resultados/.test(u.pathname)));
});

test('IRP rejeita respostas de outro documento e itens sem número válido', async () => {
  for (const [resource, changes] of Object.entries({
    detalhes: { anoIrp: 2025 },
    arquivos: { sequencialIrp: 8 },
    historico: { irpOrgaoCnpj: '11111111111111' },
    itens: { numeroItem: 0 }
  })) {
    const { service: s } = fixture(async url => {
      const response = await demoFetch(url);
      if (!url.pathname.endsWith(resource === 'detalhes' ? '/3' : '/' + resource)) return response;
      const record = await response.json();
      Object.assign(Array.isArray(record) ? record[0] : record, changes);
      return json(record);
    });
    await assert.rejects(resource === 'detalhes' ? s.documentDetails(doc) : s.documentRelated(doc, resource, 1, 10), {
      code: 'INVALID_UPSTREAM'
    });
  }
});

test('falha no histórico da IRP mantém o restante do JSON com aviso da seção', async () => {
  const { service: s } = fixture(u => (u.pathname.endsWith('/historico') ? new Response('', { status: 503 }) : null));
  const entry = await run(s);
  assert.deepEqual(
    entry.erros.map(e => e.secao),
    ['historico']
  );
  assert.equal(entry.listagens.historico, undefined);
  assert.equal(entry.listagens.itens.length, 11);
  assert.equal(entry.arquivos.length, 1);
});
