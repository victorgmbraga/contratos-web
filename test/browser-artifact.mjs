import { diagnoseBrowserFailure } from './browser-diagnostics.js';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createStaticServer } from './static-server.js';
import { launchTestBrowser } from './browser-launch.js';
import { assertBrowserLayout } from './browser-layout.js';
import { demoDocument, demoDocuments } from './demo-fixtures.js';
import { routePncp } from './pncp-route.js';
import { PROTOCOL_VERSION } from '../src/browser/protocol.js';
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
assert.deepEqual(
  Object.keys(manifest.dependencies || {}),
  [],
  'O artefato deve permanecer sem dependências de produção.'
);
const headersFile = await readFile(new URL('../dist-browser/_headers', import.meta.url), 'utf8');
assert.match(
  headersFile,
  /Content-Security-Policy: [^\n]*frame-ancestors 'self'/,
  'Cabeçalhos preservam frame-ancestors'
);
assert.match(headersFile, /X-Content-Type-Options: nosniff/);
assert.match(headersFile, /Referrer-Policy: no-referrer/);
assert.doesNotMatch(headersFile, /unsafe-inline/, 'O artefato não depende de estilos injetados');
assert.match(headersFile, /\/assets\/\*\n {2}! Cache-Control\n {2}Cache-Control: public, max-age=31536000, immutable/);
const swSource = await readFile(new URL('../dist-browser/sw.js', import.meta.url), 'utf8');
assert.match(swSource, /^const BUILD = '[a-f0-9]{12}';$/m);
console.log(
  'PASS Cabeçalhos de segurança do artefato (CSP, nosniff, referrer, cache imutável e versão do Service Worker)'
);
const browser = await launchTestBrowser();
try {
  for (const prefix of ['/', '/contratos-web/']) {
    const app = createStaticServer(new URL('../dist-browser/', import.meta.url), prefix);
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const context = await browser.newContext();
    const pncpRequests = [];
    await routePncp(context, pncpRequests);
    await context.route('**/browser-config.json', route =>
      route.fulfill({ json: { PNCP_REQUESTS_PER_SECOND: 100000, PNCP_MAX_RETRIES: 0 } })
    );
    const page = await context.newPage(),
      api = [],
      errors = [];
    page.on('request', r => {
      const u = new URL(r.url());
      if (u.hostname === '127.0.0.1' && u.pathname.includes('/api/')) api.push(r.url());
    });
    page.on('pageerror', e => errors.push(e.message));
    try {
      await page.goto(`http://127.0.0.1:${app.server.address().port}${prefix}`);
      await page.waitForFunction(() => document.querySelector('#result-title').textContent === '64 editais');
      for (const [type, title] of [
        ['ata', '24 atas'],
        ['contrato', '32 contratos'],
        ['edital', '64 editais']
      ]) {
        await page.locator('#document-type').selectOption(type);
        await page.waitForFunction(title => document.querySelector('#result-title').textContent === title, title);
        assert.equal(await page.locator('#result-info').isVisible(), true, `Rodapé de ${type} em ${prefix}`);
        assert.match(await page.locator('#result-info').innerText(), /Exibindo 1-\d+ de/);
      }
      assert.deepEqual(api, []);
      assert.deepEqual(errors, []);
      await page.locator('#theme-button').click();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('#result-title').textContent === '64 editais');
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      await page.locator('#theme-button').click();
      console.log('PASS Artefato de produção, assets e Worker em ' + prefix);
      if (prefix === '/') await assertBrowserLayout(browser, `http://127.0.0.1:${app.server.address().port}${prefix}`);
      await page.goto(
        `http://127.0.0.1:${app.server.address().port}${prefix}?tipos_documento=contrato&possui_nfe=false&ordenacao=data&pagina=1#resultados`
      );
      await page.waitForFunction(() => document.querySelector('#result-title').textContent === '8 contratos');
      assert.equal(await page.locator('#document-type').inputValue(), 'contrato');
      assert.equal(await page.locator('#order').inputValue(), 'data');
      assert.equal(new URL(page.url()).searchParams.get('possui_nfe'), 'false');
      assert.equal(new URL(page.url()).hash, '#resultados');
      console.log('PASS Link compartilhado no build de produção preserva filtro Não, ordenação e caminho em ' + prefix);
      const nativeDetail = demoDocument('edital', '1');
      await page.goto(
        `http://127.0.0.1:${app.server.address().port}${prefix}?detalhe=edital/00000000000000/2026/1&aba=arquivos&ufs=GO`
      );
      const waitDirect = () =>
        page.waitForFunction(
          () =>
            document.querySelector('#details-dialog').open &&
            [...document.querySelectorAll('.detail-tab')].every(tab => tab.dataset.state === 'loaded') &&
            !document.querySelector('#export-button').disabled
        );
      await waitDirect();
      assert.equal(await page.locator('#detail-tab-arquivos').getAttribute('aria-selected'), 'true');
      assert((await page.locator('#detail-panel-detalhes dt').count()) > 12);
      assert.equal(await page.locator('#details-kind').innerText(), 'Edital nº 1/2026');
      assert.equal(await page.locator('.detail-object').innerText(), nativeDetail.objetoCompra);
      assert.equal(new URL(page.url()).searchParams.has('demo'), false);
      assert.equal(
        pncpRequests.filter(url => new URL(url).pathname === '/api/consulta/v1/orgaos/00000000000000/compras/2026/1')
          .length,
        1
      );
      assert(!pncpRequests.some(url => new URL(url).pathname === '/api/pncp/v1/orgaos/00000000000000/compras/2026/1'));
      assert(
        pncpRequests.some(url => new URL(url).pathname === '/api/pncp/v1/orgaos/00000000000000/compras/2026/1/arquivos')
      );
      await page.reload();
      await waitDirect();
      assert.equal(await page.locator('#detail-tab-arquivos').getAttribute('aria-selected'), 'true');
      assert.deepEqual(errors, []);
      console.log(
        'PASS Link direto no build de produção usa a API de consulta sem acessar a rota antiga com HTTP 301 em ' +
          prefix
      );
      if (prefix === '/') {
        await context.route(
          'https://pncp.gov.br/api/pncp/v1/orgaos/00000000000000/compras/2026/1/itens/quantidade',
          route => route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' } }),
          { times: 1 }
        );
        await page.goto(
          `http://127.0.0.1:${app.server.address().port}/?detalhe=edital/00000000000000/2026/1&aba=itens`
        );
        const itemsPanel = page.locator('#detail-panel-itens'),
          retryItems = itemsPanel.getByRole('button', { name: 'Tentar consultar itens' }),
          itemsTitle = itemsPanel.getByRole('heading', { name: /^Itens da contratação/ });
        await retryItems.waitFor();
        await retryItems.press('Enter');
        assert.equal(await itemsTitle.evaluate(node => node === document.activeElement), true);
        await waitDirect();
        await itemsPanel.locator('.item-card').first().waitFor();
        assert.equal(await itemsTitle.evaluate(node => node === document.activeElement), true);
        console.log('PASS Repetir consulta de itens pelo teclado mantém o foco na seção durante e após a consulta');

        // Detalhes e Arquivos também ocultam o botão de nova tentativa; o foco não pode cair no body.
        const purchase = 'https://pncp.gov.br/api/consulta/v1/orgaos/00000000000000/compras/2026/1',
          fileCount = 'https://pncp.gov.br/api/pncp/v1/orgaos/00000000000000/compras/2026/1/arquivos/quantidade',
          fail = route => route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*' } }),
          release = Promise.withResolvers();
        // A rota registrada depois tem prioridade: a primeira consulta falha e a seguinte aguarda o teste.
        await context.route(
          fileCount,
          async route => {
            await release.promise;
            await route.fallback();
          },
          { times: 1 }
        );
        await context.route(fileCount, fail, { times: 1 });
        await context.route(purchase, fail, { times: 1 });
        await page.goto(
          `http://127.0.0.1:${app.server.address().port}/?detalhe=edital/00000000000000/2026/1&aba=detalhes`
        );
        const dialog = page.locator('#details-dialog'),
          focusInDialog = () => dialog.evaluate(node => node.open && node.contains(document.activeElement)),
          detailsPanel = page.locator('#detail-panel-detalhes'),
          retryDetails = detailsPanel.getByRole('button', { name: 'Tentar novamente' });
        await retryDetails.waitFor();
        await retryDetails.press('Enter');
        assert.equal(await detailsPanel.evaluate(node => node === document.activeElement), true);
        await page.locator('#detail-tab-detalhes[data-state="loaded"]').waitFor();
        await page.locator('#detail-panel-detalhes[aria-busy="false"]').waitFor();
        assert.equal(await retryDetails.isHidden(), true);
        assert.equal(await detailsPanel.evaluate(node => node === document.activeElement), true);
        assert.equal(await focusInDialog(), true);

        await page.locator('#detail-tab-arquivos').click();
        const filesPanel = page.locator('#detail-panel-arquivos'),
          retryFiles = filesPanel.getByRole('button', { name: 'Consultar Arquivos novamente' }),
          filesTitle = filesPanel.getByRole('heading', { name: 'Arquivos' });
        await retryFiles.waitFor();
        try {
          await retryFiles.press('Enter');
          await page.locator('#detail-panel-arquivos[aria-busy="true"]').waitFor();
          assert.equal(await filesTitle.evaluate(node => node === document.activeElement), true);
          assert.equal(await focusInDialog(), true);
          // A chegada dos arquivos deve respeitar a escolha de outra aba.
          await page.locator('#detail-tab-detalhes').click();
        } finally {
          release.resolve();
        }
        await page.locator('#detail-tab-arquivos[data-state="loaded"]').waitFor();
        await filesPanel.locator('.related-card').first().waitFor({ state: 'attached' });
        assert.equal(await retryFiles.isHidden(), true);
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'detail-tab-detalhes');
        assert.equal(await focusInDialog(), true);
        console.log(
          'PASS Repetir Detalhes e Arquivos pelo teclado mantém o foco na aba sem retomá-lo após o usuário mudar de aba'
        );

        const total = demoDocuments.filter(doc => doc.description.toLowerCase().includes('firewall')).length;
        await page.goto(`http://127.0.0.1:${app.server.address().port}/?q=firewall`);
        await page.waitForFunction(
          title => document.querySelector('#result-title').textContent === title,
          `${total} editais`
        );
        await page.locator('#export-button').click();
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.getByRole('menuitem', { name: /Exportação completa/ }).click()
        ]);
        assert.match(download.suggestedFilename(), /^contratos-web-completa-\d{8}T\d{6}Z\.json$/);
        const json = JSON.parse(await readFile(await download.path(), 'utf8'));
        assert.equal(json.formato, 'contratos-web/exportacao-completa');
        assert.equal(json.consulta.criterios.q, 'firewall');
        assert.equal(json.documentos.length, total);
        assert.equal(json.resumo.erros, 0);
        assert(json.documentos.some(doc => doc.itens.some(item => item.resultados?.length)));
        const files = json.documentos.flatMap(doc => doc.arquivos);
        assert(files.length > 0);
        assert.equal(json.resumo.arquivos, files.length);
        assert.equal(json.resumo.links_disponiveis, files.filter(file => file.url).length);
        console.log('PASS Menu da exportação completa baixa JSON válido com detalhes, itens e links dos arquivos');

        await context.route('https://pncp.gov.br/**/contratos/2021/30/historico/quantidade', route =>
          route.fulfill({ json: 1, headers: { 'Access-Control-Allow-Origin': '*' } })
        );
        // S48: empenho do contrato 30/2021 (sequencial 9) não deve vazar para o filho do contrato 13638/2026.
        await context.route('https://pncp.gov.br/**/orgaos/10870883000144/contratos/2021/30/empenhos?*', route =>
          route.fulfill({
            json: { data: [{ sequencialEmpenho: 9, numeroEmpenho: '2021NE000009' }], totalRegistros: 1 },
            headers: { 'Access-Control-Allow-Origin': '*' }
          })
        );
        await page.goto(`http://127.0.0.1:${app.server.address().port}/pncp-diagnostic.html`);
        const output = page.locator('#diagnostic-output'),
          readEvidence = async () => JSON.parse(await output.textContent()),
          saveEvidence = async () => {
            const [download] = await Promise.all([
              page.waitForEvent('download'),
              page.locator('#diagnostic-save').click()
            ]);
            return JSON.parse(await readFile(await download.path(), 'utf8'));
          };
        await page.locator('#diagnostic-run').click();
        await page.getByText('Verificação concluída.').waitFor({ timeout: 60000 });
        const completed = await readEvidence(),
          history = completed.samples.find(sample => sample.name === 'contrato / historico'),
          filters = completed.samples.find(sample => sample.name === 'Filtros'),
          commitmentList = completed.samples.find(sample => sample.name === 'contrato / empenhos'),
          commitmentChild = completed.samples.find(sample => sample.name === 'Registro filho / empenhos');
        assert.equal(completed.samples.find(sample => sample.name === 'Busca PCA').ok, true);
        assert.equal(completed.samples.find(sample => sample.name === 'Busca IRP').ok, true);
        assert.equal(history.ok, true);
        assert.equal(history.total, null);
        assert.equal(filters.ok, true);
        assert.equal(Object.hasOwn(filters, 'total'), false);
        assert.equal(commitmentList.ok, true);
        assert.equal(commitmentList.total, 1);
        assert.equal(commitmentChild.payload.document.sequencial, '13638');
        assert.equal(commitmentChild.payload.sequence, '1');
        assert.deepEqual(await saveEvidence(), completed);

        await page.evaluate(() => {
          window.fetch = (_url, { signal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
        });
        await page.locator('#diagnostic-run').focus();
        await page.keyboard.press('Enter');
        const started = await readEvidence();
        assert.equal(await page.locator('#diagnostic-status').textContent(), 'Verificando acesso ao PNCP…');
        assert.equal(
          await page.evaluate(() => document.activeElement?.id),
          'diagnostic-cancel',
          'Acionar Verificar acesso por teclado move o foco para Cancelar (S52)'
        );
        assert.deepEqual(started.samples, []);
        assert.equal(Object.hasOwn(started, 'window_fetch'), false);
        await page.keyboard.press('Enter');
        await page.getByText('Verificação cancelada.').waitFor();
        assert.equal(
          await page.evaluate(() => document.activeElement?.id),
          'diagnostic-run',
          'Cancelar focado devolve o foco para Verificar acesso (S52)'
        );
        assert.deepEqual(await readEvidence(), started);
        assert.deepEqual(await saveEvidence(), started);
        console.log('PASS Diagnóstico preserva total desconhecido e salva apenas a evidência da execução atual');

        await page.evaluate(() => {
          document.body.dataset.probeCancelled = 'false';
          const chunk = new Uint8Array(1024 * 1024);
          window.fetch = async () =>
            new Response(
              new ReadableStream({
                pull: stream => stream.enqueue(chunk),
                cancel: () => {
                  document.body.dataset.probeCancelled = 'true';
                }
              })
            );
        });
        await page.locator('#diagnostic-run').click();
        await page.getByText('Limite de 5 MiB.').waitFor();
        assert.equal((await readEvidence()).window_fetch.status, 200);
        await page.waitForFunction(() => document.body.dataset.probeCancelled === 'true');
        await page.locator('#diagnostic-cancel').click();
        await page.getByText('Verificação cancelada.').waitFor();
        console.log('PASS Diagnóstico cancela a leitura de uma resposta acima do limite de bytes');
      }
    } catch (error) {
      await diagnoseBrowserFailure(error);
      throw error;
    } finally {
      await context.close();
      await app.close();
    }
  }

  const assets = await readdir(new URL('../dist-browser-test/assets/', import.meta.url));
  const workerFile = assets.find(name => /^worker-.*\.js$/.test(name));
  assert(workerFile);
  const app = createStaticServer(new URL('../dist-browser-test/', import.meta.url));
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${app.server.address().port}/pncp-diagnostic.html`);
    const report = await page.evaluate(
      async ([workerPath, version]) => {
        const worker = new Worker(workerPath, { type: 'module' }),
          pending = new Map();
        let seq = 0,
          beats = 0;
        const timer = setInterval(() => beats++, 10);
        worker.onmessage = ({ data }) => {
          const task = pending.get(data.id);
          if (!task) return;
          if (data.progress) {
            task.progress?.(data.progress);
            return;
          }
          pending.delete(data.id);
          data.error ? task.reject(data.error) : task.resolve(data.result);
        };
        function call(message, progress) {
          const id = String(++seq);
          return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject, progress });
            worker.postMessage({ ...message, id });
          });
        }
        try {
          await call({ type: 'init', version, config: { PNCP_REQUESTS_PER_SECOND: 100000, PNCP_PAGE_SIZE: 100 } });
          const started = performance.now(),
            progress = [];
          const result = await call({ method: 'export', payload: { query: { q: 'benchmark-ui' } } }, p =>
            progress.push(p)
          );
          const report = {
            rows: result.metadata.exported_rows,
            bytes: result.chunks.reduce((n, c) => n + c.byteLength, 0),
            requests: result.metadata.upstream_requests,
            pages: progress.length,
            elapsed_ms: Math.round(performance.now() - started),
            interface_ticks: beats,
            metadata_has_documents: 'data' in result.metadata,
            worker_heap_measurement: 'unavailable'
          };
          let cancelId = String(seq + 1),
            lastProgress;
          try {
            await call({ method: 'export', payload: { query: { q: 'benchmark-ui' } } }, p => {
              lastProgress = p;
              worker.postMessage({ type: 'cancel', id: cancelId });
            });
            report.cancelled = false;
          } catch (e) {
            report.cancelled = e.name === 'AbortError';
            report.cancelled_after_rows = lastProgress?.rows;
          }
          const next = await call({ method: 'execute', payload: { query: { document_type: 'ata' } } });
          report.recovered_total = next.total;
          return report;
        } finally {
          clearInterval(timer);
          worker.terminate();
        }
      },
      ['./assets/' + workerFile, PROTOCOL_VERSION]
    );
    assert.equal(report.rows, 10000);
    assert.equal(report.requests, 100);
    assert.equal(report.pages, 100);
    assert(report.interface_ticks > 10);
    assert.equal(report.metadata_has_documents, false);
    assert.equal(report.cancelled, true);
    assert.equal(report.recovered_total, 24);
    console.log(
      'PASS Exportação de 10.000 documentos no Worker, interface responsiva e cancelamento ' + JSON.stringify(report)
    );
  } catch (error) {
    await diagnoseBrowserFailure(error);
    throw error;
  } finally {
    await page.close();
    await app.close();
  }
  const productionFiles = await readdir(new URL('../dist-browser/assets/', import.meta.url));
  for (const name of productionFiles.filter(n => n.endsWith('.js'))) {
    const code = await readFile(new URL('../dist-browser/assets/' + name, import.meta.url), 'utf8');
    assert(
      !/node:|EnvHttpProxyAgent|process\.env|benchmark-ui|falha-ui/.test(code),
      name + ' contém dependência ou fixture indevida'
    );
  }
  console.log('PASS Bundles de produção sem dependências de Node, variáveis do processo ou fixtures de teste');
} catch (error) {
  await diagnoseBrowserFailure(error);
  throw error;
} finally {
  await browser.close();
}
