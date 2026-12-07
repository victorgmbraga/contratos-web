import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diagnoseBrowserFailure } from './browser-diagnostics.js';
import { launchTestBrowser } from './browser-launch.js';
import { openAllFilters } from './filter-layout.js';
import { routePncp } from './pncp-route.js';

const output = new URL('../dist-html/', import.meta.url);
assert.deepEqual(await readdir(output), ['contratos-web.html']);
const folder = await mkdtemp(join(tmpdir(), 'contratos-web-'));
try {
  const file = join(folder, 'Contratos Web.html');
  await copyFile(new URL('contratos-web.html', output), file);
  const url = pathToFileURL(file);
  const browser = await launchTestBrowser();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const pncp = [];
    await routePncp(context, pncp);
    const page = await context.newPage(),
      errors = [],
      otherRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', request => {
      if (
        ['file:', 'http:', 'https:'].includes(new URL(request.url()).protocol) &&
        request.url() !== url.href &&
        !request.url().startsWith('https://pncp.gov.br/')
      )
        otherRequests.push(request.url());
    });
    await page.goto(url.href);
    await page.getByText('64 editais', { exact: true }).waitFor();
    assert(pncp.some(request => new URL(request).pathname === '/api/search'));
    assert.equal(await page.locator('#app-header').evaluate(node => getComputedStyle(node).display), 'flex');
    assert((await page.locator('.brand img').evaluate(node => node.naturalWidth)) > 0);

    await page.locator('#search-help-button').click();
    await page.getByRole('button', { name: /^Microsoft Editais/ }).waitFor();
    await page.keyboard.press('Escape');

    await openAllFilters(page);
    await page.locator('#filter-municipios').fill('5300108');
    await page.getByRole('option', { name: 'Brasília/DF' }).click();
    await page.locator('#apply-filters').click();
    await page.waitForURL(url => url.searchParams.get('municipios') === '5300108');

    assert.deepEqual(otherRequests, []);
    assert.deepEqual(errors, []);
    console.log('PASS HTML único abre por file:// com estilos, Worker, buscas prontas e catálogo de municípios');
  } catch (error) {
    await diagnoseBrowserFailure(error);
    throw error;
  } finally {
    await browser.close();
  }
} finally {
  await rm(folder, { recursive: true });
}
