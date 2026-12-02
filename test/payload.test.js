import test from 'node:test';
import assert from 'node:assert/strict';
import { project, projectCsvRow } from '../src/adapter.js';
import { validateQuery } from '../src/validation.js';
import { indexedDocumentFields } from '../src/document-details.js';
import { demoDocuments, demoAtas, demoContracts, demoFetch } from './demo-fixtures.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { config, query } from './helpers.js';

const demoService = () => {
  const cfg = config();
  return new QueryService(cfg, new PncpClient(cfg, { fetcher: demoFetch }));
};

test('PAYLOAD-01: somente editais transportam o registro bruto', () => {
  const edital = project(demoDocuments[0]);
  assert.equal(Object.hasOwn(edital, '_raw'), true);
  assert.equal(typeof edital._raw, 'object');
  assert.equal(Object.hasOwn(project(demoAtas[0]), '_raw'), false);
  assert.equal(Object.hasOwn(project(demoContracts[0]), '_raw'), false);
});

test('PAYLOAD-02: campos indexados do edital continuam disponíveis no painel', () => {
  const fields = indexedDocumentFields(project(demoDocuments[0])._raw);
  assert.ok(fields.length > 5);
  assert.ok(fields.some(field => field.field === 'numero_controle_pncp'));
});

test('PAYLOAD-03: busca de atas e contratos não envia registro bruto nem o projeta', async () => {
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
