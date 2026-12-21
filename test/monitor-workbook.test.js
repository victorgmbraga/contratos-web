import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, inflateRawSync } from 'node:zlib';
import { createRuntime } from '../src/browser/runtime.js';
import { demoFetch, demoIrp } from './demo-fixtures.js';
import { config, query } from './helpers.js';
import { comparePage } from '../public/monitor.js';
import { deadlineSoon } from '../public/format.js';
import { indexedDocumentFields, recordFields } from '../src/document-details.js';

function unpack(result) {
  const data = Buffer.concat(result.chunks.map(chunk => Buffer.from(chunk)));
  const parts = {};
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  let pos = data.readUInt32LE(end + 16);
  for (let i = 0; i < data.readUInt16LE(end + 10); i++) {
    assert.equal(data.readUInt32LE(pos), 0x02014b50);
    const n = data.readUInt16LE(pos + 28),
      name = data.toString('utf8', pos + 46, pos + 46 + n);
    const offset = data.readUInt32LE(pos + 42);
    assert.equal(data.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + n;
    const body = data.subarray(start, start + data.readUInt32LE(pos + 20));
    const bytes = data.readUInt16LE(pos + 10) === 8 ? inflateRawSync(body) : body;
    assert.equal(data.readUInt32LE(pos + 16), crc32(bytes));
    parts[name] = bytes.toString();
    pos += 46 + n;
  }
  assert.equal(pos, end);
  return parts;
}
const run = async (format, input, requests = [], override = () => null) => {
  const runtime = createRuntime(config(), {
    fetcher: async url => {
      const u = new URL(url);
      requests.push(u.pathname);
      return override(u) ?? demoFetch(url);
    }
  });
  try {
    return await runtime.run('excel', 'fullExport', { format, query: query(input) });
  } finally {
    await runtime.close();
  }
};
test('Excel separa itens, resultados e arquivos vinculados aos editais', async () => {
  const result = await run('xlsx', { q: 'firewall' });
  assert.match(result.filename, /\.xlsx$/);
  assert.equal(result.metadata.errors, 0);
  const parts = unpack(result);
  for (const name of ['Documentos', 'Itens', 'Resultados', 'Arquivos', 'Listagens', 'Detalhes', 'Avisos'])
    assert.match(parts['xl/workbook.xml'], new RegExp('name="' + name + '"'));
  for (let i = 1; i <= 4; i++) assert.match(parts['xl/worksheets/sheet' + i + '.xml'], /00000000000000-1-000001\/2026/);
  assert.match(parts['xl/worksheets/sheet4.xml'], /https:\/\/pncp.gov.br/);
});
test('Excel de itens preserva unidade do PCA, sigilo da IRP e texto literal sem consultas extras', async () => {
  const requests = [];
  const items = 'xl/worksheets/sheet1.xml';
  const plans = unpack(await run('items', { document_type: 'pcaorgao' }, requests));
  assert.match(plans[items], /Caderno 11/);
  assert.match(plans[items], /sequencialPca/);
  const irp = unpack(
    await run('items', { document_type: 'irp' }, requests, u =>
      u.pathname.endsWith('/itens')
        ? Response.json(
            Array.from({ length: 11 }, (_, i) => ({
              numeroItem: i + 1,
              descricao: '=1+2 & <x>',
              indicadorValorSigiloso: i === 0,
              valorUnitarioEstimado: i === 0 ? '12345.67' : '10.00'
            }))
          )
        : null
    )
  );
  assert.match(irp[items], /=1\+2 &amp; &lt;x&gt;/);
  assert.doesNotMatch(irp[items], /<f>|12345.67/);
  assert.match(irp[items], /<v>10.00<\/v>/);
  assert(!requests.some(path => /historico|arquivos|valorescategoriaitem|\/consolidado$/.test(path)));
  await assert.rejects(run('items', { document_type: 'contrato' }), { code: 'INVALID_FORMAT' });
});
test('Excel sinaliza falha parcial e preserva documentos', async () => {
  const result = await run('xlsx', { document_type: 'irp' }, [], u =>
    u.pathname.endsWith('/historico') ? new Response('', { status: 503 }) : null
  );
  assert.equal(result.metadata.errors, 1);
  const parts = unpack(result);
  assert.match(parts['xl/worksheets/sheet1.xml'], new RegExp(demoIrp.numero_controle_pncp));
  assert.match(parts['xl/worksheets/sheet7.xml'], /historico/);
});
test('comparação da busca salva usa a identidade e ignora reordenação e conflitos', () => {
  const row = seq => ({
    _document: { type: 'irp', ano: '2026', cnpj: demoIrp.orgao_cnpj, sequencial: String(seq) },
    titulo: 'IRP ' + seq
  });
  const before = comparePage(null, [row(1), row(2)]);
  assert.deepEqual(before.changes, []);
  assert.deepEqual(comparePage(before.snapshot, [row(2), row(1)]).changes, []);
  const next = comparePage(before.snapshot, [
    { ...row(1), cancelado: true },
    row(3),
    { ...row(4), _identity_conflict: true }
  ]);
  assert.deepEqual(
    next.changes.map(c => c.label),
    ['Atualizado', 'Novo na página']
  );
});
test('prazos próximos respeitam Brasília, fuso explícito, datas inclusivas e o limite de sete dias', () => {
  const now = Date.parse('2026-12-21T15:00Z');
  for (const stamp of ['2026-12-21', '2026-12-21T12:00', '2026-12-28T15:00Z']) assert(deadlineSoon(stamp, now));
  for (const stamp of ['2026-12-21T11:59', '2026-12-28T15:01Z', '2026-02-31', null]) assert(!deadlineSoon(stamp, now));
});
test('item do PCA só abre edital quando há controle de compra válido', () => {
  const field = value => recordFields('itens', { numeroContratacao: value })[0];
  assert.equal(field('42/2026').document, undefined);
  assert.equal(field('00000000000000-2-000001/2026').document, undefined);
  assert.equal(field('00000000000000-1-000001/2026').document.type, 'edital');
});
test('edital com referência explícita ao PCA abre a unidade certa, sem inferir sequencial', () => {
  const field = value =>
    indexedDocumentFields({ document_type: 'edital', numero_controle_pncp_pca: value }).find(
      f => f.field === 'numero_controle_pncp_pca'
    );
  assert.deepEqual(field('00000000000000-0-000007/2026').document, {
    type: 'pcaorgao',
    cnpj: '00000000000000',
    ano: '2026',
    sequencial: '7'
  });
  assert.equal(field('00000000000000-0-000000/2026').document, undefined);
});
