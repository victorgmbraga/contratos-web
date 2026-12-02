import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCnpj,
  formatCpf,
  formatCpfCnpj,
  createCellRenderer,
  time,
  date,
  brasiliaTime
} from '../public/format.js';

const node = (tag, text, className) => ({ tag, textContent: text, className, title: '' });

test('MASK-01: CNPJ de 14 dígitos recebe a máscara brasileira', () => {
  assert.equal(formatCnpj('01234567000189'), '01.234.567/0001-89');
  assert.equal(formatCnpj('01.234.567/0001-89'), '01.234.567/0001-89', 'máscara é idempotente');
  assert.equal(formatCnpj('01234567000189 - Órgão público'), '01.234.567/0001-89 - Órgão público');
  assert.equal(
    formatCnpj('01.234.567/0001-89 - Órgão público'),
    '01.234.567/0001-89 - Órgão público',
    'nome preservado e máscara idempotente'
  );
});

test('MASK-02: valores que não são CNPJ permanecem como vieram', () => {
  assert.equal(formatCnpj('123'), '123');
  assert.equal(formatCnpj('0000000000000'), '0000000000000');
  assert.equal(formatCnpj(null), null);
  assert.equal(formatCnpj(''), '');
});

test('MASK-03: campos CPF/CNPJ escolhem a máscara pelo tamanho', () => {
  assert.equal(formatCpfCnpj('12345678901'), '123.456.789-01');
  assert.equal(formatCpfCnpj('01234567000189'), '01.234.567/0001-89');
  assert.equal(formatCpfCnpj('123'), '123');
  assert.equal(formatCpf('01234567000189'), '01234567000189', 'CPF não mascara CNPJ');
});

test('MASK-04: células da tabela aplicam a máscara declarada na coluna', () => {
  const renderCell = createCellRenderer(node);
  assert.equal(
    renderCell('01234567000189', { field: 'orgao_cnpj', title: 'CNPJ do órgão', type: 'text', mask: 'cnpj' })
      .textContent,
    '01.234.567/0001-89'
  );
  assert.equal(
    renderCell('01234567000189', { field: 'id', title: 'ID', type: 'text' }).textContent,
    '01234567000189',
    'coluna sem máscara não altera'
  );
  assert.equal(renderCell(null, { field: 'orgao_cnpj', type: 'text', mask: 'cnpj' }).textContent, '—');
});

test('CHIPS-01: critérios ativos mostram datas e números no padrão brasileiro', async () => {
  const { filterValueText } = await import('../public/format.js');
  assert.equal(filterValueText({ name: 'data_publicacao_inicio', type: 'date' }, '2026-10-01'), '01/10/2026');
  assert.equal(filterValueText({ name: 'valor_total_estimado_min', type: 'decimal' }, '1000.5'), 'R$ 1.000,50');
  assert.equal(filterValueText({ name: 'resultado_percentual_desconto_min', type: 'decimal' }, '5.25'), '5,25%');
  assert.equal(filterValueText({ name: 'item_quantidade_min', type: 'decimal' }, '1500.5'), '1.500,5');
  assert.equal(filterValueText({ name: 'ordem_classificacao_max', type: 'integer' }, 1200), '1.200');
  assert.equal(filterValueText({ name: 'srp', type: 'boolean' }, false), 'Não');
  assert.equal(filterValueText({ name: 'codigo_ibge', type: 'text' }, '5300108'), '5300108');
  assert.equal(filterValueText(undefined, 'livre'), 'livre');
  assert.equal(time('2026-10-01'), '01/10/2026');
  assert.equal(time(null), '—');
});

test('CNPJ alfanumérico mantém as letras na identificação mista, fornecedor e links PNCP', async () => {
  const { supplierText } = await import('../public/item-results.js');
  const { controlDocument, controlLink, nativeDocumentPath } = await import('../src/document-details.js');
  const { readDetailUrl, writeDetailUrl } = await import('../src/browser/detail-url.js');
  const cnpj = '12ABC345000188',
    masked = '12.ABC.345/0001-88';
  assert.equal(formatCpfCnpj(cnpj), masked);
  assert.equal(formatCpfCnpj(masked), masked);
  assert.equal(formatCpf(cnpj), cnpj);
  assert.equal(
    supplierText({ tipo_pessoa: 'PJ', fornecedor: 'Empresa', fornecedor_ni: cnpj }),
    'Empresa · CNPJ ' + masked
  );
  const control = cnpj + '-1-000001/2026-000002';
  const document = controlDocument(control);
  assert.deepEqual(document, { type: 'ata', cnpj, ano: '2026', sequencial_compra: '1', sequencial: '2' });
  assert.equal(controlLink(control), 'https://pncp.gov.br/app/atas/' + cnpj + '/2026/1/2');
  assert.equal(nativeDocumentPath(document, ''), '/orgaos/' + cnpj + '/compras/2026/1/atas/2');
  const selection = { document, tab: 'detalhes' };
  assert.deepEqual(readDetailUrl(writeDetailUrl('https://example.test/', selection)), selection);
  assert.equal(controlDocument('12ABC3450001XY-1-000001/2026'), null);
});

test('FORMAT-01: tabela e painel exibem prazos publicados sem segundos e identificam o fuso', () => {
  const render = createCellRenderer((_tag, textContent) => ({ textContent }));
  for (const value of ['2026-11-18T08:30', '2026-11-18T08:30:00', '2026-11-18 08:30:00.123'])
    assert.equal(brasiliaTime(value), '18/11/2026 08:30 (horário de Brasília)');
  assert.equal(brasiliaTime('2026-11-18'), '18/11/2026');
  assert.equal(brasiliaTime(null), '—');
  for (const [value, zone] of [
    ['2026-11-18T08:30:00Z', 'UTC'],
    ['2026-11-18T08:30:00-03:00', '-03:00']
  ]) {
    const expected = '18/11/2026 08:30 (' + zone + ')';
    assert.equal(brasiliaTime(value), expected);
    assert.equal(render(value, { field: 'data_inicio_vigencia', type: 'datetime' }).textContent, expected);
  }
  // S29: datas e horários impossíveis ou com sufixo inválido preservam o texto original da fonte.
  for (const bad of [
    '2026-02-31T29:75:61-98:31',
    '2026-02-31T08:30:00z',
    '2026-02-31t08:30:00z',
    '2026-11-18T',
    '2026-11-18t',
    '2026-11-18T25:00:00',
    '2026-11-18T08:60:00',
    '2026-11-18T08:30:60',
    '2026-11-18T08:30:00-24:00',
    '2026-11-18T08:30:00+03:60'
  ]) {
    assert.equal(brasiliaTime(bad), bad, bad);
    assert.equal(time(bad), bad, bad);
  }
  assert.equal(brasiliaTime('2026-11-18t08:30:00z'), '18/11/2026 08:30 (UTC)');
  for (const badDate of ['2026-11-05indisponível', '2026-11-18T', '2026-02-31', '2026-02-31T10:00:00'])
    assert.equal(date(badDate), badDate, badDate);
  assert.equal(date('2026-11-05T10:00:00'), '05/11/2026');
  assert.equal(date('2026-11-05 10:00:00'), '05/11/2026');
});
