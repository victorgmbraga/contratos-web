import { diagnoseBrowserFailure } from './browser-diagnostics.js';
import assert from 'node:assert/strict';
import { launchTestBrowser } from './browser-launch.js';
import { createStaticServer } from './static-server.js';

const app = createStaticServer(new URL('../dist-browser-test/', import.meta.url));
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
const browser = await launchTestBrowser(),
  context = await browser.newContext(),
  errors = [],
  requests = [];
const page = await context.newPage(),
  base = `http://127.0.0.1:${app.server.address().port}/`;
page.on('pageerror', error => errors.push(error.message));
await page.exposeFunction('__observeDetailLink', message => requests.push(message));
await page.addInitScript(() => {
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    postMessage(message, ...args) {
      window.__observeDetailLink(message);
      return super.postMessage(message, ...args);
    }
  };
});
const waitLoaded = () =>
  page.waitForFunction(
    () =>
      document.querySelector('#details-dialog').open &&
      [...document.querySelectorAll('.detail-tab')].every(tab => tab.dataset.state === 'loaded') &&
      !document.querySelector('#export-button').disabled
  );
const waitTab = tab =>
  page.waitForFunction(
    tab =>
      document.querySelector(`#detail-tab-${tab}`)?.getAttribute('aria-selected') === 'true' &&
      new URL(location.href).searchParams.get('aba') === tab,
    tab
  );
const calls = method => requests.filter(message => message.method === method).length;

try {
  await page.goto(base + '?detalhe=irp/00000000000000/2026/3&aba=itens');
  await waitTab('itens');
  await page.locator('#detail-tab-arquivos[data-state=loaded]').waitFor();
  assert.equal(await page.locator('#detail-tab-historico').getAttribute('data-state'), 'deferred');
  assert.equal(calls('details'), 0);
  await page.getByRole('button', { name: 'Próxima página de Itens', exact: true }).click();
  await page.getByText('Caderno escolar 11', { exact: true }).waitFor();
  await page.locator('#detail-tab-arquivos').click();
  assert.match(
    await page.locator('#detail-panel-arquivos a').first().getAttribute('href'),
    /irp\/2026\/3\/arquivos\/1/
  );
  await page.locator('#detail-tab-historico').click();
  await waitLoaded();
  assert.match(await page.locator('#detail-panel-historico').innerText(), /Item 1/);
  await page.locator('#detail-tab-detalhes').click();
  assert.match(await page.locator('#detail-panel-detalhes').innerText(), /17:30 \(horário de Brasília\)/);
  console.log('PASS IRP com prazo, itens, arquivos e histórico sob demanda');
  await page.goto(base + '?tipos_documento=pcaorgao');
  await page.locator('.results-row button').filter({ hasText: 'PCA 2026' }).first().click();
  await waitLoaded();
  assert.match(await page.locator('#detail-panel-detalhes').innerText(), /difere do consolidado/);
  await page.locator('#detail-tab-categorias').click();
  assert.match(await page.locator('#detail-panel-categorias').innerText(), /Material/);
  await page.locator('#detail-tab-unidades').click();
  await page.getByRole('button', { name: 'Ver itens da unidade' }).click();
  await waitLoaded();
  await waitTab('itens');
  assert.equal(new URL(page.url()).searchParams.get('detalhe'), 'pcaorgao/00000000000000/2026/7');
  await page.getByRole('button', { name: 'Próxima página de Itens planejados' }).click();
  await page.getByText('Caderno 11', { exact: true }).waitFor();
  await page.locator('#details-back').click();
  await waitTab('unidades');
  await page.goBack();
  await waitTab('itens');
  await page.reload();
  await waitLoaded();
  await waitTab('itens');
  assert.equal(await page.locator('#detail-panel-itens .related-card').count(), 10);
  console.log('PASS PCA por órgão, categorias, itens da unidade, paginação e link direto');
  for (const [type, identity, tab, resources] of [
    ['edital', 'edital/00000000000000/2026/1', 'itens', 4],
    ['ata', 'ata/00000000000000/2026/1/1', 'partesenvolvidas', 4],
    ['contrato', 'contrato/00000000000000/2026/1', 'historico', 5]
  ]) {
    requests.length = 0;
    // The selected document is in DF; the background search contains only GO.
    await page.goto(base + `?ufs=GO&detalhe=${identity}&aba=${tab}#resultados`);
    await waitLoaded();
    await waitTab(tab);
    assert.equal(await page.locator('#document-type').inputValue(), type);
    assert.equal(new URL(page.url()).searchParams.get('tipos_documento'), type);
    assert.equal(new URL(page.url()).searchParams.get('detalhe'), identity);
    assert.equal(new URL(page.url()).hash, '#resultados');
    assert.equal(calls('execute'), 1);
    assert.equal(calls('documentDetails'), 1);
    assert.equal(calls('documentRelated'), resources);
    assert.equal(calls('details'), type === 'edital' ? 1 : 0);
    assert.match(await page.locator('#details-kind').innerText(), /nº 1\/2026/);
    assert.match(await page.locator('.detail-object').innerText(), /firewall/);
    assert.equal(await page.locator('.results-row').filter({ hasText: 'nº 1/2026' }).count(), 0);
    assert.equal(await page.locator('#details-links').count(), 0);

    const shared = page.url();
    await page.reload();
    await waitLoaded();
    await waitTab(tab);
    assert.equal(page.url(), shared);
    assert.equal(calls('execute'), 2);
    assert.equal(calls('documentDetails'), 2);
    const queries = calls('execute'),
      details = calls('documentDetails'),
      related = calls('documentRelated');
    await page.locator('#detail-tab-arquivos').click();
    await waitTab('arquivos');
    await page.locator('#detail-tab-arquivos').press('Home');
    await waitTab('detalhes');
    await page.goBack();
    await waitTab('arquivos');
    await page.goBack();
    await waitTab(tab);
    await page.goForward();
    await waitTab('arquivos');
    assert.equal(calls('execute'), queries);
    assert.equal(calls('documentDetails'), details);
    assert.equal(calls('documentRelated'), related);

    await page.locator('#details-dialog .close-dialog').click();
    await page.waitForFunction(
      () => !document.querySelector('#details-dialog').open && !new URL(location.href).searchParams.has('detalhe')
    );
    assert.equal(new URL(page.url()).searchParams.has('aba'), false);
    assert.equal(new URL(page.url()).searchParams.get('ufs'), 'GO');
    await page.goBack();
    await waitLoaded();
    await waitTab('arquivos');
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => !document.querySelector('#details-dialog').open && !new URL(location.href).searchParams.has('detalhe')
    );
    await page.goBack();
    await waitLoaded();
    await waitTab('arquivos');
    console.log(
      `PASS Link direto de ${type}: item fora da busca, aba, recarregamento, teclado e histórico sem repetir a busca`
    );
  }

  await page.goto(base + '?detalhe=contrato/00000000000000/2026/1');
  await waitLoaded();
  await waitTab('detalhes');
  await page.locator('#details-dialog .close-dialog').click();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('detalhe'));
  const row = page.locator('.results-row').filter({ hasText: 'Contrato de demonstração nº 1/2026' });
  await row.click();
  await waitLoaded();
  assert.equal(new URL(page.url()).searchParams.get('detalhe'), 'contrato/00000000000000/2026/1');
  assert.equal(await page.locator('#details-kind').innerText(), 'Contrato de demonstração nº 1/2026');
  await page.locator('#detail-tab-termos').click();
  await waitTab('termos');
  const selected = page.url(),
    searches = calls('execute');
  await page.locator('#details-dialog .close-dialog').click();
  await page.waitForFunction(() => !new URL(location.href).searchParams.has('detalhe'));
  await page.locator('#search').fill('Microsoft');
  await page.locator('#search-button').click();
  await page.waitForFunction(() => !document.querySelector('#export-button').disabled);
  assert.equal(new URL(page.url()).searchParams.has('detalhe'), false);
  await page.goBack();
  await page.waitForFunction(
    () => document.querySelector('#search').value === '' && !document.querySelector('#export-button').disabled
  );
  await page.goBack();
  await waitLoaded();
  await waitTab('termos');
  assert.equal(page.url(), selected);
  assert.equal(calls('execute'), searches + 1, 'resultado em cache evita uma nova consulta ao voltar');
  console.log('PASS Clique na tabela escreve o link; nova busca remove a seleção e Voltar restaura o painel');

  await page.goto(base + '?detalhe=edital/00000000000000/2026/1&aba=atas');
  await waitLoaded();
  await waitTab('atas');
  const ataLink = page.locator('#detail-panel-atas .related-card a').first();
  assert.equal(await ataLink.innerText(), 'Abrir Ata');
  assert.equal(new URL(await ataLink.getAttribute('href')).searchParams.get('detalhe'), 'ata/00000000000000/2026/1/1');
  assert.equal(await page.locator('#details-back').isVisible(), false);
  await ataLink.click();
  await waitLoaded();
  await waitTab('detalhes');
  assert.equal(new URL(page.url()).searchParams.get('detalhe'), 'ata/00000000000000/2026/1/1');
  assert.match(await page.locator('#details-kind').innerText(), /Ata/);
  assert.equal(await page.locator('#details-back').isVisible(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  const kindBox = await page.locator('#details-kind').boundingBox();
  const backBox = await page.locator('#details-back').boundingBox();
  const closeBox = await page.locator('#details-dialog .close-dialog').boundingBox();
  assert(
    kindBox.x + kindBox.width <= backBox.x &&
      backBox.x + backBox.width <= closeBox.x &&
      closeBox.x + closeBox.width <= 390 &&
      Math.abs(backBox.y - closeBox.y) < 1
  );
  await page.setViewportSize({ width: 650, height: 844 });
  const kindBox650 = await page.locator('#details-kind').boundingBox();
  const backBox650 = await page.locator('#details-back').boundingBox();
  const closeBox650 = await page.locator('#details-dialog .close-dialog').boundingBox();
  assert(
    kindBox650.x + kindBox650.width <= backBox650.x &&
      backBox650.x + backBox650.width <= closeBox650.x &&
      closeBox650.x + closeBox650.width <= 650 &&
      Math.abs(backBox650.y - closeBox650.y) < 1
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#details-back').click();
  await waitTab('atas');
  assert.equal(new URL(page.url()).searchParams.get('detalhe'), 'edital/00000000000000/2026/1');
  assert.equal(new URL(page.url()).searchParams.get('aba'), 'atas');
  assert.equal(await page.locator('#details-back').isVisible(), false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await ataLink.click();
  await waitLoaded();
  await waitTab('detalhes');
  console.log('PASS Ata vinculada abre internamente e Voltar restaura documento e aba, inclusive no mobile');

  const queries = calls('execute'),
    details = calls('documentDetails');
  await page.goto(base + '?detalhe=ata/00000000000000/2026/1/1&aba=empenhos');
  await page.waitForFunction(() =>
    document.querySelector('#notice').textContent.includes('Parâmetros inválidos na URL')
  );
  assert.equal(calls('execute'), queries);
  assert.equal(calls('documentDetails'), details);
  assert.equal(await page.locator('#details-dialog').isVisible(), false);
  await page.locator('#clear-button').click();
  await page.waitForFunction(() => document.querySelector('#result-title').textContent === '64 editais');
  assert.equal(new URL(page.url()).searchParams.has('detalhe'), false);
  assert.equal(new URL(page.url()).searchParams.has('aba'), false);
  assert.deepEqual(errors, []);
  console.log('PASS Link com aba incompatível não consulta o PNCP e permite limpar a URL; sem erros JavaScript');
} catch (error) {
  await diagnoseBrowserFailure(error);
  throw error;
} finally {
  await browser.close();
  await app.close();
}
