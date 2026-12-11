import test from 'node:test';
import assert from 'node:assert/strict';
import { json, service } from './helpers.js';
import { differenceText } from '../public/item-results.js';

const purchase = { cnpj: '14136816000151', ano: '2026', sequencial: '16' };
const items = total =>
  Array.from({ length: total }, (_, i) => ({ numeroItem: i + 1, descricao: `Item ${i + 1}`, materialOuServico: 'M' }));
function detailsFixture(total) {
  const data = items(total);
  return service([], {
    itemQuantity: total,
    handler: url =>
      url.pathname.endsWith('/itens')
        ? json(
            data.slice(
              (Number(url.searchParams.get('pagina')) - 1) * Number(url.searchParams.get('tamanhoPagina')),
              Number(url.searchParams.get('pagina')) * Number(url.searchParams.get('tamanhoPagina'))
            )
          )
        : null
  });
}

test('DETAILS-COUNT-01: zero, página curta e múltiplos exatos terminam pelo total sem página vazia', async () => {
  for (const total of [0, 1, 100, 109, 200, 201]) {
    const s = detailsFixture(total),
      pages = Math.max(1, Math.ceil(total / 100));
    for (let page = 1; page <= pages; page++) {
      const result = await s.service.details(purchase, page, 100);
      assert.equal(result.total_items, total);
      assert.equal(result.total_pages, pages);
      assert.equal(result.has_more, page < pages);
      assert.equal(result.complete, page === pages);
      assert.equal(result.data.length, Math.min(100, total - (page - 1) * 100));
      assert.equal(result.snapshot_guaranteed, false);
    }
    assert.equal(s.requests.filter(url => url.pathname.endsWith('/quantidade')).length, pages);
    assert.equal(s.requests.filter(url => url.pathname.endsWith('/itens')).length, total === 0 ? 0 : pages);
    assert(s.requests.every(url => url.pathname.includes('/orgaos/14136816000151/compras/2026/16/itens')));
  }
});

test('DETAILS-COUNT-02: respeita o tamanho solicitado e rejeita página além do total sem buscar itens', async () => {
  const s = detailsFixture(109),
    last = await s.service.details(purchase, 11, 10);
  assert.equal(last.data.length, 9);
  assert.equal(last.total_pages, 11);
  assert.equal(last.has_more, false);
  const before = s.requests.length;
  await assert.rejects(
    s.service.details(purchase, 12, 10),
    error => error.code === 'PAGE_OUT_OF_RANGE' && error.details.last_page === 11 && error.details.total_items === 109
  );
  assert.equal(s.requests.length, before + 1);
  assert(s.requests.at(-1).pathname.endsWith('/quantidade'));

  const empty = detailsFixture(0);
  await assert.rejects(
    empty.service.details(purchase, 2, 100),
    error => error.code === 'PAGE_OUT_OF_RANGE' && error.details.last_page === 1 && error.details.total_items === 0
  );
  assert.equal(empty.requests.length, 1);
  assert(empty.requests[0].pathname.endsWith('/quantidade'));
});

test('DETAILS-COUNT-03: quantidade inválida ou indisponível não é interpretada como zero', async () => {
  for (const value of [null, -1, 1.5, true, {}, [], { quantidade: 109 }, 9007199254740992]) {
    const s = service([], { handler: url => (url.pathname.endsWith('/quantidade') ? json(value) : null) });
    await assert.rejects(s.service.details(purchase, 1, 100), error => error.code === 'INVALID_UPSTREAM');
    assert.equal(s.requests.length, 1);
  }
  for (const status of [204, 404, 503]) {
    const s = service([], { handler: () => new Response(null, { status }) });
    await assert.rejects(s.service.details(purchase, 1, 100), error =>
      ['INVALID_UPSTREAM', 'PNCP_HTTP_ERROR', 'PNCP_UNAVAILABLE'].includes(error.code)
    );
    assert.equal(s.requests.length, 1);
  }
});

test('DETAILS-COUNT-04: divergência entre quantidade e página exige atualizar sem declarar fim', async () => {
  for (const pageItems of [[], items(8), items(10)]) {
    const s = service([], { itemQuantity: 109, items: () => pageItems });
    await assert.rejects(s.service.details(purchase, 2, 100), error => error.code === 'SOURCE_CHANGED');
  }
});

test('DETAILS-COUNT-05: toda consulta relê a quantidade e usa o orçamento da operação', async () => {
  let total = 109;
  const s = service([], {
    handler: url =>
      url.pathname.endsWith('/quantidade')
        ? json(total)
        : url.pathname.endsWith('/itens')
          ? json(items(total).slice(100))
          : null
  });
  assert.equal((await s.service.details(purchase, 2, 100)).total_items, 109);
  total = 100;
  await assert.rejects(
    s.service.details(purchase, 2, 100),
    error => error.code === 'PAGE_OUT_OF_RANGE' && error.details.last_page === 1
  );
  const limited = service([], {}, { PNCP_MAX_REQUESTS_PER_OPERATION: 1 });
  await assert.rejects(limited.service.details(purchase, 1, 100), error => error.code === 'REQUEST_BUDGET');
  assert.equal(limited.requests.length, 1);
});

test('Detalhes detectam números repetidos na página sem arredondar inteiros grandes', async () => {
  const s = service([], {
    itemQuantity: 12,
    items: () => [...items(9), { numeroItem: '01' }],
    handler: url =>
      url.pathname.endsWith('/itens') && url.searchParams.get('pagina') === '2'
        ? new Response('[{"numeroItem":9007199254740992},{"numeroItem":9007199254740993}]', {
            headers: { 'Content-Type': 'application/json' }
          })
        : null
  });
  await assert.rejects(s.service.details(purchase, 1, 10), { code: 'SOURCE_CHANGED' });
  const second = await s.service.details(purchase, 2, 10);
  assert.deepEqual(
    second.data.map(item => item.numeroItem),
    ['9007199254740992', '9007199254740993']
  );
});

test('DETAILS-DECIMAL-01: decimais em notação científica na página de itens são normalizados sem derrubar a página por campos vazios ou não numéricos', async () => {
  const s = service([], {
    itemQuantity: 3,
    handler: url =>
      url.pathname.endsWith('/itens')
        ? new Response(
            '[{"numeroItem":1,"quantidade":5E-4,"valorUnitarioEstimado":1E-4,"valorTotal":5E-8},{"numeroItem":2,"quantidade":2,"valorUnitarioEstimado":"Sigiloso","valorTotal":""},{"numeroItem":3,"quantidade":true,"valorUnitarioEstimado":{"toString":null},"valorTotal":[]}]',
            {
              headers: { 'Content-Type': 'application/json' }
            }
          )
        : null
  });
  const [item, second, third] = (await s.service.details(purchase, 1, 10)).data;
  assert.equal(item.quantidade, '0.0005');
  assert.equal(item.valorUnitarioEstimado, '0.0001');
  assert.equal(item.valorTotal, '0.00000005');
  assert.equal(differenceText('0.00008', item.valorUnitarioEstimado), '20,0% abaixo do estimado');
  assert.equal(second.quantidade, '2');
  assert.equal(second.valorUnitarioEstimado, 'Sigiloso');
  assert.equal(second.valorTotal, null);
  assert.equal(third.quantidade, null);
  assert.equal(third.valorUnitarioEstimado, null);
  assert.equal(third.valorTotal, null);
});

test('Itens com orçamento sigiloso não exibem o zero do PNCP como valor estimado', async () => {
  const s = service([], {
    itemQuantity: 4,
    handler: url =>
      url.pathname.endsWith('/itens')
        ? new Response(
            '[{"numeroItem":1,"orcamentoSigiloso":true,"valorUnitarioEstimado":0,"valorTotal":0.0000},{"numeroItem":2,"orcamentoSigiloso":false,"valorUnitarioEstimado":0,"valorTotal":0},{"numeroItem":3,"orcamentoSigiloso":true,"temResultado":true,"valorUnitarioEstimado":0,"valorTotal":0},{"numeroItem":4,"orcamentoSigiloso":true,"valorUnitarioEstimado":0e-4,"valorTotal":0E+0}]',
            { headers: { 'Content-Type': 'application/json' } }
          )
        : null
  });
  const [secret, open, decided, scientific] = (await s.service.details(purchase, 1, 10)).data;
  assert.equal(secret.valorUnitarioEstimado, null);
  assert.equal(secret.valorTotal, null);
  assert.equal(open.valorUnitarioEstimado, '0');
  assert.equal(open.valorTotal, '0');
  // Com resultado, o PNCP não usa mais o zero como substituto.
  assert.equal(decided.valorUnitarioEstimado, '0');
  assert.equal(scientific.valorUnitarioEstimado, null);
  assert.equal(scientific.valorTotal, null);
});

test('DETAILS-RESULT-FLAG-01: temResultado aceita booleano, nulo ou ausência e rejeita outros tipos', async () => {
  const page = flag => {
    const item = { numeroItem: 1, descricao: 'Item 1' };
    if (flag !== undefined) item.temResultado = flag;
    return service([], { itemQuantity: 1, items: () => [item] });
  };
  for (const flag of [true, false, null, undefined]) {
    const [item] = (await page(flag).service.details(purchase, 1, 10)).data;
    assert.equal(item.temResultado, flag);
  }
  for (const flag of ['true', 'false', 1, 0, {}, []])
    await assert.rejects(
      page(flag).service.details(purchase, 1, 10),
      error => error.code === 'INVALID_UPSTREAM' && error.details.field === 'temResultado'
    );
});
