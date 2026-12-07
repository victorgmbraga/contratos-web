import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserSettings } from './src/browser/client.js';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const workerFile = fileURLToPath(new URL('./src/browser/worker.js', import.meta.url));
const configFile = new URL('./public/browser-config.json', import.meta.url);
// O boot do tema é embutido no HTML (sem requisição extra antes da primeira pintura)
// e autorizado na CSP pelo hash exato do conteúdo.
const themeBoot = readFileSync(new URL('./public/theme-boot.js', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
  .trim();
const cspHash = content => `'sha256-${createHash('sha256').update(content).digest('base64')}'`;
const themeBootHash = cspHash(themeBoot);

function prepareHtml(html, csp) {
  const bootTag = '<script src="./theme-boot.js" blocking="render"></script>';
  const out = html.replace(bootTag, () => `<script>${themeBoot}</script>`);
  if (html.includes('theme-boot.js') && out === html)
    throw new Error('Tag esperada de theme-boot.js não encontrada no HTML.');
  const withCsp = out.replace(
    '<head>',
    () =>
      `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`
  );
  if (withCsp === out) throw new Error('Tag <head> não encontrada no HTML.');
  return withCsp;
}

function standaloneHtml() {
  return {
    name: 'contratos-web-standalone-html',
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const files = Object.values(bundle);
        const entry = files.find(file => file.type === 'chunk' && file.isEntry);
        const style = files.find(file => file.type === 'asset' && file.fileName.endsWith('.css'));
        if (files.length !== 2 || !entry || !style || entry.imports.length || entry.dynamicImports.length)
          throw new Error('O HTML único exige um bundle de JavaScript e um de CSS, sem arquivos adicionais.');

        const script = entry.code.replace(/\r\n?/g, '\n');
        const css = Buffer.from(style.source).toString('utf8').replace(/\r\n?/g, '\n');
        if (/<\/script|<!--/i.test(script) || /<\/style/i.test(css))
          throw new Error('O bundle contém texto que interfere nas tags embutidas do HTML.');
        const csp =
          `default-src 'none'; script-src ${themeBootHash} ${cspHash(script)}; style-src ${cspHash(css)}; ` +
          "img-src data:; connect-src data: https://pncp.gov.br; worker-src blob: data:; base-uri 'none'; form-action 'self'";
        const [template, favicon, license, thirdParty] = await Promise.all([
          readFile(new URL('./public/index.html', import.meta.url), 'utf8'),
          readFile(new URL('./public/favicon.svg', import.meta.url), 'base64'),
          readFile(new URL('./LICENSE', import.meta.url), 'utf8'),
          readFile(new URL('./THIRD_PARTY_LICENSES.md', import.meta.url), 'utf8')
        ]);
        const scriptTag = '<script src="./browser-entry.js" type="module"></script>';
        if (!template.includes(scriptTag)) throw new Error('Tag de entrada da aplicação não encontrada no HTML.');
        const html = prepareHtml(template, csp)
          .replaceAll('"./favicon.svg"', `"data:image/svg+xml;base64,${favicon}"`)
          .replace('class="brand" href="./"', 'class="brand" href="?"')
          .replace(scriptTag, () => `<style>${css}</style>\n    <script type="module">${script}</script>`);
        delete bundle[entry.fileName];
        delete bundle[style.fileName];
        this.emitFile({
          type: 'asset',
          fileName: 'contratos-web.html',
          source: html + `\n<!--\n${license}\n${thirdParty}-->\n`
        });
      }
    }
  };
}

// O catálogo de argumentos do PNCP traz uma descrição longa de cada parâmetro, útil como
// documentação no repositório mas não usada pela aplicação: o bundle leva só os demais campos.
const argumentsFile = fileURLToPath(new URL('./src/pncp-arguments.json', import.meta.url));
const compactArguments = () => ({
  name: 'contratos-web-compact-arguments',
  enforce: 'pre',
  async load(id) {
    if (id.replaceAll('\\', '/').split('?')[0] !== argumentsFile.replaceAll('\\', '/')) return null;
    const list = JSON.parse(await readFile(argumentsFile, 'utf8'));
    return JSON.stringify(
      list.map(argument => {
        const compact = { ...argument };
        delete compact.description;
        return compact;
      })
    );
  }
});

export default defineConfig(({ command, mode }) => {
  const standalone = mode === 'standalone';
  // O servidor de desenvolvimento injeta CSS e o cliente de HMR por <style> e WebSocket.
  // O artefato publicado usa CSS externo e mantém a política restritiva.
  const development = command === 'serve' && mode !== 'production';
  const csp =
    "default-src 'self'; script-src 'self' " +
    themeBootHash +
    "; style-src 'self'" +
    (development ? " 'unsafe-inline'" : '') +
    "; img-src 'self' data:; connect-src 'self' https://pncp.gov.br" +
    (development ? ' ws:' : '') +
    "; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
  const headers = {
    'Content-Security-Policy': csp + "; frame-ancestors 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  };
  const config = raw => {
    const input = JSON.parse(raw);
    const publicConfig = mode === 'test' ? { ...input, PNCP_REQUESTS_PER_SECOND: 100000 } : input;
    browserSettings(publicConfig);
    return JSON.stringify(publicConfig, null, 2) + '\n';
  };
  return {
    root,
    publicDir: false,
    envDir: false,
    base: './',
    appType: 'mpa',
    define: { __STANDALONE_CONFIG__: standalone ? config(readFileSync(configFile, 'utf8')).trim() : 'null' },
    resolve: standalone
      ? {
          alias: {
            './worker-factory.js': fileURLToPath(new URL('./src/browser/inline-worker-factory.js', import.meta.url))
          }
        }
      : undefined,
    server: { host: '127.0.0.1', port: 8000, headers, fs: { allow: [fileURLToPath(new URL('./', import.meta.url))] } },
    preview: { host: '127.0.0.1', port: 8000, headers },
    worker: {
      // Usa Worker clássico para iniciar pelo Blob em file:// no Chromium.
      format: standalone ? 'iife' : 'es',
      plugins: () =>
        mode === 'test'
          ? [
              compactArguments(),
              {
                name: 'controlled-worker-fixtures',
                load(id) {
                  const normalize = value => value.replaceAll('\\', '/').split('?')[0];
                  if (normalize(id) === normalize(workerFile)) {
                    return `import { attachWorker } from './runtime.js';\nimport { uiDemoFetch } from ${JSON.stringify(fileURLToPath(new URL('./test/browser-fixtures.js', import.meta.url)))};\nattachWorker(globalThis, { fetcher: uiDemoFetch });`;
                  }
                }
              }
            ]
          : [compactArguments()]
    },
    build: {
      outDir: standalone ? '../dist-html' : mode === 'test' ? '../dist-browser-test' : '../dist-browser',
      emptyOutDir: true,
      target: ['es2022'],
      // Todos os navegadores compatíveis (module workers, Popover API, AbortSignal.any) já suportam modulepreload nativamente.
      modulePreload: standalone ? false : { polyfill: false },
      // Na hospedagem, os JSONs de buscas prontas e municípios são baixados sob demanda.
      assetsInlineLimit: standalone ? () => true : file => (file.endsWith('.json') ? false : undefined),
      rolldownOptions: {
        input: standalone
          ? root + 'browser-entry.js'
          : { index: root + 'index.html', diagnostic: root + 'pncp-diagnostic.html' }
      }
    },
    plugins: [
      compactArguments(),
      standalone && standaloneHtml(),
      {
        name: 'contratos-web-static-assets',
        apply: () => !standalone,
        transformIndexHtml: {
          order: 'pre',
          handler: html => prepareHtml(html, csp)
        },
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            if (req.url?.split('?')[0] !== '/browser-config.json') return next();
            try {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              res.end(config(await readFile(configFile, 'utf8')));
            } catch {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.end('Configuração pública inválida.');
            }
          });
        },
        async generateBundle(_options, bundle) {
          this.emitFile({
            type: 'asset',
            fileName: 'browser-config.json',
            source: config(await readFile(configFile, 'utf8'))
          });
          this.emitFile({
            type: 'asset',
            fileName: 'LICENSE',
            source: await readFile(new URL('./LICENSE', import.meta.url), 'utf8')
          });
          this.emitFile({
            type: 'asset',
            fileName: 'THIRD_PARTY_LICENSES.md',
            source: await readFile(new URL('./THIRD_PARTY_LICENSES.md', import.meta.url), 'utf8')
          });
          this.emitFile({
            type: 'asset',
            fileName: 'og-image.png',
            source: await readFile(new URL('./public/og-image.png', import.meta.url))
          });
          const assets = Object.keys(bundle)
            .filter(name => name.startsWith('assets/'))
            .sort();
          const assetVersion = createHash('sha256').update(assets.join('\n')).digest('hex').slice(0, 12);
          const swSource = await readFile(new URL('./public/sw.js', import.meta.url), 'utf8');
          const cacheMarker = "const BUILD = 'v1';",
            assetsMarker = 'const ASSETS = [];';
          if (!swSource.includes(cacheMarker) || !swSource.includes(assetsMarker))
            throw new Error('Marcador de cache ou assets ausente em public/sw.js.');
          const sw = swSource
            .replace(cacheMarker, `const BUILD = '${assetVersion}';`)
            .replace(assetsMarker, `const ASSETS = ${JSON.stringify(assets)};`);
          this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
          this.emitFile({
            type: 'asset',
            fileName: '_headers',
            source:
              '/*\n' +
              Object.entries(headers)
                .map(([name, value]) => `  ${name}: ${value}\n`)
                .join('') +
              '  Cache-Control: no-cache\n/assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n'
          });
        }
      }
    ]
  };
});
