import test from 'node:test';
import assert from 'node:assert/strict';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { demoFetch, demoRelated } from './demo-fixtures.js';
import { config } from './helpers.js';

const purchase = { cnpj: '00000000000000', ano: '2026', sequencial: '1' },
  purchase2025 = { ...purchase, ano: '2025' };
function fixture(handler = demoFetch) {
  const requests = [],
    cfg = config();
  const client = new PncpClient(cfg, {
    fetcher: (url, init) => {
      requests.push(new URL(url));
      return handler(url, init);
    }
  });
  return { requests, client, service: new QueryService(cfg, client) };
}
test('RELATED-01: as quatro listagens usam os serviços oficiais e mantêm paginação independente', async () => {
  const f = fixture();
  for (const resource of ['arquivos', 'atas', 'contratos', 'historico']) {
    const result = await f.service.related(purchase, resource, 1, 10);
    assert.equal(result.resource, resource);
    assert.equal(result.total, demoRelated(purchase, resource).length);
    assert.equal(result.data.length, Math.min(10, result.total));
    assert.equal(result.snapshot_guaranteed, false);
    assert.equal(result.source, 'pncp');
    if (result.has_more) {
      const last = await f.service.related(purchase, resource, 2, 10);
      assert.equal(last.data.length, 2);
      assert.equal(last.has_more, false);
      assert.equal(last.complete, true);
    }
  }
  const contracts = f.requests.find(u => u.pathname.includes('/contratos/contratacao/'));
  assert.equal(contracts.pathname, '/api/pncp/v1/orgaos/00000000000000/contratos/contratacao/2026/1');
  assert.equal(contracts.searchParams.get('tamanhoPagina'), '10');
  assert(f.requests.some(u => u.pathname.endsWith('/arquivos/quantidade')));
  assert(f.requests.some(u => u.pathname.endsWith('/historico/quantidade')));
  assert(!f.requests.some(u => u.pathname.includes('/itens') || u.pathname.includes('/api/search')));
});
test('RELATED-02: documentos, links de atas/contratos, cancelamento e histórico são projetados sem perder precisão', async () => {
  const f = fixture();
  const files = await f.service.related(purchase, 'arquivos', 1, 10);
  assert.match(files.data[0].titulo, /Edital/);
  assert.equal(files.data[0].tipo, 'Edital');
  assert.match(files.data[0].url, /\/compras\/2026\/1\/arquivos\/1$/);
  const atas = await f.service.related(purchase, 'atas', 1, 10);
  assert.equal(atas.data[0].url, 'https://pncp.gov.br/app/atas/00000000000000/2026/1/1');
  assert.equal(atas.data[2].data_cancelamento, '2026-10-01T12:00:00');
  const contracts = await f.service.related(purchase, 'contratos', 1, 10);
  assert.equal(contracts.data[0].url, 'https://pncp.gov.br/app/contratos/00000000000000/2026/1');
  assert.equal(contracts.data[1].valor_global, '9007199254740993.12345');
  const history = await f.service.related(purchase, 'historico', 1, 10);
  assert.equal(history.data[0].evento, 'Inclusão - Contratação');
  assert.equal(history.data[1].nome, 'Anexo 2');
  assert.equal(history.data[1].justificativa, 'Exigência Legal');
});
test('RELATED-08: listas vinculadas expõem órgão e unidade para unificação na interface', async () => {
  const f = fixture(() =>
    Response.json({
      data: [
        {
          numeroControlePNCP: '01234567000189-2-000001/2026',
          orgaoEntidade: { cnpj: '01234567000189', razaoSocial: 'Órgão X' },
          unidadeOrgao: { codigoUnidade: '0001', nomeUnidade: 'Unidade X' },
          anoContrato: 2026,
          sequencialContrato: 1,
          valorGlobal: '10.00'
        }
      ],
      totalRegistros: 1
    })
  );
  const row = (await f.service.related(purchase, 'contratos', 1, 10)).data[0];
  assert.deepEqual(
    [row.orgao_cnpj, row.orgao_nome, row.unidade_codigo, row.unidade_nome],
    ['01234567000189', 'Órgão X', '0001', 'Unidade X']
  );
});
test('A lista de contratos confere a contratação de origem quando o PNCP a informa', async () => {
  for (const [control, accepted] of [
    ['00000000000000-1-000001/2026', true],
    ['00000000000000-1-000002/2026', false],
    ['00000000000000-2-000001/2026', false],
    ['inválido', false]
  ]) {
    const f = fixture(() => Response.json({ data: [{ numeroControlePncpCompra: control }], totalRegistros: 1 }));
    const listing = f.service.related(purchase, 'contratos', 1, 10);
    if (accepted) assert.equal((await listing).total, 1);
    else await assert.rejects(listing, { code: 'INVALID_UPSTREAM' });
  }
});

test('RELATED-03: zero, HTTP 204 e HTTP 404 de contratos geram listas vazias; outras falhas permanecem erros', async () => {
  for (const resource of ['arquivos', 'atas', 'contratos', 'historico']) {
    const f = fixture(url => (url.endsWith('/quantidade') ? Response.json(0) : new Response(null, { status: 204 })));
    const result = await f.service.related(purchase, resource, 1, 10);
    assert.equal(result.total, 0);
    assert.deepEqual(result.data, []);
    assert.equal(result.has_more, false);
    assert.equal(f.requests.length, 1);
  }
  const missing = fixture(() => new Response(null, { status: 404 })),
    empty = await missing.service.related(purchase, 'contratos', 1, 10);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.data, []);
  assert.equal(empty.total_pages, 1);
  assert.equal(empty.has_more, false);
  assert.equal(empty.complete, true);
  await assert.rejects(
    missing.service.related(purchase, 'contratos', 2, 10),
    e => e.code === 'PAGE_OUT_OF_RANGE' && e.details.last_page === 1
  );
  for (const resource of ['arquivos', 'atas', 'historico']) {
    const f = fixture(() => new Response(null, { status: 404 }));
    await assert.rejects(f.service.related(purchase, resource, 1, 10), e => e.code === 'PNCP_HTTP_ERROR');
  }
  for (const status of [500, 503]) {
    const f = fixture(() => new Response(null, { status }));
    await assert.rejects(
      f.service.related(purchase, 'contratos', 1, 10),
      e => e.code === (status === 503 ? 'PNCP_UNAVAILABLE' : 'PNCP_HTTP_ERROR')
    );
  }
});
test('RELATED-04: contagem divergente, formato inválido e página fora do total não passam como sucesso', async () => {
  const responses = [
    { data: [], totalRegistros: 1 },
    { data: [null], totalRegistros: 1 },
    { data: {}, totalRegistros: 0 },
    { data: [], totalRegistros: -1 },
    { data: [{}], totalRegistros: 1, numeroPagina: 2 }
  ];
  for (const value of responses) {
    const f = fixture(() => Response.json(value));
    await assert.rejects(f.service.related(purchase, 'atas', 1, 10), e =>
      ['INVALID_UPSTREAM', 'SOURCE_CHANGED'].includes(e.code)
    );
  }
  const f = fixture();
  await assert.rejects(
    f.service.related(purchase, 'arquivos', 3, 10),
    e => e.code === 'PAGE_OUT_OF_RANGE' && e.details.last_page === 2
  );
  assert.equal(f.requests.length, 1);
  const changed = fixture(url => Response.json(url.endsWith('/quantidade') ? 2 : [{ titulo: 'Um arquivo' }]));
  await assert.rejects(changed.service.related(purchase, 'arquivos', 1, 10), e => e.code === 'SOURCE_CHANGED');
});
test('RELATED-05: números JSON monetários são exatos e links inseguros ou sem identidade são omitidos', async () => {
  const contracts = fixture(
    () =>
      new Response(
        '{"data":[{"valorGlobal":9007199254740993.12345,"orgaoEntidade":{"cnpj":"01234567000189"},"anoContrato":2025,"sequencialContrato":7}],"totalRegistros":1}',
        { headers: { 'Content-Type': 'application/json' } }
      )
  );
  const result = await contracts.service.related(purchase, 'contratos', 1, 10);
  assert.equal(result.data[0].valor_global, '9007199254740993.12345');
  assert.equal(result.data[0].url, 'https://pncp.gov.br/app/contratos/01234567000189/2025/7');
  const files = fixture(url =>
    Response.json(
      url.endsWith('/quantidade') ? 1 : [{ titulo: '<script>alert(1)</script>', url: 'javascript:alert(1)' }]
    )
  );
  assert.equal((await files.service.related(purchase, 'arquivos', 1, 10)).data[0].url, null);
  const missing = fixture(() =>
    Response.json({ data: [{ anoContrato: 2026, sequencialContrato: 1 }], totalRegistros: 1 })
  );
  assert.equal((await missing.service.related(purchase, 'contratos', 1, 10)).data[0].url, null);
});

test('RELATED-07: número de controle real de ata usa o ano da compra e preserva o sequencial da ata', async () => {
  const f = fixture(() =>
    Response.json({
      data: [
        {
          numeroAtaRegistroPreco: '100',
          anoAta: 2026,
          numeroControlePNCP: '00000000000000-1-000001/2025-000010',
          sequencialAta: 10
        }
      ],
      totalRegistros: 11,
      numeroPagina: 2
    })
  );
  const result = await f.service.related(purchase2025, 'atas', 2, 10);
  assert.equal(f.requests[0].pathname, '/api/pncp/v1/orgaos/00000000000000/compras/2025/1/atas');
  assert.equal(result.data.length, 1);
  assert.equal(result.has_more, false);
  assert.equal(result.data[0].ano, '2026');
  assert.equal(result.data[0].url, 'https://pncp.gov.br/app/atas/00000000000000/2025/1/10');
  assert.equal(result.pagination_source, 'pncp');
});

test('Ata listada sem número de controle válido preserva o ano da ata e fica sem link', async () => {
  const f = fixture(() =>
    Response.json({
      data: [
        { anoAta: 2026, sequencialAta: 10 },
        { anoAta: 2026, sequencialAta: 11, numeroControlePNCP: 'sem-identidade' }
      ],
      totalRegistros: 2
    })
  );
  const { data } = await f.service.related(purchase2025, 'atas', 1, 10);
  assert.deepEqual(
    data.map(row => [row.ano, row.url]),
    [
      ['2026', null],
      ['2026', null]
    ]
  );
});

test('Listagens vinculadas rejeitam controles divergentes dos identificadores de atas ou contratos', async () => {
  const ata = {
      numeroControlePNCP: '00000000000000-1-000001/2025-000010',
      anoAta: 2026,
      sequencialAta: 10
    },
    contrato = {
      numeroControlePNCP: '01234567000189-2-000007/2025',
      orgaoEntidade: { cnpj: '01234567000189' },
      anoContrato: 2025,
      sequencialContrato: 7
    };
  for (const [resource, record] of [
    ['atas', { ...ata, sequencialAta: 11 }],
    ['atas', { ...ata, numeroControlePNCP: '00000000000000-1-000001/2026-000010' }],
    ['atas', { ...ata, numeroControlePNCP: '00000000000000-1-000002/2025-000010' }],
    ['atas', { ...ata, numeroControlePNCP: '01234567000189-1-000001/2025-000010', sequencialAta: null }],
    ['atas', { ...ata, numeroControlePNCP: '00000000000000-2-000010/2025' }],
    ['contratos', { ...contrato, sequencialContrato: 8 }],
    ['contratos', { ...contrato, numeroControlePNCP: `01234567000189-2-${'7'.repeat(257)}/2025` }],
    ['contratos', { ...contrato, anoContrato: 2026 }],
    ['contratos', { ...contrato, orgaoEntidade: { cnpj: '00000000000000' } }]
  ]) {
    const f = fixture(() => Response.json({ data: [record], totalRegistros: 1 }));
    await assert.rejects(f.service.related(resource === 'atas' ? purchase2025 : purchase, resource, 1, 10), {
      code: 'INVALID_UPSTREAM',
      status: 502
    });
  }
});

test('RELATED-09: portalLink normaliza zeros à esquerda e relatedPage respeita PNCP_MAX_DETAIL_ITEMS', async () => {
  const padded = fixture(() =>
    Response.json({
      data: [
        {
          numeroAtaRegistroPreco: '100',
          anoAta: 2026,
          numeroControlePNCP: '00000000000000-1-000001/2025-000010',
          sequencialAta: '00010'
        }
      ],
      totalRegistros: 1
    })
  );
  const res = await padded.service.related({ ...purchase2025, sequencial: '00001' }, 'atas', 1, 10);
  assert.equal(res.data[0].url, 'https://pncp.gov.br/app/atas/00000000000000/2025/1/10');

  const cfg = config({ PNCP_MAX_DETAIL_ITEMS: 1 });
  const limited = new QueryService(
    cfg,
    new PncpClient(cfg, {
      fetcher: async () =>
        Response.json({
          data: [
            { anoContrato: 2026, sequencialContrato: 1 },
            { anoContrato: 2026, sequencialContrato: 2 }
          ],
          totalRegistros: 2
        })
    })
  );
  await assert.rejects(limited.related(purchase, 'contratos', 1, 10), e => e.code === 'DETAIL_ITEM_LIMIT');
});
