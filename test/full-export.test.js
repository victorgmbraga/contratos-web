import test from 'node:test';
import assert from 'node:assert/strict';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { fullExport, FULL_EXPORT_LIMIT } from '../src/full-export.js';
import { documentResources } from '../src/document-details.js';
import { createRuntime } from '../src/browser/runtime.js';
import { demoFetch, demoDocuments, demoContracts, demoDocumentRelated } from './demo-fixtures.js';
import { config, service as fixtureService, document, query } from './helpers.js';

const fileDownload = u => /\/arquivos\/\d+$/.test(u.pathname);
function demoService({ fail = () => null, settings = {} } = {}) {
  const cfg = config(settings),
    requests = [];
  const fetcher = async (url, init) => {
    const u = new URL(url);
    requests.push(u);
    assert.equal(fileDownload(u), false, 'a exportação não baixa arquivos');
    const failure = fail(u, init);
    if (failure) return failure;
    const result = await demoFetch(url);
    return result instanceof Response ? result : Response.json(result);
  };
  return { service: new QueryService(cfg, new PncpClient(cfg, { fetcher })), requests };
}
const exportJson = result => JSON.parse(Buffer.concat(result.chunks.map(chunk => Buffer.from(chunk))).toString('utf8'));
const run = (service, extra, signal = new AbortController().signal, options = {}) =>
  fullExport(service, query(extra), signal, 'r', options);

test('exportação recusa identificadores conflitantes mesmo sem sequencial indexado', async () => {
  for (const fields of [
    { numero_sequencial: '2' },
    { numero_sequencial: null, item_url: '/compras/00000000000000/2026/2' },
    { numero_sequencial: null, numero_controle_pncp: null, item_url: '/compras/00509968000148/2026/1' }
  ]) {
    const { service, requests } = demoService({
      fail: url =>
        url.pathname === '/api/search' ? Response.json({ items: [{ ...demoDocuments[0], ...fields }], total: 1 }) : null
    });
    await assert.rejects(run(service), { code: 'INVALID_UPSTREAM' });
    assert.deepEqual(
      requests.map(url => url.pathname),
      ['/api/search']
    );
  }
});

test('FULL-01: JSON traz um registro por documento com itens, resultados, listagens e links dos arquivos', async () => {
  const { service } = demoService();
  const progress = [];
  const result = await run(service, { q: 'firewall' }, undefined, {
    onProgress: p => progress.push(p),
    now: () => new Date('2026-11-19T10:00:00Z')
  });
  const expected = demoDocuments.filter(d => d.description.toLowerCase().includes('firewall'));
  assert(expected.length > 1 && expected.length <= FULL_EXPORT_LIMIT);
  const json = exportJson(result);
  assert.equal(json.formato, 'contratos-web/exportacao-completa');
  assert.equal(json.consulta.criterios.q, 'firewall');
  assert.equal(json.documentos.length, expected.length);
  assert.equal(result.metadata.exported_rows, expected.length);
  assert.equal(result.metadata.export_scope, 'full');
  assert.equal(result.metadata.finished_at, '2026-11-19T10:00:00.000Z');
  assert.deepEqual(progress[0], { documents: 0, total: expected.length });
  assert.deepEqual(progress.at(-1), { documents: expected.length, total: expected.length });
  for (const [index, doc] of json.documentos.entries()) {
    assert.equal(doc.indice, index + 1);
    assert.equal(doc.tipo_documento, 'edital');
    assert.deepEqual(doc.erros, []);
    assert(doc.detalhes.fields.length > 0);
    assert.deepEqual(Object.keys(doc.listagens), documentResources.edital);
    assert(Array.isArray(doc.itens) && doc.itens.length > 0);
    for (const item of doc.itens) assert.equal('resultados' in item, item.temResultado === true);
    assert(doc.itens.some(item => item.resultados?.length));
    assert([0, 12].includes(doc.arquivos.length), 'arquivos previstos para o edital no cenário');
    assert.equal(doc.arquivos.length, doc.listagens.arquivos.length);
    for (const file of doc.arquivos) {
      assert.deepEqual(Object.keys(file), ['origem', 'titulo', 'tipo', 'data_publicacao', 'url']);
      assert.match(file.url, /^https:\/\/pncp\.gov\.br\/.+\/arquivos\/\d+$/);
    }
    assert(Object.keys(doc.documento).every(key => !key.startsWith('_')));
  }
  assert(json.documentos.some(doc => doc.arquivos.length === 12));
  assert.equal(
    result.metadata.files_total,
    json.documentos.reduce((sum, doc) => sum + doc.arquivos.length, 0)
  );
  assert.deepEqual(json.resumo, {
    documentos: expected.length,
    arquivos: result.metadata.files_total,
    links_disponiveis: result.metadata.files_total,
    erros: 0
  });
  assert.equal(result.metadata.files_with_url, result.metadata.files_total);
  assert.equal(result.chunks.length, expected.length + 2);
});

test('FULL-02: atas e contratos trazem registros filhos e os links dos arquivos dos termos', async () => {
  const { service } = demoService();
  const ata = exportJson(await run(service, { document_type: 'ata', q: 'firewall' }));
  assert(ata.documentos.length > 0);
  for (const doc of ata.documentos) {
    assert.deepEqual(Object.keys(doc.listagens), documentResources.ata);
    assert.equal('itens' in doc, false);
    assert.deepEqual(doc.erros, []);
  }
  const doc = exportJson(await run(service, { document_type: 'contrato', q: 'firewall' })).documentos[0];
  assert.deepEqual(Object.keys(doc.listagens), documentResources.contrato);
  assert.deepEqual(doc.erros, []);
  assert(doc.listagens.empenhos.every(record => !record.sequencial || Array.isArray(record.detalhe)));
  const term = doc.listagens.termos.find(record => record.sequencial);
  assert(term?.arquivos.length > 0);
  const termFile = term.arquivos[0];
  assert(doc.listagens.arquivos.some(file => file.sequencialDocumento === termFile.sequencialDocumento));
  assert(doc.arquivos.some(file => file.origem === `termos/${term.sequencial}` && file.url === termFile.url));
});

test('FULL-03: limite de 100 documentos é conferido antes de qualquer detalhe', async () => {
  const s = fixtureService(Array.from({ length: FULL_EXPORT_LIMIT + 1 }, (_, i) => document(i + 1)));
  await assert.rejects(
    fullExport(s.service, query(), new AbortController().signal, 'x'),
    error => error.code === 'EXPORT_TOO_BROAD' && error.details.limit === FULL_EXPORT_LIMIT
  );
  assert(s.requests.every(u => !u.pathname.includes('/orgaos/')));
});

test('FULL-04: falha de uma listagem fica registrada no documento sem interromper a exportação', async () => {
  const { service } = demoService({
    fail: u => (u.pathname.endsWith('/historico/quantidade') ? new Response('{}', { status: 500 }) : null)
  });
  const result = await run(service, { q: 'firewall' });
  const json = exportJson(result);
  for (const doc of json.documentos) {
    assert.deepEqual(doc.erros, [
      { secao: 'historico', codigo: 'PNCP_HTTP_ERROR', mensagem: 'PNCP retornou HTTP 500.' }
    ]);
    assert.equal('historico' in doc.listagens, false);
  }
  assert(json.documentos.some(doc => doc.arquivos.length === 12));
  assert.equal(result.metadata.errors, json.documentos.length);
});

test('Exportação registra histórico de outro contrato e JSON nulo como erros das seções afetadas', async () => {
  const { service } = demoService({
    fail: url => {
      const path = url.pathname;
      if (path === '/api/search') return Response.json({ items: [demoContracts[0]], total: 1 });
      if (path.endsWith('/historico/quantidade')) return Response.json(1);
      if (path.endsWith('/historico')) return Response.json([{ contratoSequencial: 2 }]);
      if (path.endsWith('/instrumentocobranca') || path.endsWith('/termos/1/arquivos')) return Response.json(null);
      return null;
    }
  });
  const [entry] = exportJson(await run(service, { document_type: 'contrato' })).documentos;
  assert.equal(entry.listagens.historico, undefined);
  assert.equal(entry.listagens.instrumentocobranca, undefined);
  assert.equal(entry.listagens.termos[0].arquivos, undefined);
  assert(entry.listagens.arquivos.length > 0);
  assert.deepEqual(
    entry.erros.map(({ secao, codigo }) => [secao, codigo]),
    [
      ['instrumentocobranca', 'INVALID_UPSTREAM'],
      ['termos/1', 'INVALID_UPSTREAM'],
      ['historico', 'INVALID_UPSTREAM']
    ]
  );
});

test('FULL-05: cancelamento interrompe a coleta sem devolver o JSON', async () => {
  const controller = new AbortController();
  const { service } = demoService({
    fail: u => {
      if (u.pathname.endsWith('/itens/quantidade'))
        controller.abort(new DOMException('Operação cancelada.', 'AbortError'));
      return null;
    }
  });
  await assert.rejects(run(service, { q: 'firewall' }, controller.signal), error => error.name === 'AbortError');
});

test('FULL-06: runtime expõe fullExport com JSON transferível', async () => {
  const runtime = createRuntime(
    { PNCP_REQUESTS_PER_SECOND: 1000, PNCP_MAX_RETRIES: 0 },
    {
      fetcher: async url => {
        const result = await demoFetch(url);
        return result instanceof Response ? result : Response.json(result);
      }
    }
  );
  try {
    const result = await runtime.run('1', 'fullExport', { query: { api_version: '2.0', q: 'firewall' } });
    assert.equal(result.mime, 'application/json');
    assert.match(result.filename, /^contratos-web-completa-\d{8}T\d{6}Z\.json$/);
    assert(result.chunks.every(chunk => chunk instanceof ArrayBuffer));
    assert(exportJson(result).documentos.length > 0);
    await assert.rejects(
      runtime.run('2', 'fullExport', { query: {}, scope: 'all' }),
      error => error.code === 'UNKNOWN_FIELD' && error.details.field === 'scope'
    );
  } finally {
    await runtime.close();
  }
});

test('FULL-07: rejeita identidades repetidas antes de iniciar os detalhes', async () => {
  for (const duplicate of [document(12), document(13, { numero_sequencial: '0012' })]) {
    const { service, requests } = fixtureService([document(12), duplicate]);
    await assert.rejects(run(service), { code: 'SOURCE_CHANGED' });
    assert.equal(requests.length, 1);
  }
});

test('FULL-08: resumo distingue arquivos listados de links disponíveis', async () => {
  const { service } = demoService({
    fail: u =>
      u.pathname.endsWith('/arquivos')
        ? Response.json(
            Array.from({ length: 12 }, (_, index) => ({
              titulo: 'Arquivo de teste',
              sequencialDocumento: index + 1,
              url: index % 2 ? null : 'https://pncp.gov.br/arquivo'
            }))
          )
        : null
  });
  const result = await run(service, { q: 'firewall' });
  const json = exportJson(result);
  assert(json.resumo.arquivos > 0);
  assert.equal(json.resumo.links_disponiveis, json.resumo.arquivos / 2);
  assert.equal(result.metadata.files_with_url, json.resumo.links_disponiveis);
  const files = json.documentos.flatMap(doc => doc.arquivos);
  assert.equal(files.filter(file => file.url === null).length, json.resumo.links_disponiveis);
});

test('FULL-09: contabiliza chamadas da busca, detalhes e tentativas no orçamento comum', async () => {
  const { service, requests } = demoService({ settings: { PNCP_MAX_FULL_EXPORT_REQUESTS: 3 } });
  await assert.rejects(run(service, { q: 'firewall' }), { code: 'FULL_EXPORT_REQUEST_LIMIT' });
  assert.equal(requests.length, 3);
  assert(requests.some(url => url.pathname.includes('/orgaos/')));

  const retry = demoService({
    settings: { PNCP_MAX_FULL_EXPORT_REQUESTS: 1, PNCP_MAX_RETRIES: 1 },
    fail: () => new Response(null, { status: 503 })
  });
  await assert.rejects(run(retry.service, { q: 'firewall' }), { code: 'FULL_EXPORT_REQUEST_LIMIT' });
  assert.equal(retry.requests.length, 1);
});

test('FULL-10: limite inclui todos os blocos e o cabeçalho do JSON', async () => {
  const options = { now: () => new Date('2026-11-19T10:00:00Z') };
  const { service, requests } = demoService();
  const result = await run(service, { q: 'firewall' }, undefined, options);
  assert.equal(result.metadata.upstream_requests, requests.length);
  const bytes = Buffer.concat(result.chunks).byteLength;
  service.config.PNCP_MAX_FULL_EXPORT_BYTES = bytes;
  assert.equal(Buffer.concat((await run(service, { q: 'firewall' }, undefined, options)).chunks).byteLength, bytes);
  service.config.PNCP_MAX_FULL_EXPORT_BYTES--;
  await assert.rejects(run(service, { q: 'firewall' }, undefined, options), { code: 'FULL_EXPORT_BYTES_LIMIT' });
});

test('FULL-11: prazo geral interrompe detalhes em andamento sem devolver JSON', async () => {
  let aborted = 0;
  const { service, requests } = demoService({
    settings: { PNCP_FULL_EXPORT_TIMEOUT_SECONDS: 1 },
    fail: (url, { signal }) =>
      url.pathname.includes('/orgaos/')
        ? new Promise((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted++;
                reject(signal.reason);
              },
              { once: true }
            );
          })
        : null
  });
  await assert.rejects(run(service, { q: 'firewall' }), { code: 'OPERATION_TIMEOUT' });
  assert(aborted > 0);
  assert.equal(requests.length, aborted + 1);
});

test('FULL-12: coleta de itens usa duas contagens e verifica páginas e total final', async () => {
  for (const scenario of ['estável', 'página incompleta', 'total alterado']) {
    let counts = 0;
    const { service, requests } = fixtureService([document(1)], {
      handler: url =>
        url.pathname.endsWith('/itens/quantidade')
          ? Response.json(++counts === 2 && scenario === 'total alterado' ? 252 : 251)
          : null,
      items: (_sequence, page) =>
        Array.from(
          {
            length: page < 3 ? 100 : scenario === 'página incompleta' ? 50 : 51
          },
          (_, i) => ({ numeroItem: (page - 1) * 100 + i + 1 })
        )
    });
    const result = exportJson(await run(service));
    const [entry] = result.documentos;
    assert.deepEqual(
      requests.filter(url => url.pathname.endsWith('/itens')).map(url => url.searchParams.get('pagina')),
      ['1', '2', '3']
    );
    if (scenario === 'estável') {
      assert.equal(entry.itens.length, 251);
      assert.equal(entry.itens.at(-1).numeroItem, 251);
    } else {
      assert.equal(entry.itens, null);
      assert(entry.erros.some(error => error.secao === 'itens' && error.codigo === 'SOURCE_CHANGED'));
    }
    assert.equal(counts, scenario === 'página incompleta' ? 1 : 2);
  }
});

test('FULL-12B: exportação detecta aumento de itens após uma única página cheia', async () => {
  const items = Array.from({ length: 101 }, (_, i) => ({ numeroItem: i + 1 }));
  let total = 100;
  const { service, requests } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ total: 1, items: [demoDocuments[0]] });
      if (url.pathname.endsWith('/itens/quantidade')) return Response.json(total);
      if (url.pathname.endsWith('/itens')) {
        total = items.length;
        return Response.json(items.slice(0, Number(url.searchParams.get('tamanhoPagina'))));
      }
      return null;
    }
  });
  const [entry] = exportJson(await run(service)).documentos;
  assert.equal(requests.filter(url => url.pathname.endsWith('/itens/quantidade')).length, 2);
  assert.equal(entry.itens, null);
  assert.deepEqual(
    entry.erros.map(({ secao, codigo }) => [secao, codigo]),
    [['itens', 'SOURCE_CHANGED']]
  );
});

test('FULL-13: itens repetidos entre páginas ou sem número deixam a seção com erro', async () => {
  for (const repeated of ['001', null]) {
    const { service, requests } = fixtureService([document(1)], {
      itemQuantity: 200,
      items: (_sequence, page) =>
        Array.from({ length: 100 }, (_, i) => ({
          numeroItem: page === 2 && i === 0 ? repeated : (page - 1) * 100 + i + 1,
          temResultado: true
        }))
    });
    const [entry] = exportJson(await run(service)).documentos;
    assert.equal(entry.itens, null);
    assert(entry.erros.some(error => error.secao === 'itens' && error.codigo === 'SOURCE_CHANGED'));
    assert.equal(requests.filter(url => url.pathname.endsWith('/itens')).length, 2);
    assert(requests.every(url => !url.pathname.endsWith('/resultados')));
  }
});

test('FULL-14: soma os bytes das respostas e cancela a leitura antes da próxima página', async () => {
  const search = JSON.stringify({ items: demoDocuments.slice(0, 1), total: 1 });
  const items = JSON.stringify(
    Array.from({ length: 100 }, (_, index) => ({
      numeroItem: index + 1,
      descricao: 'x'.repeat(512)
    }))
  );
  const encoded = new TextEncoder().encode(items);
  const limit = encoded.byteLength;
  let produced = 0,
    cancelled = false;
  const textJson = body => new Response(body, { headers: { 'Content-Type': 'application/json' } });
  const { service, requests } = demoService({
    settings: { PNCP_MAX_FULL_EXPORT_BYTES: limit },
    fail: url => {
      if (url.pathname === '/api/search') return textJson(search);
      if (url.pathname.endsWith('/itens/quantidade')) return Response.json(300);
      if (!url.pathname.endsWith('/itens')) return null;
      return textJson(
        new ReadableStream(
          {
            pull(controller) {
              if (produced === encoded.byteLength) {
                controller.close();
                return;
              }
              const chunk = encoded.subarray(produced, produced + 512);
              produced += chunk.byteLength;
              controller.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            }
          },
          { highWaterMark: 0 }
        )
      );
    }
  });
  await assert.rejects(run(service), { code: 'FULL_EXPORT_RESPONSE_BYTES_LIMIT' });
  assert(produced > 0 && produced < limit);
  assert(cancelled);
  assert.deepEqual(
    requests.filter(url => url.pathname.endsWith('/itens')).map(url => url.searchParams.get('pagina')),
    ['1']
  );
  assert(requests.at(-1).pathname.endsWith('/itens'));
});

test('FULL-15: exporta todas as páginas de anexos com total estável e sinaliza redução do total', async () => {
  for (const changed of [false, true]) {
    let counts = 0;
    const { service, requests } = demoService({
      fail: url => {
        if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
        if (url.pathname.endsWith('/arquivos/quantidade')) return Response.json(++counts > 1 && changed ? 51 : 102);
        if (!url.pathname.endsWith('/arquivos')) return null;
        const page = Number(url.searchParams.get('pagina'));
        const start = (page - 1) * 50;
        const total = changed && page > 1 ? 51 : 102;
        return Response.json(
          Array.from({ length: Math.min(50, total - start) }, (_, index) => ({
            titulo: `Arquivo ${start + index + 1}`,
            url: `https://pncp.gov.br/arquivos/${start + index + 1}`
          }))
        );
      }
    });
    const [entry] = exportJson(await run(service)).documentos;
    const pages = requests.filter(url => url.pathname.endsWith('/arquivos')).map(url => url.searchParams.get('pagina'));
    assert.deepEqual(pages, changed ? ['1', '2'] : ['1', '2', '3']);
    assert(entry.listagens.historico.length > 0);
    if (changed) {
      assert(!Object.hasOwn(entry.listagens, 'arquivos'));
      assert.equal(entry.arquivos.length, 0);
      assert(entry.erros.some(error => error.secao === 'arquivos' && error.codigo === 'SOURCE_CHANGED'));
    } else {
      assert.deepEqual(entry.erros, []);
      assert.equal(entry.arquivos.length, 102);
      assert.equal(entry.arquivos.at(-1).titulo, 'Arquivo 102');
    }
  }
});

test('exportação detecta anexos repetidos com total estável e aceita títulos iguais', async () => {
  for (const [firstSequence, lastSequence, sameUrl, duplicate] of [
    [1, 51, true, false],
    [1, '0001', false, true],
    [undefined, undefined, true, true],
    [1, undefined, true, true],
    [undefined, 51, true, true]
  ]) {
    const { service, requests } = demoService({
      fail: url => {
        if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
        if (url.pathname.endsWith('/arquivos/quantidade')) return Response.json(51);
        if (!url.pathname.endsWith('/arquivos')) return null;
        const first = url.searchParams.get('pagina') === '1';
        return Response.json(
          Array.from({ length: first ? 50 : 1 }, (_, index) => {
            const number = first ? index + 1 : 51;
            return {
              titulo: 'Anexo.pdf',
              sequencialDocumento: number === 1 ? firstSequence : number === 51 ? lastSequence : number,
              url: `https://pncp.gov.br/arquivos/${!first && sameUrl ? 1 : number}`
            };
          })
        );
      }
    });

    const result = await run(service);
    const json = exportJson(result);
    const [entry] = json.documentos;
    assert.deepEqual(
      requests.filter(url => url.pathname.endsWith('/arquivos')).map(url => url.searchParams.get('pagina')),
      ['1', '2']
    );
    assert(entry.listagens.historico.length > 0);
    if (duplicate) {
      assert(!Object.hasOwn(entry.listagens, 'arquivos'));
      assert.deepEqual(entry.arquivos, []);
      assert.deepEqual(
        entry.erros.map(({ secao, codigo }) => [secao, codigo]),
        [['arquivos', 'SOURCE_CHANGED']]
      );
      assert.equal(json.resumo.erros, 1);
    } else {
      assert.deepEqual(entry.erros, []);
      assert.equal(entry.arquivos.length, 51);
      assert.equal(entry.arquivos[0].url, entry.arquivos.at(-1).url);
      assert.equal(entry.listagens.arquivos.at(-1).sequencialDocumento, '51');
    }
  }
});

test('exportação detecta sequencial ou URL repetidos dentro de cada termo', async () => {
  for (const sequencialDocumento of ['001', undefined]) {
    const file = { titulo: 'Anexo.pdf', url: 'https://pncp.gov.br/arquivo.pdf' };
    const { service } = demoService({
      fail: url => {
        if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 1), total: 1 });
        if (url.pathname.endsWith('/contratos/2026/1/arquivos/quantidade')) return Response.json(1);
        if (url.pathname.endsWith('/contratos/2026/1/arquivos')) return Response.json([file]);
        if (url.pathname.endsWith('/termos/quantidade')) return Response.json(2);
        if (url.pathname.endsWith('/termos'))
          return Response.json([{ sequencialTermoContrato: 1 }, { sequencialTermoContrato: 2 }]);
        if (url.pathname.endsWith('/termos/1/arquivos'))
          return Response.json([
            { ...file, sequencialDocumento: sequencialDocumento ? 1 : undefined },
            { ...file, sequencialDocumento, url: sequencialDocumento ? 'https://pncp.gov.br/outro.pdf' : file.url }
          ]);
        if (url.pathname.endsWith('/termos/2/arquivos')) return Response.json([{ ...file, sequencialDocumento: 1 }]);
        return null;
      }
    });
    const json = exportJson(await run(service, { document_type: 'contrato' }));
    const [entry] = json.documentos,
      [first, second] = entry.listagens.termos;
    assert.equal(first.arquivos, undefined);
    assert.equal(second.arquivos[0].sequencialDocumento, '1');
    assert.deepEqual(
      entry.arquivos.map(({ origem, url }) => [origem, url]),
      [
        ['termos/2', file.url],
        ['arquivos', file.url]
      ]
    );
    assert.deepEqual(
      entry.erros.map(({ secao, codigo }) => [secao, codigo]),
      [['termos/1', 'SOURCE_CHANGED']]
    );
    assert.equal(json.resumo.erros, 1);
  }
});

test('FULL-16: o limite de exportação não encerra a busca que aguarda o mesmo domínio', async () => {
  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  let calls = 0;
  const { service } = fixtureService(
    [document(1)],
    {
      handler: url => {
        if (!url.pathname.endsWith('/filters') || ++calls > 1) return null;
        started.resolve();
        return response.promise;
      }
    },
    { PNCP_MAX_FULL_EXPORT_BYTES: 1024 }
  );
  const input = { pncp_filters: { modalidades: ['6'] } };
  const exporting = assert.rejects(run(service, input), { code: 'FULL_EXPORT_RESPONSE_BYTES_LIMIT' });
  await started.promise;
  const searching = service.execute(query(input));
  response.resolve(Response.json({ filters: { modalidades: [{ id: 6, nome: 'x'.repeat(2048) }] } }));
  const [, search] = await Promise.all([exporting, searching]);
  assert.equal(search.total, 1);
  assert.equal(calls, 2);
});

test('FULL-17: rejeita consulta não objeto, trata numeroItem textual ou fora de faixa e aplica limite de listagem', async () => {
  const empty = fixtureService([]);
  for (const bad of [null, []])
    await assert.rejects(fullExport(empty.service, bad, new AbortController().signal, 'x'), { code: 'INVALID_TYPE' });
  assert.equal(empty.requests.length, 0);

  const missingIds = { orgao_cnpj: null, id: null, numero_controle_pncp: null };
  const missingIdentity = fixtureService([document(1, missingIds), document(2, missingIds)]);
  const withoutIds = exportJson(await run(missingIdentity.service));
  assert.equal(withoutIds.documentos.length, 2);
  assert.equal(withoutIds.resumo.erros, 2);
  for (const noId of withoutIds.documentos) {
    assert.equal(noId.identificacao, null);
    assert.deepEqual(
      noId.erros.map(e => [e.secao, e.codigo]),
      [['documento', 'MISSING_IDENTITY']]
    );
  }

  const mixedItems = fixtureService([document(1)], {
    itemQuantity: 2,
    items: () => [
      { numeroItem: '01', temResultado: true },
      { numeroItem: '9007199254740993', temResultado: true }
    ],
    handler: url =>
      url.pathname.endsWith('/itens/1/resultados')
        ? Response.json([{ sequencialResultado: 1, nomeRazaoSocialFornecedor: 'Empresa A' }])
        : null
  });
  const [itemDoc] = exportJson(await run(mixedItems.service)).documentos;
  assert.equal(itemDoc.itens[0].resultados.length, 1);
  assert.equal(itemDoc.itens[0].resultados[0].fornecedor, 'Empresa A');
  assert(itemDoc.erros.some(e => e.secao === 'itens/9007199254740993/resultados' && e.codigo === 'INVALID_ITEM'));

  const limitedRelated = demoService({
    settings: { PNCP_MAX_DETAIL_ITEMS: 10 },
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
      if (url.pathname.endsWith('/arquivos/quantidade')) return Response.json(20);
      if (url.pathname.endsWith('/arquivos'))
        return Response.json(Array.from({ length: 20 }, (_, i) => ({ titulo: `A${i + 1}`, url: null })));
      return null;
    }
  });
  const [limitedDoc] = exportJson(await run(limitedRelated.service)).documentos;
  assert(limitedDoc.erros.some(e => e.secao === 'arquivos' && e.codigo === 'DETAIL_ITEM_LIMIT'));

  // Um total informado acima do limite encerra a coleta na primeira página.
  const largeTotal = demoService({
    settings: { PNCP_MAX_DETAIL_ITEMS: 60 },
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
      if (url.pathname.endsWith('/arquivos/quantidade')) return Response.json(1000);
      if (url.pathname.endsWith('/arquivos'))
        return Response.json(Array.from({ length: 50 }, (_, i) => ({ titulo: `A${i + 1}`, url: null })));
      return null;
    }
  });
  const [largeDoc] = exportJson(await run(largeTotal.service)).documentos;
  assert(largeDoc.erros.some(e => e.secao === 'arquivos' && e.codigo === 'DETAIL_ITEM_LIMIT'));
  assert.equal(largeTotal.requests.filter(url => url.pathname.endsWith('/arquivos')).length, 1);
});

test('FULL-18: isola falhas em detalhes, resultados e filhos de contrato e coleta histórico até vazio', async () => {
  let historyCalls = 0;
  const { service } = demoService({
    fail: url => {
      if (url.pathname.endsWith('/contratos/2026/1')) return new Response('{}', { status: 500 });
      if (url.pathname.endsWith('/termos/1/arquivos')) return new Response('{}', { status: 500 });
      if (url.pathname.endsWith('/historico/quantidade')) return Response.json(0);
      if (url.pathname.endsWith('/historico')) {
        historyCalls++;
        const page = Number(url.searchParams.get('pagina'));
        return page === 1
          ? Response.json([{ tipoLogManutencaoNome: 'Inclusão', documentoTitulo: 'Contrato' }])
          : Response.json([]);
      }
      return null;
    }
  });
  const [contractDoc] = exportJson(await run(service, { document_type: 'contrato', q: 'firewall' })).documentos;
  assert.equal(contractDoc.detalhes, null);
  assert(contractDoc.erros.some(e => e.secao === 'detalhes' && e.codigo === 'PNCP_HTTP_ERROR'));
  assert(contractDoc.erros.some(e => e.secao === 'termos/1' && e.codigo === 'PNCP_HTTP_ERROR'));
  assert.equal(contractDoc.listagens.historico.length, 1);
  assert(historyCalls >= 2);

  const started = Promise.withResolvers(),
    response = Promise.withResolvers();
  let calls = 0;
  const shared = fixtureService(
    [document(1)],
    {
      handler: url => {
        if (!url.pathname.endsWith('/filters')) return null;
        if (++calls === 1) {
          started.resolve();
          return response.promise;
        }
        return Response.json({ filters: { modalidades: [{ id: 6, nome: 'Pregão' }] } });
      }
    },
    { PNCP_MAX_OPERATION_BYTES: 1024 }
  );
  const input = { pncp_filters: { modalidades: ['6'] } };
  const first = assert.rejects(shared.service.execute(query(input)), { code: 'OPERATION_BYTES_LIMIT' });
  await started.promise;
  const second = shared.service.execute(query(input));
  response.resolve(Response.json({ filters: { modalidades: [{ id: 6, nome: 'x'.repeat(2048) }] } }));
  const [, ok] = await Promise.all([first, second]);
  assert.equal(ok.total, 1);
  assert.equal(calls, 2);
});

test('exportação sonda a página seguinte ao histórico cheio e aplica o limite ao total real', async () => {
  for (const [actual, limit] of [
    [50, 51],
    [51, 51],
    [51, 50]
  ]) {
    const { service, requests } = demoService({
      settings: { PNCP_MAX_DETAIL_ITEMS: limit },
      fail: url => {
        if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 1), total: 1 });
        if (url.pathname.endsWith('/historico/quantidade')) return Response.json(50);
        if (!url.pathname.endsWith('/historico')) return null;
        const start = 50 * (Number(url.searchParams.get('pagina')) - 1);
        return Response.json(
          Array.from({ length: Math.min(50, actual - start) }, (_, index) => ({
            tituloDocumentoContrato: `Evento ${start + index + 1}`
          }))
        );
      }
    });
    const [entry] = exportJson(await run(service, { document_type: 'contrato' })).documentos;
    const history = requests.filter(url => url.pathname.endsWith('/historico'));
    assert.deepEqual(
      history.map(url => url.searchParams.get('pagina')),
      actual === 51 && limit === 51 ? ['1', '2', '3'] : ['1', '2']
    );
    assert.equal(requests.filter(url => url.pathname.endsWith('/historico/quantidade')).length, 1);
    if (actual > limit) {
      assert.equal(entry.listagens.historico, undefined);
      assert(entry.erros.some(error => error.secao === 'historico' && error.codigo === 'DETAIL_ITEM_LIMIT'));
    } else {
      assert.deepEqual(entry.erros, []);
      assert.equal(entry.listagens.historico.length, actual);
      assert.equal(entry.listagens.historico.at(-1).nome, `Evento ${actual}`);
    }
  }
});

test('falha na sondagem do histórico mantém eventos após alcançar o total declarado', async () => {
  for (const [total, failedPage, retained, code] of [
    [50, 2, 50, 'PNCP_HTTP_ERROR'],
    [50, 3, 51, 'PNCP_HTTP_ERROR'],
    [51, 2, undefined, 'PNCP_HTTP_ERROR'],
    [50, 2, undefined, 'OPERATION_BYTES_LIMIT']
  ]) {
    const { service, requests } = demoService({
      settings: { PNCP_MAX_OPERATION_BYTES: 16_384 },
      fail: url => {
        if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 1), total: 1 });
        if (url.pathname.endsWith('/historico/quantidade')) return Response.json(total);
        if (!url.pathname.endsWith('/historico')) return null;
        const page = Number(url.searchParams.get('pagina'));
        if (page === failedPage)
          return code === 'PNCP_HTTP_ERROR'
            ? new Response(null, { status: 404 })
            : Response.json([{ tituloDocumentoContrato: 'x'.repeat(16_384) }]);
        return Response.json(
          Array.from({ length: page === 1 ? 50 : 1 }, (_, index) => ({
            tituloDocumentoContrato: `Evento ${(page - 1) * 50 + index + 1}`
          }))
        );
      }
    });
    const result = await run(service, { document_type: 'contrato' });
    const json = exportJson(result);
    const [entry] = json.documentos;
    assert.equal(requests.filter(url => url.pathname.endsWith('/historico')).length, failedPage);
    assert.equal(entry.listagens.historico?.length, retained);
    assert.deepEqual(
      entry.erros.map(({ secao, codigo }) => [secao, codigo]),
      [['historico', code]]
    );
    if (retained !== undefined) {
      assert.equal(entry.listagens.historico.at(-1).nome, `Evento ${retained}`);
      assert.equal(
        entry.erros[0].mensagem,
        'Não foi possível confirmar se o histórico está completo. PNCP retornou HTTP 404.'
      );
    }
    assert.equal(json.resumo.erros, 1);
    assert.equal(result.metadata.errors, 1);
  }
});

test('FULL-19: registra filhos sem sequencial no documento e no resumo e preserva a coleta dos demais', async () => {
  const numberFields = {
    termos: 'numeroTermoContrato',
    empenhos: 'numeroEmpenho',
    instrumentocobranca: 'numeroInstrumentoCobranca'
  };
  const { service } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 1), total: 1 });
      if (url.pathname.endsWith('/termos/quantidade')) return Response.json(2);
      const resource = url.pathname.split('/').at(-1);
      if (!Object.hasOwn(numberFields, resource)) return null;
      const [valid] = demoDocumentRelated({ type: 'contrato' }, resource);
      const records = [{ [numberFields[resource]]: 'Sem sequencial' }, valid];
      return Response.json(resource === 'empenhos' ? { data: records, totalRegistros: records.length } : records);
    }
  });

  const result = await run(service, { document_type: 'contrato' });
  const json = exportJson(result);
  const [doc] = json.documentos;
  assert.equal(result.metadata.errors, 3);
  assert.equal(json.resumo.erros, 3);
  for (const resource of Object.keys(numberFields)) {
    const error = doc.erros.find(error => error.secao === resource);
    assert.equal(error?.codigo, 'MISSING_IDENTITY');
    assert.match(error.mensagem, /registro 1/);
    const [missing, valid] = doc.listagens[resource];
    assert.equal(missing.sequencial, null);
    assert(missing.fields.some(field => field.value === 'Sem sequencial'));
    assert.equal(valid.sequencial, '1');
    assert((resource === 'termos' ? valid.arquivos : valid.detalhe).length > 0);
  }
  assert(doc.detalhes.fields.length > 0);
  assert(doc.arquivos.some(file => file.origem === 'termos/1' && file.url));
});

test('FULL-20: filhos duplicados com total estável invalidam a listagem antes de consultar detalhes e anexos', async () => {
  const sequenceFields = {
    termos: 'sequencialTermoContrato',
    empenhos: 'sequencialEmpenho',
    instrumentocobranca: 'sequencialInstrumentoCobranca'
  };
  const { service, requests } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 2), total: 2 });
      if (url.pathname.endsWith('/contratos/2026/1/termos/quantidade')) return Response.json(51);
      const match = url.pathname.match(/\/contratos\/2026\/1\/([^/]+)$/);
      const resource = match?.[1];
      if (!Object.hasOwn(sequenceFields, resource)) return null;
      const field = sequenceFields[resource];
      const page = url.searchParams.get('pagina');
      const records =
        resource === 'instrumentocobranca'
          ? [{ [field]: 1 }, { [field]: '001' }]
          : page === '2'
            ? [{ [field]: '001' }]
            : Array.from({ length: 50 }, (_, i) => ({ [field]: i + 1 }));
      return Response.json(resource === 'empenhos' ? { data: records, totalRegistros: 51 } : records);
    }
  });

  const result = await run(service, { document_type: 'contrato' });
  const json = exportJson(result);
  const [affected, healthy] = json.documentos;
  for (const resource of Object.keys(sequenceFields)) {
    assert.equal(Object.hasOwn(affected.listagens, resource), false);
    assert(affected.erros.some(error => error.secao === resource && error.codigo === 'SOURCE_CHANGED'));
    assert(
      !requests.some(
        url => url.pathname.includes(`/contratos/2026/1/${resource}/`) && !url.pathname.endsWith('/quantidade')
      )
    );
    const [child] = healthy.listagens[resource];
    assert.equal(child.sequencial, '1');
    assert((resource === 'termos' ? child.arquivos : child.detalhe).length > 0);
  }
  for (const resource of ['termos', 'empenhos'])
    assert.deepEqual(
      requests
        .filter(url => url.pathname.endsWith(`/contratos/2026/1/${resource}`))
        .map(url => url.searchParams.get('pagina')),
      ['1', '2']
    );
  assert(affected.listagens.historico.length > 0);
  assert(affected.arquivos.every(file => file.origem === 'arquivos'));
  assert.deepEqual(healthy.erros, []);
  assert.equal(json.resumo.erros, 3);
  assert.equal(result.metadata.errors, 3);
});

test('A exportação invalida listas vinculadas com a mesma ata ou contrato em páginas distintas', async () => {
  const { service } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
      const ata = url.pathname.endsWith('/compras/2026/1/atas');
      if (!ata && !url.pathname.endsWith('/contratos/contratacao/2026/1')) return null;
      const page = +url.searchParams.get('pagina');
      const record = n =>
        ata
          ? { numeroControlePNCP: `00000000000000-1-1/2026-${n}`, sequencialAta: n }
          : {
              numeroControlePNCP: `00000000000000-2-${n}/2026`,
              sequencialContrato: n,
              anoContrato: 2026,
              orgaoEntidade: { cnpj: '00000000000000' }
            };
      const data =
        page === 1
          ? Array.from({ length: 50 }, (_, i) => record(i + 1))
          : [
              ata
                ? { numeroControlePNCP: '00000000000000-1-0001/2026-0001' }
                : { numeroControlePNCP: '00000000000000-2-0001/2026' }
            ];
      return Response.json({ data, totalRegistros: 51, numeroPagina: page });
    }
  });
  const [entry] = exportJson(await run(service)).documentos;
  assert.equal(entry.listagens.atas, undefined);
  assert.equal(entry.listagens.contratos, undefined);
  assert.deepEqual(
    entry.erros.map(({ secao, codigo }) => [secao, codigo]),
    [
      ['atas', 'SOURCE_CHANGED'],
      ['contratos', 'SOURCE_CHANGED']
    ]
  );
  assert(entry.listagens.historico.length > 0);
});

test('A exportação sinaliza resultados homologados repetidos sem apagar os dados do item', async () => {
  const { service } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoDocuments.slice(0, 1), total: 1 });
      if (url.pathname.endsWith('/itens/1/resultados'))
        return Response.json([{ sequencialResultado: 1 }, { sequencialResultado: '0001' }]);
      return null;
    }
  });
  const [entry] = exportJson(await run(service)).documentos;
  assert.equal(entry.itens[0].numeroItem, 1);
  assert.equal(entry.itens[0].resultados, undefined);
  assert.deepEqual(
    entry.erros.map(({ secao, codigo }) => [secao, codigo]),
    [['itens/1/resultados', 'INVALID_UPSTREAM']]
  );
});

test('FULL-21: exportação completa consulta instrumentos de cobrança frescos e reutiliza a própria cópia entre páginas', async () => {
  let billing = [];
  const { service, requests } = demoService({
    fail: url => {
      if (url.pathname === '/api/search') return Response.json({ items: demoContracts.slice(0, 1), total: 1 });
      if (url.pathname.endsWith('/instrumentocobranca')) return Response.json(billing);
      if (/\/instrumentocobranca\/\d+$/.test(url.pathname))
        return Response.json({ numeroInstrumentoCobranca: url.pathname.split('/').at(-1), valorTotal: '10.00' });
      return null;
    }
  });
  const contract = { type: 'contrato', cnpj: '00000000000000', ano: '2026', sequencial: '1' };
  // Painel de detalhes popula o cache de listas não paginadas com uma lista vazia.
  assert.equal((await service.documentRelated(contract, 'instrumentocobranca', 1, 10)).total, 0);
  // Depois a fonte passa a retornar 51 instrumentos de cobrança (mais de uma página na exportação).
  billing = Array.from({ length: 51 }, (_, i) => ({
    sequencialInstrumentoCobranca: i + 1,
    numeroInstrumentoCobranca: String(i + 1)
  }));
  const [entry] = exportJson(await run(service, { document_type: 'contrato' })).documentos;
  assert.equal(entry.listagens.instrumentocobranca.length, 51);
  assert.equal(entry.listagens.instrumentocobranca[50].sequencial, '51');
  assert.deepEqual(entry.erros, []);
  // 1 consulta do painel + 1 consulta da exportação (reutilizada na segunda página da exportação).
  assert.equal(requests.filter(url => url.pathname.endsWith('/instrumentocobranca')).length, 2);
});
