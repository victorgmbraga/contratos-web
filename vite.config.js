import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { browserSettings } from './src/browser/client.js';

const root = fileURLToPath(new URL('./public/', import.meta.url));
// O boot do tema é embutido no HTML (sem requisição extra antes da primeira pintura)
// e autorizado na CSP pelo hash exato do conteúdo.
const themeBoot = readFileSync(new URL('./public/theme-boot.js', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
  .trim();
const themeBootHash = `'sha256-${createHash('sha256').update(themeBoot).digest('base64')}'`;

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
  const config = async () => {
    const input = JSON.parse(await readFile(new URL('./public/browser-config.json', import.meta.url), 'utf8'));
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
    server: { host: '127.0.0.1', port: 8000, headers, fs: { allow: [fileURLToPath(new URL('./', import.meta.url))] } },
    preview: { host: '127.0.0.1', port: 8000, headers },
    worker: {
      format: 'es',
      plugins: () =>
        mode === 'test'
          ? [
              compactArguments(),
              {
                name: 'controlled-worker-fixtures',
                load(id) {
                  const normalize = value => value.replaceAll('\\', '/').split('?')[0];
                  if (normalize(id) === normalize(fileURLToPath(new URL('./src/browser/worker.js', import.meta.url)))) {
                    return `import { attachWorker } from './runtime.js';\nimport { uiDemoFetch } from ${JSON.stringify(fileURLToPath(new URL('./test/browser-fixtures.js', import.meta.url)))};\nattachWorker(globalThis, { fetcher: uiDemoFetch });`;
                  }
                }
              }
            ]
          : [compactArguments()]
    },
    build: {
      outDir: mode === 'test' ? '../dist-browser-test' : '../dist-browser',
      emptyOutDir: true,
      target: ['es2022'],
      // Todos os navegadores compatíveis (module workers, Popover API, AbortSignal.any) já suportam modulepreload nativamente.
      modulePreload: { polyfill: false },
      // Dados em JSON (buscas prontas, municípios) ficam em arquivos próprios, baixados sob demanda,
      // em vez de embutidos no JavaScript como data: URL.
      assetsInlineLimit: file => (file.endsWith('.json') ? false : undefined),
      rolldownOptions: {
        input: { index: root + 'index.html', diagnostic: root + 'pncp-diagnostic.html' }
      }
    },
    plugins: [
      compactArguments(),
      {
        name: 'contratos-web-static-assets',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            const bootTag = '<script src="./theme-boot.js" blocking="render"></script>';
            let out = html.replace(bootTag, `<script>${themeBoot}</script>`);
            if (html.includes('theme-boot.js') && out === html)
              throw new Error('Tag esperada de theme-boot.js não encontrada no HTML.');
            const withCsp = out.replace(
              '<head>',
              `<head>\n<meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`
            );
            if (withCsp === out) throw new Error('Tag <head> não encontrada no HTML.');
            return withCsp;
          }
        },
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            if (req.url?.split('?')[0] !== '/browser-config.json') return next();
            try {
              res.setHeader('Content-Type', 'application/json');
              res.setHeader('Cache-Control', 'no-store');
              res.end(await config());
            } catch {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'text/plain; charset=utf-8');
              res.end('Configuração pública inválida.');
            }
          });
        },
        async generateBundle(_options, bundle) {
          this.emitFile({ type: 'asset', fileName: 'browser-config.json', source: await config() });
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
