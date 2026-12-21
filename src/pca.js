import { isPlainObject, scalarText, unpadSequence } from './adapter.js';
import { recordFields } from './document-details.js';
import { assert } from './errors.js';

// A busca identifica o exercício do órgão. Apenas os planos das unidades têm sequencial.
function requirePlan(condition) {
  assert(condition, 'INVALID_UPSTREAM', 'Identificação do PCA ausente ou divergente no PNCP.', 502);
}
function sequence(value) {
  const text = scalarText(value);
  requirePlan(text && text.length <= 256 && /^0*[1-9]\d*$/.test(text));
  return unpadSequence(text);
}
function checkPlan(document, record, unit) {
  requirePlan(isPlainObject(record) && record.cnpj === document.cnpj && scalarText(record.anoPca) === document.ano);
  if (!unit) {
    requirePlan(record.sequencialPca == null && record.numeroControlePNCP == null);
    return;
  }
  const id = sequence(record.sequencialPca);
  if (document.sequencial) requirePlan(id === unpadSequence(document.sequencial));
  if (record.numeroControlePNCP != null)
    requirePlan(record.numeroControlePNCP === `${document.cnpj}-0-${id.padStart(6, '0')}/${document.ano}`);
  return id;
}

export function planDetails(document, record) {
  checkPlan(document, record, !!document.sequencial);
  return {
    titulo: `PCA ${document.ano}`,
    link_sistema_origem: null,
    objeto: [record.razaoSocial, record.nomeUnidade].map(scalarText).filter(Boolean).join(' · '),
    fields: recordFields('pcaorgao', record)
  };
}

export function planRow(document, resource, record) {
  let sequencial;
  if (resource === 'categorias') sequencial = sequence(record.categoriaItemId);
  else {
    const unit = checkPlan(document, record, true);
    sequencial = resource === 'unidades' ? unit : sequence(record.numeroItem);
  }
  const fields = recordFields(resource === 'unidades' ? 'pcaorgao' : resource, record);
  return { sequencial, fields: fields.filter(f => f.value !== '') };
}
