import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import viteConfig from '../vite.config.js';
import { browserSettings } from '../src/browser/client.js';
import { capabilities, filterCapabilities, reserved, validatedFilterNames } from '../src/schema.js';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const cspOf = (command, mode) => viteConfig({ command, mode }).server.headers['Content-Security-Policy'];
const metaOf = (command, mode) => {
  const plugin = viteConfig({ command, mode }).plugins.find(entry => entry.transformIndexHtml);
  return plugin.transformIndexHtml.handler('<head></head>').match(/content="([^"]+)"/)[1];
};

test('PKG-01: o projeto exige Node.js 24 LTS ou superior', () => {
  assert.equal(manifest.engines.node, '>=24.0.0');
});

test('CSP-01: o servidor de desenvolvimento permite os estilos injetados e o WebSocket de HMR', () => {
  const dev = cspOf('serve', 'development');
  assert.match(dev, /style-src 'self' 'unsafe-inline'/);
  assert.match(dev, /connect-src [^;]* ws:/);
  assert.match(metaOf('serve', 'development'), /style-src 'self' 'unsafe-inline'/);
});

test('CSP-02: o build publicado mantém a política restritiva', () => {
  const build = cspOf('build', 'production');
  assert.match(build, /style-src 'self'(;|$)/);
  assert.doesNotMatch(build, /unsafe-inline/);
  assert.doesNotMatch(build, /\bws:/);
  assert.match(build, /frame-ancestors 'self'/);
  assert.match(build, /form-action 'self'/);
});

test('CSP-03: demo e preview seguem o modo em que são servidos', () => {
  assert.doesNotMatch(cspOf('build', 'demo'), /style-src 'self' 'unsafe-inline'/);
  assert.match(cspOf('serve', 'demo'), /style-src 'self' 'unsafe-inline'/);
  assert.doesNotMatch(cspOf('serve', 'production'), /unsafe-inline/);
  assert.doesNotMatch(metaOf('serve', 'production'), /unsafe-inline/);
});

test('CONFIG-01: PNCP_VALIDATED_FILTERS usa a mesma validação de nomes na configuração e no esquema', () => {
  for (const [value, names] of [
    ['', []],
    ['srp', ['srp']],
    [' srp , item_quantidade_min ,, ', ['srp', 'item_quantidade_min']]
  ]) {
    assert.deepEqual(validatedFilterNames(value), names);
    const config = browserSettings({ PNCP_VALIDATED_FILTERS: value });
    assert.equal(config.PNCP_VALIDATED_FILTERS, value);
    assert(filterCapabilities(config).length);
    const status = Object.fromEntries(capabilities(config).map(cap => [cap.name, cap.validation_status]));
    assert.equal(status.srp, 'sampled_live');
    assert.equal(
      status.item_quantidade_min,
      names.includes('item_quantidade_min') ? 'operator_declared' : 'integration_tested'
    );
  }
  for (const value of ['uf_inexistente', 'srp,uf_inexistente', ...reserved, 'srp, ordenacao']) {
    const invalid = { code: 'INVALID_CONFIG', message: /desconhecido ou reservado/ };
    assert.throws(() => validatedFilterNames(value), invalid);
    // O build web e o HTML único validam a configuração pública com browserSettings.
    assert.throws(() => browserSettings({ PNCP_VALIDATED_FILTERS: value }), invalid);
    assert.throws(() => filterCapabilities({ PNCP_VALIDATED_FILTERS: value }), invalid);
    assert.throws(() => capabilities({ PNCP_VALIDATED_FILTERS: value }), invalid);
  }
});
