import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import captures from './fixtures/pncp-options.json' with { type: 'json' };
import { createRuntime } from '../src/browser/runtime.js';
import { AppError } from '../src/errors.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { config, document, service as queryFixture } from './helpers.js';
import {
  checkCors,
  checkDescendingValue,
  checkDocumentDetail,
  checkFilterDomains,
  checkFilterSample,
  checkTemporalStatus,
  retryCheck,
  runChecks
} from './pncp-contract-checks.js';

function fixture() {
  const requests = [],
    cfg = config();
  const client = new PncpClient(cfg, {
    fetcher: async address => {
      const url = new URL(address);
      requests.push(url);
      if (url.pathname === '/api/search/filters') return Response.json(captures.filters);
      if (url.pathname === '/api/search/suggest' && url.searchParams.get('campo') === 'fontes')
        return Response.json(captures.suggestions[url.searchParams.get('tipos_documento')]);
      throw new Error('Endpoint não previsto no contrato PNCP: ' + url.pathname);
    }
  });
  return { service: new QueryService(cfg, client), requests };
}

test('PNCP-CONTRACT-01: filtros reais preservam anos sem id, siglas e rótulos, sem presumir fontes', async () => {
  const { service } = fixture(),
    result = await service.domains('edital');
  assert.deepEqual(result.filters.anos, [
    { id: '9026', label: '9026' },
    { id: '9020', label: '9020' }
  ]);
  assert.deepEqual(result.filters.ufs, [
    { id: 'SP', label: 'SP' },
    { id: 'RS', label: 'RS' }
  ]);
  assert.deepEqual(result.filters.modalidades, [
    { id: '8', label: 'Dispensa' },
    { id: '6', label: 'Pregão - Eletrônico' }
  ]);
  assert.deepEqual(result.filters.fontes_orcamentarias, [
    { id: '2', label: 'Municipal' },
    { id: '4', label: 'Federal' }
  ]);
  assert.equal(Object.hasOwn(result.filters, 'fontes'), false);
});

test('PNCP-CONTRACT-02: sugestões reais por tipo preservam os IDs dos sistemas e usam campo=fontes', async () => {
  for (const [type, expected] of [
    [
      'edital',
      [
        { id: '3', label: 'Compras.gov.br' },
        { id: '6', label: 'BLL Compras' }
      ]
    ],
    [
      'contrato',
      [
        { id: '3', label: 'Compras.gov.br' },
        { id: '10', label: 'Portal de Compras do Estado de Minas Gerais' }
      ]
    ]
  ]) {
    const { service, requests } = fixture();
    assert.deepEqual((await service.suggest(type, 'fontes', 'Compras', 20)).items, expected);
    assert.equal(requests[0].origin, 'https://pncp.gov.br');
    assert.equal(requests[0].pathname, '/api/search/suggest');
    assert.deepEqual(Object.fromEntries(requests[0].searchParams), {
      tipos_documento: type,
      campo: 'fontes',
      q: 'Compras',
      tam_pagina: '20'
    });
  }
});

test('PNCP-CONTRACT-03: página incompatível é retentada e distinguida de erro HTTP', async t => {
  for (const [name, response, status, code, attempts] of [
    ['página incompatível persistente', () => Response.json([]), 'falhou', 'SOURCE_CHANGED', 3],
    ['página recuperada', attempt => (attempt === 1 ? Response.json([]) : undefined), 'ok', null, 2],
    ['PNCP indisponível', () => new Response(null, { status: 503 }), 'indisponível', 'PNCP_UNAVAILABLE', 3],
    ['formato inválido', () => Response.json({}), 'falhou', 'INVALID_UPSTREAM', 1]
  ]) {
    await t.test(name, async () => {
      let pages = 0;
      const { service } = queryFixture([], {
        handler: url => (url.pathname.endsWith('/itens') ? response(++pages) : undefined)
      });
      const waits = [];
      const outcome = await retryCheck(
        async () => {
          const result = await service.details(
            { type: 'edital', cnpj: '00394452000103', ano: '2026', sequencial: '21678' },
            1,
            10
          );
          return `${result.total_items} item`;
        },
        { wait: async ms => waits.push(ms) }
      );
      assert.equal(outcome.status, status);
      if (code) assert.match(outcome.detail, new RegExp(`^${code}: `));
      else assert.equal(outcome.detail, '1 item');
      assert.equal(pages, attempts);
      assert.deepEqual(waits, [20000, 40000].slice(0, attempts - 1));
    });
  }
});

test('PNCP-CONTRACT-04: status temporal consulta só a base que falta e fica inconclusivo se ela não responder', async () => {
  let unavailable = true;
  const { service, requests } = queryFixture([], {
    handler(url) {
      const type = url.searchParams.get('tipos_documento'),
        status = url.searchParams.get('status');
      if (type === 'contrato' && status === 'todos' && unavailable) return new Response(null, { status: 503 });
      const total = status === 'todos' ? 20 : 5;
      return Response.json({
        items: Array.from({ length: Math.min(total, 10) }, (_, i) => document(i + 1, { document_type: type })),
        total
      });
    }
  });
  const baseTotals = { edital: 100 };
  const total = async (type, _q, _filters, extra) =>
    (await service.execute({ document_type: type, size: 10, ...extra })).total;
  const run = () => retryCheck(() => checkTemporalStatus(total, baseTotals), { wait: async () => {} });
  const searches = () =>
    requests.splice(0).map(url => [url.searchParams.get('tipos_documento'), url.searchParams.get('status')]);
  assert.equal((await run()).status, 'indisponível');
  assert.deepEqual(
    searches(),
    Array.from({ length: 3 }, () => ['contrato', 'todos'])
  );
  unavailable = false;
  assert.deepEqual(await run(), { status: 'ok', detail: 'recebendo propostas 5; contratos vigentes 5' });
  assert.deepEqual(searches(), [
    ['contrato', 'todos'],
    ['edital', 'recebendo_proposta'],
    ['contrato', 'vigente']
  ]);
  assert.equal(baseTotals.contrato, 20);
});

test('PNCP-CONTRACT-05: ordenação decrescente verifica valores exatos de editais e atas', async t => {
  for (const [type, order] of [
    ['edital', '-valor_total_estimado'],
    ['ata', 'valor']
  ]) {
    await t.test(type, async () => {
      for (const [values, expected] of [
        [[100, 300, 200], 'falhou'],
        [[100, null, 300], 'falhou'],
        [['9007199254740993.01', '9007199254740993.02'], 'falhou'],
        [['9007199254740993.02', null, '9007199254740993.020', '9007199254740993.01', '0'], 'ok'],
        [[null, null], 'inconclusiva'],
        [[null, 100], 'inconclusiva'],
        [[100, '100.0'], 'inconclusiva'],
        [[], 'inconclusiva']
      ]) {
        const { service, requests } = queryFixture(
          values.map((value, index) => document(index + 1, { document_type: type, valor_total_estimado: value }))
        );
        const call = (_method, { query }) => service.execute(query);
        const outcome = await retryCheck(() => checkDescendingValue(call, type));
        assert.equal(outcome.status, expected, `${JSON.stringify(values)}: ${outcome.detail}`);
        assert.equal(requests.length, type === 'ata' && expected === 'inconclusiva' ? 3 : 1);
        for (const { searchParams } of requests) {
          assert.equal(searchParams.get('tipos_documento'), type);
          assert.equal(searchParams.get('ordenacao'), order);
        }
      }
    });
  }
});

test('PNCP-CONTRACT-05B: atas sem valores na amostra geral são conferidas em buscas delimitadas', async t => {
  for (const values of [
    ['9007199254740993.02', '9007199254740993.01'],
    ['100', '200']
  ]) {
    await t.test(values.join(', '), async () => {
      const samples = [];
      const call = async (_method, { query }) => {
        samples.push(query);
        const rows = query.q === 'medicamento' ? values : [null, null];
        return { data: rows.map(value => ({ valor_total_estimado: value })) };
      };
      const result = await retryCheck(() => checkDescendingValue(call, 'ata'));
      assert.equal(result.status, values[0] === '100' ? 'falhou' : 'ok');
      assert.deepEqual(samples, [
        { document_type: 'ata', order: 'valor', size: 100 },
        { document_type: 'ata', order: 'valor', size: 100, status: 'vigente', q: 'material de expediente' },
        { document_type: 'ata', order: 'valor', size: 100, status: 'vigente', q: 'medicamento' }
      ]);
    });
  }
});

test('PNCP-CONTRACT-06: o prazo encerra uma chamada e inclui as checagens pendentes no relatório', async t => {
  for (const failed of [false, true]) {
    await t.test(failed ? 'preserva falha anterior' : 'inconclusivo', { timeout: 1000 }, async () => {
      const deadline = new AbortController();
      const reason = new Error('Prazo global esgotado.');
      let requests = 0;
      let cancelled = false;
      const runtime = createRuntime(
        {},
        {
          fetcher: (_url, { signal }) =>
            new Promise((_, reject) => {
              requests++;
              signal.addEventListener(
                'abort',
                () => {
                  cancelled = true;
                  reject(signal.reason);
                },
                { once: true }
              );
              queueMicrotask(() => deadline.abort(reason));
            })
        }
      );
      const checks = [
        { name: 'Concluída', run: () => 'Pronta' },
        {
          name: 'Mudança',
          run: () => {
            if (failed) throw new Error('Divergência confirmada.');
          }
        },
        { name: 'Interrompida', run: () => runtime.run('interrompida', 'execute', { query: {} }) },
        { name: 'Pendente', run: () => assert.fail('A checagem pendente não deve rodar') }
      ];
      const result = await runChecks(checks, runtime, deadline.signal);
      assert.equal(result.exitCode, failed ? 1 : 2);
      assert.equal(requests, 1);
      assert.equal(cancelled, true);
      assert.match(result.report, /\| Interrompida \| inconclusiva \| Prazo global esgotado\. \|/);
      assert.match(result.report, /\| Pendente \| não executada \| Prazo global esgotado\. \|/);
      assert.match(result.report, /1 inconclusivas; 1 não executadas/);
      assert.equal(result.report.includes('| Mudança | **falhou** | Divergência confirmada. |'), failed);
    });
  }
});

test('PNCP-CONTRACT-07: o prazo cancela a espera da próxima tentativa', { timeout: 1000 }, async () => {
  const deadline = new AbortController();
  let attempts = 0;
  const result = await retryCheck(
    () => {
      attempts++;
      setImmediate(() => deadline.abort(new Error('Prazo global esgotado.')));
      throw new AppError('PNCP_UNAVAILABLE', 'HTTP 503');
    },
    { signal: deadline.signal }
  );
  assert.equal(attempts, 1);
  assert.deepEqual(result, { status: 'inconclusiva', detail: 'Prazo global esgotado.' });
});

test('PNCP-CONTRACT-08: CORS valida a resposta de busca e distingue indisponibilidade', async t => {
  const origin = 'https://contratos-web.net.br';
  const search = JSON.stringify({ items: [document(1)], total: 1 });
  for (const [name, header, httpStatus, expected, detail, body = search, type = 'application/json'] of [
    ['origem publicada', origin, 200, 'ok', /HTTP 200/],
    ['qualquer origem sem credenciais', '*', 200, 'ok', /HTTP 200/],
    ['resposta sem ACAO', null, 200, 'falhou', /Access-Control-Allow-Origin ausente/],
    ['origem diferente', 'https://pncp.gov.br', 200, 'falhou', /Access-Control-Allow-Origin inválido/],
    ['cabeçalho duplicado', '*, *', 200, 'falhou', /Access-Control-Allow-Origin inválido/],
    ['HTML com ACAO válido', origin, 200, 'falhou', /conteúdo diferente de JSON/, '<html>erro</html>', 'text/html'],
    ['HTML anunciado como JSON', origin, 200, 'falhou', /JSON inválido/, '<html>erro</html>'],
    ['JSON de busca sem items', origin, 200, 'falhou', /não contém items válidos/, '{}'],
    ['HTTP 204 com ACAO válido', origin, 204, 'falhou', /204 sem conteúdo/, null],
    ['HTTP 403 com ACAO válido', origin, 403, 'falhou', /HTTP 403/],
    ['HTTP 500 sem ACAO', null, 500, 'indisponível', /HTTP 500/],
    ['HTTP 503 sem ACAO', null, 503, 'indisponível', /HTTP 503/],
    ['HTTP 429 sem ACAO', null, 429, 'indisponível', /HTTP 429/],
    ['falha de rede', null, null, 'indisponível', /Falha de transporte/]
  ]) {
    await t.test(name, async ({ signal }) => {
      const requests = [];
      const outcome = await retryCheck(
        () =>
          checkCors((service, signal) => service.execute({ document_type: 'edital', size: 10 }, signal), {
            signal,
            fetcher: async (url, init) => {
              requests.push([new URL(url), init]);
              if (httpStatus === null) throw new TypeError('fetch failed');
              return new Response(body, {
                status: httpStatus,
                headers: { 'Content-Type': type, ...(header !== null && { 'Access-Control-Allow-Origin': header }) }
              });
            }
          }),
        { wait: async () => {} }
      );
      assert.equal(outcome.status, expected);
      assert.match(outcome.detail, detail);
      assert.equal(requests.length, expected === 'indisponível' ? 3 : 1);
      for (const [url, init] of requests) {
        assert.equal(url.origin, 'https://pncp.gov.br');
        assert.equal(url.pathname, '/api/search');
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          tipos_documento: 'edital',
          status: 'todos',
          ordenacao: '-data',
          pagina: '1',
          tam_pagina: '10'
        });
        assert.equal(init.method ?? 'GET', 'GET');
        assert.equal(init.headers.Origin, origin);
        assert.equal(init.credentials, 'omit');
      }
    });
  }
});

test('PNCP-CONTRACT-09: o prazo cancela a sondagem direta de CORS', async t => {
  for (const phase of ['requisição', 'leitura']) {
    await t.test(phase, { timeout: 1000 }, async () => {
      const deadline = new AbortController();
      const reason = new Error('Prazo global esgotado.');
      const expire = () => queueMicrotask(() => deadline.abort(reason));
      let cancelled = false;
      const probing = checkCors((service, signal) => service.domains('edital', null, signal), {
        signal: deadline.signal,
        fetcher: async (_url, { signal }) => {
          if (phase === 'requisição')
            return new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
              expire();
            });
          const body = new ReadableStream(
            {
              pull: expire,
              cancel() {
                cancelled = true;
              }
            },
            { highWaterMark: 0 }
          );
          return new Response(body, {
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }
      });
      await assert.rejects(probing, error => error === reason);
      if (phase === 'leitura') assert.equal(cancelled, true);
    });
  }
});

test('PNCP-CONTRACT-10: filtro de UF confere cada linha além da redução do total', () => {
  const filters = { ufs: ['DF'] };
  assert.equal(checkFilterSample({ total: 8, data: [{ uf: 'DF' }] }, 20, filters), '8 de 20');
  assert.throws(
    () => checkFilterSample({ total: 8, data: [{ uf: 'DF' }, { uf: 'SP' }] }, 20, filters),
    /UF esperada DF; recebida SP/
  );
  assert.throws(() => checkFilterSample({ total: 8, data: [] }, 20, filters), /sem devolver a amostra/);
  assert.throws(() => checkFilterSample({ total: 20, data: [{ uf: 'DF' }] }, 20, filters), /não restringiu/);
});

test('PNCP-CONTRACT-11: CORS confere as listas e a identidade e os campos dos detalhes nativos', async t => {
  const purchase = { type: 'edital', cnpj: '00394452000103', ano: '2026', sequencial: '21678' };
  const contract = { type: 'contrato', cnpj: '87711503000153', ano: '2025', sequencial: '50' };
  const [purchaseBody, contractBody] = await Promise.all(
    ['edital-detail.json', 'contrato-detail.json'].map(name =>
      readFile(new URL(`./fixtures/pncp-live/${name}`, import.meta.url), 'utf8')
    )
  );
  const filtersBody = JSON.stringify({
    filters: {
      ...captures.filters.filters,
      situacoes: [{ id: '1' }],
      item_tipos: [{ id: 'S' }],
      item_situacoes: [{ id: '2' }]
    }
  });
  for (const [path, run, body, wrongBody, expected] of [
    [
      '/api/search/filters',
      async (service, signal) => checkFilterDomains(await service.domains('edital', null, signal)),
      filtersBody,
      '{"filters":{}}',
      /listas vazias ou ausentes/
    ],
    [
      '/api/consulta/v1/orgaos/00394452000103/compras/2026/21678',
      async (service, signal) => checkDocumentDetail(await service.documentDetails(purchase, signal)),
      purchaseBody,
      contractBody,
      /outro documento/
    ],
    [
      '/api/pncp/v1/orgaos/87711503000153/contratos/2025/50',
      async (service, signal) => checkDocumentDetail(await service.documentDetails(contract, signal)),
      contractBody,
      '{"numeroControlePNCP":"87711503000153-2-000050/2025"}',
      /campos preenchidos/
    ]
  ]) {
    await t.test(path, async ({ signal }) => {
      const check = text =>
        checkCors(run, {
          signal,
          fetcher: async (url, init) => {
            assert.equal(new URL(url).pathname, path);
            assert.equal(init.headers.Origin, 'https://contratos-web.net.br');
            return new Response(text, {
              headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
            });
          }
        });
      assert.match(await check(body), /HTTP 200/);
      await assert.rejects(check(wrongBody), expected);
    });
  }
});

test('PNCP-CONTRACT-12: SRP, publicação e valor mínimo conferem toda a amostra', () => {
  for (const [filters, field, valid, invalid, expected] of [
    [{ srp: true }, 'srp', true, false, /SRP esperado true/],
    [{ srp: false }, 'srp', false, true, /SRP esperado false/],
    [
      { data_publicacao_inicio: '2026-09-30' },
      'data_publicacao_pncp',
      '2026-09-30T10:00:00.742072895',
      '2026-09-29T23:59:59',
      /Publicação a partir de 2026-09-30/
    ],
    [
      { data_publicacao_inicio: '2026-09-30' },
      'data_publicacao_pncp',
      '2026-10-01',
      '2026-09-31',
      /Publicação a partir de 2026-09-30/
    ],
    [
      { valor_total_estimado_min: '9007199254740993.02' },
      'valor_total_estimado',
      '9007199254740993.020',
      '9007199254740993.01',
      /Valor estimado mínimo 9007199254740993\.02/
    ]
  ]) {
    const row = { [field]: valid };
    assert.equal(checkFilterSample({ total: 8, data: [row] }, 20, filters), '8 de 20');
    for (const value of [invalid, null])
      assert.throws(() => checkFilterSample({ total: 8, data: [row, { [field]: value }] }, 20, filters), expected);
    assert.throws(() => checkFilterSample({ total: 8, data: [] }, 20, filters), /sem devolver a amostra/);
  }
});
