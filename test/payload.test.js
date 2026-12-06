import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCsvRow } from '../src/adapter.js';
import { validateQuery } from '../src/validation.js';
import { demoDocuments, demoFetch } from './demo-fixtures.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { config, query } from './helpers.js';

const demoService = () => {
  const cfg = config();
  return new QueryService(cfg, new PncpClient(cfg, { fetcher: demoFetch }));
};

test('PAYLOAD-03: o registro bruto é incluído apenas na busca de editais', async () => {
  const service = demoService();
  for (const type of ['ata', 'contrato']) {
    const result = await service.execute(query({ document_type: type, size: 10 }));
    assert.ok(result.data.length > 0, type);
    assert.equal(
      result.data.some(row => Object.hasOwn(row, '_raw')),
      false,
      type
    );
  }
  const editais = await service.execute(query({ document_type: 'edital', size: 10 }));
  assert.ok(editais.data.length > 0, 'edital');
  assert.ok(editais.data.every(row => row._raw && typeof row._raw === 'object'));
  // S20: projeção estrita para CSV omite _raw em editais sem afetar a busca nem a exportação JSON completa.
  assert.equal(Object.hasOwn(projectCsvRow(demoDocuments[0]), '_raw'), false);
  for await (const page of service.collectPages(
    validateQuery(query({ document_type: 'edital', size: 10 }), service.config),
    {
      check() {},
      signal: new AbortController().signal,
      requests: 0,
      bytes: 0,
      priority: 'foreground'
    }
  )) {
    assert.ok(page.documents.length > 0);
    assert.equal(
      page.documents.some(row => Object.hasOwn(row, '_raw')),
      false
    );
  }
});
