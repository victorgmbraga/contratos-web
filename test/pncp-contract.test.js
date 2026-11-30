import test from 'node:test';
import assert from 'node:assert/strict';
import captures from './fixtures/pncp-options.json' with { type: 'json' };
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { config, document, service as queryFixture } from './helpers.js';
import { checkTemporalStatus, retryCheck } from './pncp-contract-checks.js';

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
        async ms => waits.push(ms)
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
  const run = () =>
    retryCheck(
      () => checkTemporalStatus(total, baseTotals),
      async () => {}
    );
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
