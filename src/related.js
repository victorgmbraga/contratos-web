import {
  scalarText,
  decimalText,
  safeFileLink,
  isPlainObject,
  controlDocument,
  documentPortalLink,
  validDocumentIdentity
} from './adapter.js';
import { assert } from './errors.js';

export const relatedResources = ['arquivos', 'atas', 'contratos', 'historico'];
const text = (record, field) => {
  assert(
    record[field] == null || scalarText(record[field]) !== null,
    'INVALID_UPSTREAM',
    `Campo ${field} inválido na listagem PNCP.`,
    502,
    { field }
  );
  return scalarText(record[field]);
};
const positive = value => /^\d+$/.test(value || '') && BigInt(value) > 0n;
const unpad = sequence => sequence?.replace(/^0+(?=\d)/, '');
function checkHistoryParent(record, document) {
  const prefix = document.type === 'irp' ? 'irp' : document.type === 'contrato' ? 'contrato' : 'compra',
    ata = document.type === 'ata';
  const fields = [
    [prefix + 'OrgaoCnpj', document.cnpj],
    [prefix + 'Ano', document.ano],
    [prefix + 'Sequencial', ata ? document.sequencial_compra : document.sequencial]
  ];
  if (ata) fields.push(['ataSequencial', document.sequencial]);
  for (const [field, expected] of fields) {
    const value = text(record, field);
    assert(
      value === null || (field.endsWith('Sequencial') ? unpad(value) === unpad(expected) : value === expected),
      'INVALID_UPSTREAM',
      'Histórico PNCP retornou um evento de outro documento.',
      502,
      { field }
    );
  }
}
export function projectRelated(resource, record, purchase) {
  if (resource === 'arquivos') {
    const sequence = text(record, 'sequencialDocumento');
    if (purchase.type === 'irp') {
      const parent = controlDocument(record.numeroControleIrp);
      assert(
        parent?.type === 'irp' &&
          documentPortalLink(parent) === documentPortalLink(purchase) &&
          text(record, 'cnpjOrgaoGerenciadorIrp') === purchase.cnpj &&
          unpad(text(record, 'sequencialIrp')) === unpad(purchase.sequencial),
        'INVALID_UPSTREAM',
        'Arquivo sem identificação válida da IRP.',
        502
      );
    }
    return {
      titulo: text(record, 'titulo'),
      tipo: text(record, 'tipoDocumentoNome'),
      data_publicacao: text(record, 'dataPublicacaoPncp'),
      url: safeFileLink(text(record, purchase.type === 'irp' ? 'urlDownload' : 'url')),
      sequencialDocumento: positive(sequence) ? sequence : undefined
    };
  }
  if (resource === 'historico') {
    checkHistoryParent(record, purchase);
    return {
      evento:
        [text(record, 'tipoLogManutencaoNome'), text(record, 'categoriaLogManutencaoNome')]
          .filter(Boolean)
          .join(' - ') || null,
      nome:
        text(record, 'documentoTitulo') ??
        (purchase.type === 'irp' && positive(text(record, 'itemNumero'))
          ? `Item ${text(record, 'itemNumero')}`
          : null) ??
        text(record, 'documentoAtaTitulo') ??
        text(record, 'tituloDocumentoContrato') ??
        text(record, 'tituloDocumentoTermoContrato') ??
        text(record, 'numeroTermoContrato') ??
        // Eventos de empenho não trazem título; o sequencial distingue inclusões no mesmo instante.
        (positive(text(record, 'sequencialEmpenho')) ? `Empenho ${text(record, 'sequencialEmpenho')}` : null),
      data_evento: text(record, 'logManutencaoDataInclusao'),
      justificativa: text(record, 'justificativa')?.trim() || 'Exigência Legal'
    };
  }
  const ata = resource === 'atas',
    control = text(record, 'numeroControlePNCP') ?? text(record, 'numeroControle'),
    controlIdentity = controlDocument(control),
    entity = record.orgaoEntidade,
    unit = record.unidadeOrgao ?? record.unidade ?? record.unidadeExecutora;
  if (!ata) {
    const parentType = purchase.type ?? 'edital',
      originControl = text(record, parentType === 'ata' ? 'numeroControlePncpAta' : 'numeroControlePncpCompra');
    if (originControl !== null) {
      const origin = controlDocument(originControl);
      assert(
        origin?.type === parentType &&
          origin.cnpj === purchase.cnpj &&
          origin.ano === purchase.ano &&
          origin.sequencial === unpad(purchase.sequencial) &&
          (parentType !== 'ata' || origin.sequencial_compra === unpad(purchase.sequencial_compra)),
        'INVALID_UPSTREAM',
        parentType === 'ata'
          ? 'O PNCP retornou um contrato de outra ata ou com origem inválida.'
          : 'O PNCP retornou um contrato de outra contratação ou com origem inválida.',
        502
      );
    }
  }
  assert(entity == null || isPlainObject(entity), 'INVALID_UPSTREAM', 'Órgão do registro inválido.', 502);
  assert(unit == null || isPlainObject(unit), 'INVALID_UPSTREAM', 'Unidade do registro inválida.', 502);
  const entityCnpj = text(entity || {}, 'cnpj'),
    year = text(record, ata ? 'anoAta' : 'anoContrato');
  const identity = {
    type: ata ? 'ata' : 'contrato',
    cnpj: ata ? purchase.cnpj : entityCnpj,
    ano: ata ? purchase.ano : year,
    sequencial: unpad(text(record, ata ? 'sequencialAta' : 'sequencialContrato')),
    sequencial_compra: ata ? unpad(purchase.sequencial) : null
  };
  assert(
    !controlIdentity ||
      Object.entries(identity).every(([field, value]) => value == null || controlIdentity[field] === value),
    'INVALID_UPSTREAM',
    'Número de controle PNCP divergente dos identificadores do registro vinculado.',
    502
  );
  return {
    numero: text(record, ata ? 'numeroAtaRegistroPreco' : 'numeroContratoEmpenho'),
    ano: year,
    numero_controle_pncp: control,
    data_assinatura: text(record, 'dataAssinatura'),
    vigencia_inicio: text(record, 'dataVigenciaInicio'),
    vigencia_fim: text(record, 'dataVigenciaFim'),
    orgao_cnpj: entityCnpj,
    orgao_nome: text(entity || {}, 'razaoSocial'),
    unidade_codigo: text(unit || {}, 'codigoUnidade') ?? text(unit || {}, 'codigo'),
    unidade_nome: text(unit || {}, 'nomeUnidade') ?? text(unit || {}, 'nome'),
    ...(ata
      ? { data_cancelamento: text(record, 'dataCancelamento') }
      : { valor_global: decimalText(record.valorGlobal), fornecedor_nome: text(record, 'nomeRazaoSocialFornecedor') }),
    url: (!ata || controlIdentity) && validDocumentIdentity(identity) ? documentPortalLink(identity) : null
  };
}
