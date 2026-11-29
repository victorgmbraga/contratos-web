import { assert } from './errors.js';

export function exportDocumentIdentity(doc) {
  return (
    doc._document || (doc.tipo_documento === 'edital' && doc._purchase ? { type: 'edital', ...doc._purchase } : null)
  );
}

export function createExportIdentityCheck(requireSearchId = false) {
  const searchIds = new Set(),
    nativeIds = new Set();
  return doc => {
    const searchId = doc._identity,
      identity = exportDocumentIdentity(doc);
    const nativeId =
      identity &&
      [
        identity.type,
        identity.cnpj,
        identity.ano,
        BigInt(identity.sequencial),
        identity.type === 'ata' ? BigInt(identity.sequencial_compra) : ''
      ].join('/');
    assert(
      (!requireSearchId || searchId) && !searchIds.has(searchId) && !nativeIds.has(nativeId),
      'SOURCE_CHANGED',
      requireSearchId
        ? 'Documento duplicado ou sem identidade durante a coleta. Repita a consulta.'
        : 'O PNCP retornou um documento duplicado. Repita a consulta.',
      409,
      {},
      true
    );
    if (searchId) searchIds.add(searchId);
    if (nativeId) nativeIds.add(nativeId);
  };
}
