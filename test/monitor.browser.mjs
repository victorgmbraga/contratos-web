import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { demoIrp } from './demo-fixtures.js';
import { launchTestBrowser } from './browser-launch.js';
import { createStaticServer } from './static-server.js';
import { routePncp } from './pncp-route.js';
const app = createStaticServer(new URL('../dist-browser/', import.meta.url));
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const browser = await launchTestBrowser();
const base = 'http://127.0.0.1:' + app.server.address().port + '/';
try {
  const context = await browser.newContext();
  const requests = [];
  await routePncp(context, requests);
  await context.route('**/browser-config.json', route => route.fulfill({ json: { PNCP_REQUESTS_PER_SECOND: 100000 } }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const click = id => page.locator('#' + id).click();
  const row = page.locator('.results-row').first();
  const close = async () => {
    await page.locator('#details-dialog .close-dialog').click();
    await page.waitForURL(u => !u.searchParams.has('detalhe'));
  };
  await page.goto(base + '?tipos_documento=irp');
  await row.waitFor();
  await click('search-help-button');
  await page.locator('#save-search-name').fill('Intenções');
  await page.locator('#save-search-form button').click();
  await page.keyboard.press('Escape');
  await row.click();
  await click('favorite-button');
  await click('detail-tab-historico');
  await page.locator('#detail-tab-historico[data-state="loaded"]').waitFor();
  await close();
  await row.click();
  await click('detail-tab-historico');
  await page.getByText(/Consulta recente/).waitFor();
  assert.equal(requests.filter(u => u.includes('/historico?')).length, 1);
  await close();
  await page.reload();
  await row.waitFor();
  await context.route(
    'https://pncp.gov.br/api/search?**',
    route =>
      route.fulfill({
        json: {
          items: [
            { ...demoIrp, cancelado: true },
            {
              ...demoIrp,
              id: 'irp2',
              numero_sequencial: '4',
              numero_controle_pncp: '00000000000000-3-000004/2026',
              item_url: '/irp/00000000000000/2026/4'
            }
          ],
          total: 2
        },
        headers: { 'Access-Control-Allow-Origin': '*' }
      }),
    { times: 1 }
  );
  await click('refresh-button');
  await page
    .locator('#notice-message')
    .filter({ hasText: /Novos: 1 · Atualizados: 1/ })
    .waitFor();
  await click('search-help-button');
  assert.equal(await page.locator('#search-changes a').count(), 2);
  await page.locator('#favorite-list a').click();
  await page.locator('#favorite-button[aria-pressed=true]').waitFor();
  await close();
  console.log('PASS Favorito persistente, mudanças na busca salva e histórico recente da IRP');
  await page.goto(base + '?detalhe=pcaorgao/00000000000000/2026/7&aba=itens');
  await page.locator('#detail-panel-itens').getByText('00000000000000-1-000001/2026', { exact: true }).click();
  await page.waitForURL(u => u.searchParams.get('detalhe') === 'edital/00000000000000/2026/1');
  await page.locator('.purchase-cycle summary').click();
  await page.locator('.purchase-cycle').getByText('Contratos', { exact: true }).click();
  await page.locator('#detail-panel-contratos').getByText('Abrir Contrato', { exact: true }).first().click();
  await page.waitForURL(u => u.searchParams.get('detalhe') === 'contrato/00000000000000/2026/1');
  await click('details-back');
  await page.locator('#detail-tab-contratos[aria-selected=true]').waitFor();
  console.log('PASS Ciclo da contratação navega até o contrato e retorna à listagem');
  for (const [type, action] of [
    ['pcaorgao', 'items'],
    ['irp', 'excel']
  ]) {
    await page.goto(base + '?tipos_documento=' + type);
    await row.waitFor();
    await click('export-button');
    const [download] = await Promise.all([page.waitForEvent('download'), click('export-' + action + '-button')]);
    assert.match(download.suggestedFilename(), /\.xlsx$/);
    const file = await readFile(await download.path());
    assert.equal(file.readUInt32LE(0), 0x04034b50);
    assert.equal(file.readUInt16LE(file.length - 12), action === 'items' ? 6 : 11);
  }
  assert.deepEqual(errors, []);
  console.log('PASS Excel de itens do PCA e planilha completa de IRP gerados no Worker');
} finally {
  await browser.close();
  app.server.close();
}
