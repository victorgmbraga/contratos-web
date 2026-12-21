import { assert } from '../errors.js';
import { unpadSequence } from '../adapter.js';
import { validateDocument } from '../validation.js';
import { documentResources, resourcesFor } from '../document-details.js';

export const detailTabs = (type, sequencial = undefined) =>
  Object.hasOwn(documentResources, type)
    ? ['detalhes', ...(type === 'edital' ? ['itens'] : []), ...resourcesFor({ type, sequencial })]
    : [];

export function detailDocumentPath(document) {
  assert(
    document && Object.hasOwn(documentResources, document.type),
    'INVALID_URL_PARAMETERS',
    'Tipo do documento de detalhes inválido.'
  );
  validateDocument(document);
  return [
    document.type,
    document.cnpj,
    document.ano,
    ...(document.type === 'ata' ? [unpadSequence(document.sequencial_compra)] : []),
    ...(document.sequencial ? [unpadSequence(document.sequencial)] : [])
  ].join('/');
}

export function readDetailUrl(href) {
  const params = new URL(href).searchParams;
  for (const name of ['detalhe', 'aba'])
    assert(
      params.getAll(name).length <= 1,
      'INVALID_URL_PARAMETERS',
      'O parâmetro ' + name + ' não pode ser repetido.'
    );
  if (!params.has('detalhe')) {
    assert(!params.has('aba'), 'INVALID_URL_PARAMETERS', 'O parâmetro aba exige um documento em detalhe.');
    return null;
  }
  const parts = params.get('detalhe').split('/'),
    type = parts[0];
  assert(
    Object.hasOwn(documentResources, type) &&
      (type === 'pcaorgao' ? [3, 4].includes(parts.length) : parts.length === (type === 'ata' ? 5 : 4)),
    'INVALID_URL_PARAMETERS',
    'Identificação do documento em detalhe inválida.'
  );
  const document = {
    type,
    cnpj: parts[1],
    ano: parts[2],
    ...(parts.length > 3 ? { sequencial: parts.at(-1) } : {}),
    ...(type === 'ata' ? { sequencial_compra: parts[3] } : {})
  };
  validateDocument(document);
  if (document.sequencial) document.sequencial = unpadSequence(document.sequencial);
  if (type === 'ata') document.sequencial_compra = unpadSequence(document.sequencial_compra);
  const tab = params.get('aba') ?? 'detalhes';
  assert(
    detailTabs(type, document.sequencial).includes(tab),
    'INVALID_URL_PARAMETERS',
    'Aba indisponível para este tipo de documento.'
  );
  return { document, tab };
}

export function writeDetailUrl(href, selection) {
  const url = new URL(href);
  url.searchParams.delete('detalhe');
  url.searchParams.delete('aba');
  if (selection) {
    const path = detailDocumentPath(selection.document);
    assert(
      detailTabs(selection.document.type, selection.document.sequencial).includes(selection.tab),
      'INVALID_URL_PARAMETERS',
      'Aba indisponível para este tipo de documento.'
    );
    url.searchParams.set('detalhe', path);
    url.searchParams.set('aba', selection.tab);
  }
  return url.href;
}
