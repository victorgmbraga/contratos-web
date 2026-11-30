import test from 'node:test';
import assert from 'node:assert/strict';
import captures from './fixtures/pncp-options.json' with { type: 'json' };
import { createRuntime } from '../src/browser/runtime.js';
import { AppError } from '../src/errors.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { config, document, service as queryFixture } from './helpers.js';
import {
  checkCors,
  checkDescendingValue,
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
        assert.equal(requests.length, 1);
        assert.equal(requests[0].searchParams.get('tipos_documento'), type);
        assert.equal(requests[0].searchParams.get('ordenacao'), order);
      }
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

test('PNCP-CONTRACT-08: CORS distingue ausência de permissão de indisponibilidade', async t => {
  const origin = 'https://contratos-web.net.br';
  for (const [name, header, httpStatus, expected, detail] of [
    ['origem publicada', origin, 200, 'ok', /HTTP 200/],
    ['qualquer origem sem credenciais', '*', 200, 'ok', /HTTP 200/],
    ['resposta sem ACAO', null, 200, 'falhou', /Access-Control-Allow-Origin ausente/],
    ['origem diferente', 'https://pncp.gov.br', 200, 'falhou', /Access-Control-Allow-Origin inválido/],
    ['cabeçalho duplicado', '*, *', 200, 'falhou', /Access-Control-Allow-Origin inválido/],
    ['HTTP 503 sem ACAO', null, 503, 'indisponível', /HTTP 503/],
    ['HTTP 429 sem ACAO', null, 429, 'indisponível', /HTTP 429/],
    ['falha de rede', null, null, 'indisponível', /Falha de transporte/]
  ]) {
    await t.test(name, async ({ signal }) => {
      const requests = [];
      const outcome = await retryCheck(
        () =>
          checkCors('/api/search', {
            signal,
            fetcher: async (url, init) => {
              requests.push([new URL(url), init]);
              if (httpStatus === null) throw new TypeError('fetch failed');
              return new Response('{}', {
                status: httpStatus,
                headers: header === null ? {} : { 'Access-Control-Allow-Origin': header }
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
        assert.equal(init.method ?? 'GET', 'GET');
        assert.equal(init.headers.Origin, origin);
        assert.equal(init.credentials, 'omit');
      }
    });
  }
});

test('PNCP-CONTRACT-09: o prazo cancela a sondagem direta de CORS', async () => {
  const deadline = new AbortController();
  const reason = new Error('Prazo global esgotado.');
  const probing = checkCors('/api/search/filters?tipos_documento=edital', {
    signal: deadline.signal,
    fetcher: async (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })
  });
  deadline.abort(reason);
  await assert.rejects(probing, error => error === reason);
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
