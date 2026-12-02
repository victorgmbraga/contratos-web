import test from 'node:test';
import assert from 'node:assert/strict';
import { json, service } from './helpers.js';
import { MAX_ITEM_RESULTS } from '../src/pncp-core.js';
import { price, differenceText, supplierText, renderItemResults } from '../public/item-results.js';

const purchase = { cnpj: '00394452000103', ano: '2026', sequencial: '21678' };
const raw = body => new Response(body, { headers: { 'Content-Type': 'application/json' } });

test('RESULTS-01: consulta o resultado do item e preserva os decimais do PNCP como texto', async () => {
  const s = service([], {
    handler: url =>
      url.pathname.endsWith('/itens/3/resultados')
        ? raw(
            '[{"sequencialResultado":1,"nomeRazaoSocialFornecedor":" PTN Ltda ","niFornecedor":"41358941000189","tipoPessoa":"PJ","quantidadeHomologada":2.00000,"valorUnitarioHomologado":9007199254740993.1234,"valorTotalHomologado":1E+3,"percentualDesconto":0.0000,"ordemClassificacaoSrp":1,"dataResultado":"2026-10-14","dataCancelamento":null,"moedaEstrangeira":null}]'
          )
        : null
  });
  const result = await s.service.itemResults(purchase, 3);
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0].pathname, '/api/pncp/v1/orgaos/00394452000103/compras/2026/21678/itens/3/resultados');
  assert.equal(result.total, 1);
  assert.deepEqual(result.data[0], {
    sequencial: '1',
    situacao: null,
    fornecedor: 'PTN Ltda',
    fornecedor_ni: '41358941000189',
    tipo_pessoa: 'PJ',
    porte: null,
    ordem_classificacao_srp: '1',
    quantidade_homologada: '2.00000',
    valor_unitario_homologado: '9007199254740993.1234',
    valor_total_homologado: '1000',
    percentual_desconto: '0.0000',
    moeda_estrangeira: null,
    valor_nominal_moeda_estrangeira: null,
    data_resultado: '2026-10-14',
    data_cancelamento: null,
    motivo_cancelamento: null
  });
});

test('RESULTS-02: item sem resultado (204) é lista vazia; formatos inesperados são rejeitados', async () => {
  const empty = service([], { handler: () => new Response(null, { status: 204 }) });
  assert.deepEqual((await empty.service.itemResults(purchase, 1)).data, []);
  for (const body of [
    null,
    {},
    [1],
    [[]],
    [{ valorUnitarioHomologado: 'abc' }],
    [{ nomeRazaoSocialFornecedor: { nome: 'x' } }],
    Array.from({ length: MAX_ITEM_RESULTS + 1 }, () => ({}))
  ]) {
    const s = service([], { handler: () => json(body) });
    await assert.rejects(s.service.itemResults(purchase, 1), error => error.code === 'INVALID_UPSTREAM');
  }
});

test('itemResults aceita numeroItem equivalente ou ausente e rejeita registros de outro item', async () => {
  const compatible = [
    { numeroItem: 3, sequencialResultado: 1 },
    { numeroItem: '003', sequencialResultado: 2 },
    { sequencialResultado: 3 }
  ];
  const matching = service([], { handler: () => json(compatible) });
  const result = await matching.service.itemResults(purchase, 3);
  assert.deepEqual(
    result.data.map(record => record.sequencial),
    ['1', '2', '3']
  );

  for (const numeroItem of [4, '004', null, '3.0', true, { value: 3 }, '9007199254740993']) {
    const s = service([], { handler: () => json([...compatible, { numeroItem }]) });
    await assert.rejects(s.service.itemResults(purchase, 3), {
      code: 'INVALID_UPSTREAM',
      status: 502,
      details: { field: 'numeroItem' }
    });
  }
});

test('Sequenciais de resultados são únicos sem perder zeros ou precisão na representação original', async () => {
  const rows = [{ sequencialResultado: 1 }, { sequencialResultado: '0002' }, {}, { sequencialResultado: null }];
  const matching = service([], { handler: () => json(rows) });
  assert.deepEqual(
    (await matching.service.itemResults(purchase, 3)).data.map(row => row.sequencial),
    ['1', '0002', null, null]
  );
  for (const body of [
    '[{"sequencialResultado":1},{"sequencialResultado":"0001"}]',
    '[{"sequencialResultado":9007199254740993},{"sequencialResultado":"009007199254740993"}]',
    '[{"sequencialResultado":"1.0"},{"sequencialResultado":"1.0"}]',
    '[{"sequencialResultado":"0"}]',
    '[{"sequencialResultado":"abc"}]',
    '[{"sequencialResultado":""}]',
    '[{"sequencialResultado":"   "}]'
  ]) {
    const s = service([], { handler: () => raw(body) });
    await assert.rejects(s.service.itemResults(purchase, 3), {
      code: 'INVALID_UPSTREAM',
      status: 502,
      details: { field: 'sequencialResultado' }
    });
  }
});

test('RESULTS-03: identidade e número do item são validados antes da rede', async () => {
  const s = service([], { handler: () => json([]) });
  for (const [document, item] of [
    [purchase, 0],
    [purchase, 1.5],
    [purchase, '1'],
    [{ ...purchase, cnpj: '1' }, 1],
    [{ ...purchase, type: 'contrato' }, 1]
  ])
    await assert.rejects(s.service.itemResults(document, item));
  assert.equal(s.requests.length, 0);
});

test('RESULTS-04: preço, diferença para o estimado e fornecedor como exibidos', () => {
  assert.equal(price('1000.0000'), 'R$ 1.000,00');
  assert.equal(price('0.1234'), 'R$ 0,1234');
  assert.equal(price('12'), 'R$ 12,00');
  assert.equal(price(null), '—');
  assert.equal(differenceText('1000.0000', '1719.81'), '41,9% abaixo do estimado');
  assert.equal(differenceText('1900.1234', '1719.81'), '10,5% acima do estimado');
  assert.equal(differenceText('100', '100.00'), 'Igual ao estimado');
  assert.equal(differenceText('0.05', '0.1'), '50,0% abaixo do estimado');
  assert.equal(differenceText('99.95', '100'), '0,1% abaixo do estimado');
  assert.equal(differenceText('99.94', '100'), '0,1% abaixo do estimado');
  assert.equal(differenceText('100.05', '100'), '0,1% acima do estimado');
  assert.equal(differenceText('100.01', '100.00'), 'Menos de 0,1% acima do estimado');
  assert.equal(differenceText('100.049', '100'), 'Menos de 0,1% acima do estimado');
  assert.equal(differenceText('1', '3'), '66,7% abaixo do estimado');
  assert.equal(differenceText('0', '3'), '100,0% abaixo do estimado');
  assert.equal(differenceText('9007199254740993.5', '9007199254740993'), 'Menos de 0,1% acima do estimado');
  assert.equal(differenceText('9007199254740993', '9007199254740993.5'), 'Menos de 0,1% abaixo do estimado');
  for (const [a, b] of [
    ['10', '0'],
    ['10', null],
    [null, '10'],
    ['10', '-5'],
    ['10', 'abc']
  ])
    assert.equal(differenceText(a, b), null);
  assert.equal(
    supplierText({ fornecedor: 'A', tipo_pessoa: 'PJ', fornecedor_ni: '41358941000189' }),
    'A · CNPJ 41.358.941/0001-89'
  );
  assert.equal(supplierText({ fornecedor: 'B', tipo_pessoa: 'PF', fornecedor_ni: '12345678909' }), 'B · Pessoa física');
  assert.equal(supplierText({ fornecedor: null, tipo_pessoa: 'PE', fornecedor_ni: 'X1' }), 'Fornecedor não informado');
  const el = (tag, text, className) => ({
    tag,
    textContent: text ?? '',
    className,
    children: [],
    append(...nodes) {
      this.children.push(...nodes);
    }
  });
  const list = renderItemResults(el, [{ fornecedor: 'Empresa X', tipo_pessoa: 'PJ' }], null);
  assert(!list.children[0].children.some(child => /Cancelado/.test(child.textContent)));
  const tinyDifference = renderItemResults(el, [{ valor_unitario_homologado: '99.99' }], '100.00');
  const fields = tinyDifference.children[0].children.find(child => child.tag === 'dl').children;
  const comparison = fields.find(field => field.children[0].textContent === 'Comparação com o estimado');
  assert.equal(comparison.children[1].textContent, 'Menos de 0,1% abaixo do estimado');
  // Maior desconto: o percentual homologado aparece; a data vazia do PNCP (0001-01-01) não.
  const [discount] = renderItemResults(
    el,
    [
      {
        percentual_desconto: '1.2300',
        valor_unitario_homologado: '0.0000',
        data_cancelamento: '0001-01-01T00:00:00',
        motivo_cancelamento: 'Erro'
      }
    ],
    '100.00'
  ).children;
  const discountFields = discount.children.find(child => child.tag === 'dl').children;
  assert.equal(
    discountFields.find(field => field.children[0].textContent === 'Desconto homologado').children[1].textContent,
    '1,23%'
  );
  assert.equal(
    discountFields.find(field => field.children[0].textContent === 'Comparação com o estimado').children[1].textContent,
    '—'
  );
  assert(discount.children.some(child => child.textContent === 'Cancelado: Erro'));
  // Resultado ativo com a data vazia do PNCP não é cancelado; desconto de 0% aparece em julgamento por desconto.
  const [active] = renderItemResults(
    el,
    [
      {
        situacao: 'Informado',
        percentual_desconto: '0.0000',
        valor_unitario_homologado: '0.0000',
        data_cancelamento: '0001-01-01T00:00:00'
      }
    ],
    '940220.50',
    true
  ).children;
  assert(!active.children.some(child => /Cancelado/.test(child.textContent)));
  const activeFields = Object.fromEntries(
    active.children
      .find(child => child.tag === 'dl')
      .children.map(f => [f.children[0].textContent, f.children[1].textContent])
  );
  assert.equal(activeFields['Desconto homologado'], '0%');
  assert.equal(activeFields['Comparação com o estimado'], '—');
});
