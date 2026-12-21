import {
  scalarText,
  irpItemType,
  decimalText,
  plain,
  safeLink,
  isPlainObject,
  controlDocument,
  documentPortalLink,
  validDocumentIdentity,
  secretZero
} from './adapter.js';
import { isExactJsonNumber } from './exact-json.js';
import { assert } from './errors.js';

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);
function optionalDecimal(value) {
  try {
    return decimalText(value);
  } catch {
    return null;
  }
}

export function resourcesFor(document) {
  return document.type === 'pcaorgao' && document.sequencial ? ['itens'] : documentResources[document.type];
}
export const documentResources = {
  irp: ['itens', 'arquivos', 'historico'],
  pcaorgao: ['unidades', 'categorias'],
  edital: ['arquivos', 'atas', 'contratos', 'historico'],
  ata: ['partesenvolvidas', 'contratos', 'arquivos', 'historico'],
  contrato: ['empenhos', 'instrumentocobranca', 'termos', 'arquivos', 'historico']
};
export function nativeDocumentPath(document, base) {
  const { type, cnpj, ano, sequencial, sequencial_compra } = document;
  assert(
    validDocumentIdentity(document),
    'INVALID_DOCUMENT_IDENTITY',
    'Identificadores originais do documento inválidos.'
  );
  if (type === 'irp') return `${base}/orgaos/${cnpj}/irp/${ano}/${sequencial}`;
  if (type === 'pcaorgao') return `${base}/orgaos/${cnpj}/pca/${ano}${sequencial ? '/' + sequencial : ''}`;
  return `${base}/orgaos/${cnpj}/${type === 'contrato' ? 'contratos' : 'compras'}/${ano}/${type === 'ata' ? `${sequencial_compra}/atas/` : ''}${sequencial}`;
}
export { controlDocument };
export function controlLink(control) {
  const document = controlDocument(control);
  return document && validDocumentIdentity(document) ? documentPortalLink(document) : null;
}
const field = (path, title, type = 'text', required = false) => ({ path, title, type, required });
const indexedDefinitions = [
  ['numero_controle_pncp', 'Controle PNCP', 'control'],
  ['numero_sequencial_compra_ata', 'Sequencial da compra da ata'],
  ['tipo_nome', 'Tipo'],
  ['tipo_id', 'ID do tipo'],
  ['situacao_nome', 'Situação'],
  ['situacao_id', 'ID da situação'],
  ['modalidade_licitacao_nome', 'Modalidade'],
  ['modalidade_licitacao_id', 'ID da modalidade'],
  ['tipo_contrato_nome', 'Tipo de contrato'],
  ['tipo_contrato_id', 'ID do tipo de contrato'],
  ['numero_contratacao', 'Número da contratação'],
  ['numero_contrato_empenho', 'Número do contrato/empenho'],
  ['data_publicacao_pncp', 'Publicação no PNCP', 'date'],
  ['data_atualizacao_pncp', 'Última atualização', 'date'],
  ['data_assinatura', 'Assinatura', 'date'],
  ['data_inicio_vigencia', 'Início da vigência', 'date'],
  ['data_fim_vigencia', 'Fim da vigência', 'date'],
  ['data_inicio_recebimento_propostas', 'Início do recebimento de propostas (campo PNCP)', 'datetime'],
  ['data_fim_recebimento_propostas', 'Fim do recebimento de propostas (campo PNCP)', 'datetime'],
  ['prazo_manifestacao_interesse', 'Prazo de manifestação de interesse', 'date'],
  ['valor_total_estimado', 'Valor total estimado', 'decimal'],
  ['valor_total_homologado', 'Valor total homologado', 'decimal'],
  ['valor_global', 'Valor global', 'decimal'],
  ['srp', 'Sistema de Registro de Preços', 'boolean'],
  ['tem_resultado', 'Tem resultado', 'boolean'],
  ['tem_ata_registro_preco', 'Tem ata de registro de preços', 'boolean'],
  ['tem_contrato_empenho', 'Tem contrato/empenho', 'boolean'],
  ['tem_nfe_contrato', 'Tem NF-e de contrato', 'boolean'],
  ['possui_nfe', 'Possui NF-e', 'boolean'],
  ['cancelado', 'Cancelado', 'boolean'],
  ['permite_adesao', 'Permite adesão', 'boolean'],
  ['indicador_orcamento_sigiloso', 'Orçamento sigiloso', 'boolean'],
  ['exigencia_conteudo_nacional', 'Exigência de conteúdo nacional', 'boolean'],
  ['possui_emenda_parlamentar', 'Possui emenda parlamentar', 'boolean'],
  ['incentivo_produtivo_basico', 'Incentivo produtivo básico', 'boolean'],
  ['aplicabilidade_margem_preferencia', 'Aplicabilidade da margem de preferência', 'boolean'],
  ['aplicabilidade_margem_preferencia_normal', 'Margem de preferência normal', 'boolean'],
  ['aplicabilidade_margem_preferencia_adicional', 'Margem de preferência adicional', 'boolean'],
  ['tipo_item_irp', 'Tipo de item do IRP'],
  ['amparo_legal_nome', 'Amparo legal'],
  ['amparo_legal_id', 'ID do amparo legal'],
  ['normativo_base_nome', 'Normativo base'],
  ['normativo_base_id', 'ID do normativo base'],
  ['modo_disputa_nome', 'Modo de disputa'],
  ['modo_disputa_id', 'ID do modo de disputa'],
  ['criterio_julgamento_nome', 'Critério de julgamento'],
  ['tipo_margem_preferencia_nome', 'Tipo de margem de preferência'],
  ['tipo_margem_preferencia_id', 'ID do tipo de margem de preferência'],
  ['tipo_margem_preferencia', 'Tipo de margem de preferência'],
  ['fonte_orcamentaria_nome', 'Fonte orçamentária'],
  ['fonte_orcamentaria_id', 'ID da fonte orçamentária'],
  ['usuario_nome', 'Fonte'],
  ['usuario_id', 'ID da fonte/plataforma'],
  ['link_processo_eletronico', 'Processo eletrônico', 'link'],
  ['orgao_nome', 'Órgão'],
  ['orgao_cnpj', 'CNPJ do órgão', 'cnpj'],
  ['orgao_id', 'ID do órgão'],
  ['unidade_nome', 'Unidade'],
  ['unidade_codigo', 'Código da unidade'],
  ['unidade_id', 'ID da unidade'],
  ['uf', 'UF'],
  ['municipio_nome', 'Município'],
  ['municipio_id', 'ID do município'],
  ['esfera_nome', 'Esfera'],
  ['esfera_id', 'ID da esfera'],
  ['poder_nome', 'Poder'],
  ['poder_id', 'ID do poder'],
  ['orgao_subrogado_nome', 'Órgão sub-rogado'],
  ['orgao_subrogado_cnpj', 'CNPJ do órgão sub-rogado', 'cnpj'],
  ['orgao_subrogado_id', 'ID do órgão sub-rogado'],
  ['unidade_subrogada_nome', 'Unidade sub-rogada'],
  ['unidade_subrogada_codigo', 'Código da unidade sub-rogada'],
  ['unidade_subrogada_id', 'ID da unidade sub-rogada'],
  ['unidade_subrogada_municipio_nome', 'Município da unidade sub-rogada'],
  ['unidade_subrogada_municipio_id', 'ID do município da unidade sub-rogada'],
  ['unidade_subrogada_uf', 'UF da unidade sub-rogada'],
  ['fornecedor_nome', 'Fornecedor'],
  ['fornecedor_ni', 'CPF/CNPJ do fornecedor', 'cpf-cnpj'],
  ['fornecedor_tipo_pessoa', 'Tipo de pessoa do fornecedor'],
  ['fornecedor_id', 'ID do fornecedor'],
  ['fornecedor_subcontratado_nome', 'Fornecedor subcontratado'],
  ['fornecedor_subcontratado_ni', 'CPF/CNPJ do fornecedor subcontratado', 'cpf-cnpj'],
  ['fornecedor_subcontratado_tipo_pessoa', 'Tipo de pessoa do fornecedor subcontratado'],
  ['fornecedor_subcontratado_id', 'ID do fornecedor subcontratado'],
  ['informacao_complementar', 'Informações complementares'],
  ['chave_nfe', 'Chave da NF-e']
].map(([path, title, type = 'text']) => ({ path, title, type }));
const indexedLabels = {
  data_inicio_vigencia: { edital: 'Início do recebimento de propostas' },
  data_fim_vigencia: { edital: 'Fim do recebimento de propostas' }
};
const indexedTypes = { data_inicio_vigencia: { edital: 'datetime' }, data_fim_vigencia: { edital: 'datetime' } };
function displayValue(value) {
  return plain(value, item => (isExactJsonNumber(item) ? item.toString() : item));
}
const hasText = value => value != null && (typeof value !== 'string' || !!value.trim());
function indexedValue(value) {
  value = displayValue(value);
  if (value == null) return null;
  if (Array.isArray(value)) {
    const items = value.filter(hasText);
    if (!items.length) return null;
    if (items.every(item => typeof item !== 'object')) return items.map(item => String(item)).join(', ');
    value = items;
  }
  if (typeof value === 'object') {
    try {
      return Object.keys(value).length ? JSON.stringify(value) : null;
    } catch {
      // Campos adicionais do índice podem exceder a profundidade suportada por JSON.stringify.
      return null;
    }
  }
  return hasText(value) ? value : null;
}
function indexedType(key, value) {
  if (typeof value === 'boolean') return 'boolean';
  if (/^valor_|_(?:valor|preco|desconto)(?:_|$)/.test(key)) return optionalDecimal(value) !== null ? 'decimal' : 'text';
  if (/^data_/.test(key)) return 'date';
  if (/link|url/i.test(key)) return 'link';
  return 'text';
}
const labelAcronyms = {
  id: 'ID',
  url: 'URL',
  pncp: 'PNCP',
  nfe: 'NF-e',
  cnpj: 'CNPJ',
  cpf: 'CPF',
  uf: 'UF',
  srp: 'SRP',
  ibge: 'IBGE',
  irp: 'IRP'
};
function indexedLabel(path) {
  return path
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_-]+/)
    .filter(Boolean)
    .map(
      part =>
        own(labelAcronyms, part.toLocaleLowerCase('pt-BR')) || part.charAt(0).toLocaleUpperCase('pt-BR') + part.slice(1)
    )
    .join(' ');
}
// A domain code or identifier is redundant when its name/description is available.
/** @type {[string, string[]][]} */
const descriptionPairs = [
  ['_codigo', ['_descricao']],
  ['_code', ['_description']],
  ['_id', ['_nome', '_descricao']],
  ['Codigo', ['Descricao', 'Nome']],
  ['Código', ['Descrição', 'Nome']],
  ['Code', ['Description', 'Name']],
  ['Id', ['Nome', 'Descricao']],
  ['ID', ['Nome', 'Descricao']],
  ['.codigo', ['.descricao', '.nome']],
  ['.id', ['.nome', '.descricao']]
];
function descriptionCounterparts(path) {
  for (const [suffix, candidates] of descriptionPairs) {
    if (path.length <= suffix.length || !path.endsWith(suffix)) continue;
    const prefix = path.slice(0, -suffix.length);
    return candidates.map(candidate => prefix + candidate);
  }
  return [];
}
const omittedFields = new Set([
  // O PNCP não exibe o código IBGE nem o nome da UF da unidade; a localidade já informa município e UF.
  'codigo_ibge',
  'unidadeOrgao.codigoIbge',
  'unidadeOrgao.ufNome',
  'item_url',
  'link_sistema_origem',
  'itemUrl',
  'linkSistemaOrigem',
  'site_url',
  'siteUrl',
  // Metadado do registro da busca; a fonte não o documenta como data de criação da contratação.
  'createdAt',
  // Identificador numérico sem utilidade na visualização quando o PNCP omite o nome do critério.
  'criterio_julgamento_id',
  'criterioJulgamentoId',
  'document_type',
  'documentType',
  'description',
  'index',
  'doc_type',
  'docType',
  'objeto_compra',
  'objetoCompra',
  'title',
  // Internal purchase identifiers are not shown by the PNCP detail page.
  'numeroCompra',
  'anoCompra',
  'sequencialCompra',
  'numero',
  'ano',
  'numero_sequencial'
]);
function planReference(path, value) {
  if (!/^numero_?controle_?(?:pncp_?)?pca$/i.test(path)) return null;
  const match = /^([A-Z0-9]{12}\d{2})-0-(\d{1,256})\/(\d{4})$/.exec(value);
  if (!match) return null;
  const document = { type: 'pcaorgao', cnpj: match[1], ano: match[3], sequencial: match[2].replace(/^0+(?=\d)/, '') };
  return validDocumentIdentity(document) ? document : null;
}
function indexedField(path, title, type, value) {
  if (type === 'boolean') return typeof value === 'boolean' ? { field: path, title, type, value } : null;
  const text = type === 'text' ? String(value) : type === 'decimal' ? optionalDecimal(value) : scalarText(value);
  if (text == null) return null;
  const field = { field: path, title, type, value: text };
  const plan = planReference(path, text);
  if (plan) return { ...field, document: plan };
  if (type === 'control') return { ...field, url: controlLink(text) };
  const url = type === 'link' && safeLink(text);
  return url ? { ...field, url } : field;
}
// The source field comes right after the PNCP control and links to the source system.
function promoteSource(fields, name, url) {
  const index = fields.findIndex(field => field.field === name);
  if (index < 0) return;
  const [source] = fields.splice(index, 1);
  source.title = 'Fonte';
  if (url) source.url = url;
  else delete source.url;
  fields.splice(Math.min(1, fields.length), 0, source);
}
function promoteElectronicProcess(fields, name) {
  const index = fields.findIndex(field => field.field === name);
  if (index < 0) return;
  const [process] = fields.splice(index, 1);
  process.title = 'Processo eletrônico';
  if (process.url) process.value = 'Link';
  const source = fields.findIndex(field => ['usuario_nome', 'usuarioNome'].includes(field.field));
  fields.splice(Math.min(source >= 0 ? source + 1 : 1, fields.length), 0, process);
}
// PNCP presents the organization and the unit as a single "code - name" field.
function joinFieldValues(fields, pairs) {
  for (const [code, name, title, type = 'text'] of pairs) {
    const codeIndex = fields.findIndex(field => field.field === code);
    const nameIndex = fields.findIndex(field => field.field === name);
    if (codeIndex < 0 || nameIndex < 0) continue;
    const codeValue = fields[codeIndex].value,
      nameValue = fields[nameIndex].value;
    if (codeValue == null || codeValue === '' || nameValue == null || nameValue === '') continue;
    const position = Math.min(codeIndex, nameIndex);
    fields.splice(Math.max(codeIndex, nameIndex), 1);
    fields[position] = { field: code, title, type, value: `${codeValue} - ${nameValue}` };
  }
  return fields;
}
const organizationJoins = {
  indexed: [
    ['orgao_cnpj', 'orgao_nome', 'Órgão', 'cnpj'],
    ['unidade_codigo', 'unidade_nome', 'Unidade'],
    ['orgao_subrogado_cnpj', 'orgao_subrogado_nome', 'Órgão sub-rogado', 'cnpj'],
    ['unidade_subrogada_codigo', 'unidade_subrogada_nome', 'Unidade sub-rogada']
  ],
  schema: [
    ['orgao_cnpj', 'orgao_nome', 'Órgão', 'cnpj'],
    ['unidade_orgao_codigo_unidade', 'unidade_orgao_nome_unidade', 'Unidade']
  ],
  native: [
    ['orgaoEntidade.cnpj', 'orgaoEntidade.razaoSocial', 'Órgão', 'cnpj'],
    ['unidadeOrgao.codigoUnidade', 'unidadeOrgao.nomeUnidade', 'Unidade'],
    ['orgaoSubRogado.cnpj', 'orgaoSubRogado.razaoSocial', 'Órgão sub-rogado', 'cnpj'],
    ['unidadeSubRogada.codigoUnidade', 'unidadeSubRogada.nomeUnidade', 'Unidade sub-rogada'],
    ['orgaoParteEnvolvida.cnpj', 'orgaoParteEnvolvida.razaoSocial', 'Órgão participante', 'cnpj'],
    ['unidadeOrgaoParteEnvolvida.codigoUnidade', 'unidadeOrgaoParteEnvolvida.nomeUnidade', 'Unidade participante'],
    ['orgao.cnpj', 'orgao.nome', 'Órgão', 'cnpj'],
    ['unidade.codigo', 'unidade.nomeUnidade', 'Unidade']
  ]
};
// Como no PNCP, município e UF formam a "Localidade da Unidade" ("Município/UF").
const locationJoins = {
  indexed: [
    ['municipio_nome', 'uf', 'Localidade da Unidade'],
    ['unidade_subrogada_municipio_nome', 'unidade_subrogada_uf', 'Localidade da Unidade sub-rogada']
  ],
  schema: [['municipio_nome', 'uf', 'Localidade da Unidade']],
  native: [
    ['unidadeOrgao.municipioNome', 'unidadeOrgao.ufSigla', 'Localidade da Unidade'],
    ['unidadeSubRogada.municipioNome', 'unidadeSubRogada.ufSigla', 'Localidade da Unidade sub-rogada'],
    ['unidade.localidade.nomeMunicipio', 'unidade.localidade.uf', 'Localidade da Unidade']
  ]
};
function joinLocations(fields, pairs) {
  for (const [city, state, title] of pairs) {
    const cityIndex = fields.findIndex(field => field.field === city);
    const stateIndex = fields.findIndex(field => field.field === state);
    if (cityIndex < 0 && stateIndex < 0) continue;
    const present = value => (value == null || value === '' ? null : String(value));
    const parts = [present(fields[cityIndex]?.value), present(fields[stateIndex]?.value)].filter(Boolean);
    const position = Math.min(...[cityIndex, stateIndex].filter(index => index >= 0));
    const joined = { field: city, title, type: 'text', value: parts.length ? parts.join('/') : null };
    for (const index of [cityIndex, stateIndex].filter(index => index >= 0).sort((a, b) => b - a))
      fields.splice(index, 1);
    fields.splice(position, 0, joined);
  }
  return fields;
}
export function joinOrganizationFields(fields, source = 'indexed') {
  return joinLocations(joinFieldValues(fields, organizationJoins[source]), locationJoins[source]);
}
export function indexedDocumentFields(record) {
  assert(isPlainObject(record), 'INVALID_UPSTREAM', 'Documento PNCP inválido.', 502);
  if (secretZero(record.indicador_orcamento_sigiloso, record.valor_total_estimado))
    record = { ...record, valor_total_estimado: null };
  const type = scalarText(record.document_type),
    fields = [],
    seen = new Set();
  const hasDescription = path => descriptionCounterparts(path).some(pair => indexedValue(record[pair]) != null);
  for (const definition of indexedDefinitions) {
    const path = definition.path;
    seen.add(path);
    if (record[path] == null || omittedFields.has(path) || hasDescription(path)) continue;
    const value = indexedValue(record[path]);
    if (value == null) continue;
    const fieldType = own(own(indexedTypes, path), type) || definition.type,
      resolvedType = fieldType === 'datetime' && !/\d{1,2}:\d{2}/.test(String(value)) ? 'date' : fieldType;
    const field = indexedField(path, own(own(indexedLabels, path), type) || definition.title, resolvedType, value);
    if (field) fields.push(field);
  }
  for (const [key, value] of Object.entries(record)) {
    if (seen.has(key) || key.startsWith('_') || key === 'id' || omittedFields.has(key)) continue;
    if (hasDescription(key)) continue;
    const normalized = indexedValue(value);
    if (normalized == null) continue;
    const extra = indexedField(key, indexedLabel(key), indexedType(key, normalized), normalized);
    if (extra) fields.push(extra);
  }
  promoteSource(fields, 'usuario_nome', safeLink(record.link_sistema_origem));
  promoteElectronicProcess(fields, 'link_processo_eletronico');
  return joinOrganizationFields(fields);
}
const organizationFields = [
  field('numeroControlePNCP', 'Controle PNCP', 'control', true),
  field('orgaoEntidade.razaoSocial', 'Órgão', 'text', true),
  field('orgaoEntidade.cnpj', 'CNPJ do órgão', 'cnpj', true),
  field('unidadeOrgao.nomeUnidade', 'Unidade', 'text', true),
  field('unidadeOrgao.codigoUnidade', 'Código da unidade'),
  field('unidadeOrgao.ufSigla', 'UF', 'text', true),
  field('unidadeOrgao.municipioNome', 'Município', 'text', true),
  field('orgaoEntidade.esferaId', 'Esfera'),
  field('orgaoEntidade.poderId', 'Poder'),
  field('orgaoSubRogado.razaoSocial', 'Órgão sub-rogado'),
  field('orgaoSubRogado.cnpj', 'CNPJ do órgão sub-rogado', 'cnpj'),
  field('unidadeSubRogada.nomeUnidade', 'Unidade sub-rogada'),
  field('unidadeSubRogada.codigoUnidade', 'Código da unidade sub-rogada'),
  field('unidadeSubRogada.municipioNome', 'Município da unidade sub-rogada'),
  field('unidadeSubRogada.ufSigla', 'UF da unidade sub-rogada')
];
const dates = [
  field('dataAssinatura', 'Assinatura', 'date', true),
  field('dataVigenciaInicio', 'Início da vigência', 'date', true),
  field('dataVigenciaFim', 'Fim da vigência', 'date', true),
  field('dataPublicacaoPncp', 'Publicação', 'date', true),
  field('dataAtualizacao', 'Atualização', 'date', true),
  field('usuarioNome', 'Sistema publicador')
];
const definitions = {
  irp: [
    ...organizationFields,
    field('situacaoIrpNome', 'Situação'),
    field('processo', 'Processo'),
    field('dataHoraFinalManifestacaoInteresse', 'Prazo de manifestação', 'datetime'),
    field('quantidadeItens', 'Itens'),
    field('indicadorPossibilidadeAdesao', 'Permite adesão', 'boolean'),
    field('modalidadeNome', 'Modalidade'),
    field('modoDisputaNome', 'Modo de disputa'),
    field('tipoInstrumentoConvocatorioNome', 'Instrumento convocatório'),
    field('amparoLegalNome', 'Amparo legal'),
    field('dataPublicacaoPncp', 'Publicação', 'date'),
    field('dataAtualizacao', 'Atualização', 'datetime'),
    field('dataCancelamento', 'Cancelamento', 'datetime'),
    field('motivoCancelamento', 'Motivo do cancelamento'),
    field('usuarioNome', 'Fonte'),
    field('urlProcessoEletronico', 'Processo eletrônico', 'link'),
    field('informacaoComplementar', 'Informações complementares')
  ],
  itemIrp: [
    field('descricao', 'Descrição'),
    field('materialOuServico', 'Tipo de item'),
    field('categoriaItemNome', 'Categoria'),
    field('unidadeFornecimento', 'Unidade de fornecimento'),
    field('valorUnitarioEstimado', 'Valor unitário estimado', 'decimal'),
    field('indicadorValorSigiloso', 'Valor sigiloso', 'boolean'),
    field('criterioJulgamentoNome', 'Critério de julgamento'),
    field('exigenciaConteudoNacional', 'Exigência de conteúdo nacional', 'boolean'),
    field('aplicabilidadeMargemPreferencia', 'Margem de preferência', 'boolean'),
    field('catalogoNome', 'Catálogo'),
    field('catalogoUrl', 'Link do catálogo', 'link'),
    field('codigoItemCatalogo', 'Código do item'),
    field('codigoGtin', 'GTIN'),
    field('codigoNcmNbs', 'Código NCM/NBS'),
    field('descricaoNcmNbs', 'Descrição NCM/NBS'),
    field('informacaoComplementar', 'Informações complementares'),
    field('dataInclusao', 'Inclusão', 'date')
  ],
  pcaorgao: [
    field('anoPca', 'Exercício'),
    field('razaoSocial', 'Órgão'),
    field('cnpj', 'CNPJ do órgão', 'cnpj'),
    field('nomeUnidade', 'Unidade'),
    field('codigoUnidade', 'Código da unidade'),
    field('numeroControlePNCP', 'Controle PNCP'),
    field('valorTotal', 'Valor consolidado', 'decimal'),
    field('quantidade', 'Itens planejados'),
    field('dataAtualizacao', 'Atualização', 'datetime'),
    field('dataPublicacaoPncp', 'Publicação', 'date'),
    field('municipio', 'Município'),
    field('uf', 'UF'),
    field('esfera', 'Esfera'),
    field('poder', 'Poder'),
    field('usuario', 'Fonte')
  ],
  categorias: [
    field('categoriaItemNome', 'Categoria'),
    field('quantidadeItens', 'Itens planejados'),
    field('valorTotal', 'Valor planejado', 'decimal')
  ],
  itens: [
    field('descricao', 'Descrição'),
    field('numeroItem', 'Número do item'),
    field('categoriaItemPcaNome', 'Categoria'),
    field('dataDesejada', 'Data desejada', 'date'),
    field('unidadeRequisitante', 'Unidade requisitante'),
    field('quantidade', 'Quantidade', 'quantity'),
    field('unidadeFornecimento', 'Unidade de fornecimento'),
    field('valorUnitario', 'Valor unitário', 'decimal'),
    field('valorTotal', 'Valor total', 'decimal'),
    field('valorOrcamentoExercicio', 'Orçamento do exercício', 'decimal'),
    field('codigoItem', 'Código do item'),
    field('nomeCatalogo', 'Catálogo'),
    field('nomeClassificacao', 'Classificação'),
    field('classificacaoSuperiorCodigo', 'Código da classe'),
    field('classificacaoSuperiorNome', 'Classe'),
    field('pdmCodigo', 'Código PDM'),
    field('pdmDescricao', 'PDM'),
    field('grupoContratacaoCodigo', 'Código do grupo'),
    field('grupoContratacaoNome', 'Grupo da contratação'),
    field('numeroContratacao', 'Contratação', 'purchase'),
    field('numeroControlePncpCompra', 'Edital vinculado', 'purchase'),
    field('dataAtualizacao', 'Atualização', 'date')
  ],
  edital: [
    ...organizationFields.filter(f => f.required),
    field('modalidadeNome', 'Modalidade', 'text', true),
    field('situacaoCompraNome', 'Situação', 'text', true),
    field('dataPublicacaoPncp', 'Publicação', 'date', true),
    field('dataAtualizacao', 'Atualização', 'date', true),
    field('valorTotalEstimado', 'Valor estimado', 'decimal', true),
    field('valorTotalHomologado', 'Valor homologado', 'decimal', true)
  ],
  partesenvolvidas: [
    field('tipoParteEnvolvida.nome', 'Tipo', 'text', true),
    field('orgao.nome', 'Órgão', 'text', true),
    field('orgao.cnpj', 'CNPJ do órgão', 'cnpj', true),
    field('unidade.nomeUnidade', 'Unidade', 'text', true),
    field('unidade.codigo', 'Código da unidade', 'text', true),
    field('unidade.localidade.nomeMunicipio', 'Município', 'text', true),
    field('unidade.localidade.uf', 'UF', 'text', true),
    field('dataInclusao', 'Inclusão', 'datetime', true)
  ],
  ata: [
    ...organizationFields,
    field('numeroAtaRegistroPreco', 'Número da ata', 'text', true),
    field('anoAta', 'Ano da ata'),
    field('modalidadeNome', 'Modalidade', 'text', true),
    ...dates,
    field('cancelado', 'Cancelada', 'boolean', true),
    field('dataCancelamento', 'Cancelamento', 'date'),
    field('possibilidadeAdesao', 'Permite adesão', 'boolean', true),
    field('numeroControlePncpCompra', 'Contratação de origem', 'purchase'),
    field('informacaoComplementarCompra', 'Informações complementares')
  ],
  contrato: [
    ...organizationFields,
    field('numeroContratoEmpenho', 'Número do contrato/empenho', 'text', true),
    field('anoContrato', 'Ano do contrato'),
    field('tipoContrato.nome', 'Tipo de contrato', 'text', true),
    field('processo', 'Processo'),
    field('categoriaProcesso.nome', 'Categoria do processo'),
    field('receita', 'Receita', 'boolean'),
    ...dates,
    field('nomeRazaoSocialFornecedor', 'Fornecedor', 'text', true),
    field('niFornecedor', 'CPF/CNPJ do fornecedor', 'cpf-cnpj', true),
    field('tipoPessoa', 'Tipo de pessoa do fornecedor'),
    field('codigoPaisFornecedor', 'País do fornecedor'),
    field('nomeFornecedorSubContratado', 'Fornecedor subcontratado'),
    field('niFornecedorSubContratado', 'CPF/CNPJ do subcontratado', 'cpf-cnpj'),
    field('tipoPessoaSubContratada', 'Tipo de pessoa do subcontratado'),
    field('valorInicial', 'Valor inicial', 'decimal', true),
    field('valorGlobal', 'Valor global', 'decimal', true),
    field('valorAcumulado', 'Valor acumulado', 'decimal'),
    field('valorParcela', 'Valor da parcela', 'decimal'),
    field('numeroParcelas', 'Número de parcelas'),
    field('frutoAdesao', 'Fruto de adesão', 'boolean'),
    field('temRemanejamento', 'Tem remanejamento', 'boolean'),
    field('emendaParlamentar', 'Emenda parlamentar', 'boolean'),
    field('numeroRetificacao', 'Número de retificações'),
    field('tipoParteEnvolvida.nome', 'Tipo de parte envolvida'),
    field('orgaoParteEnvolvida.razaoSocial', 'Órgão participante'),
    field('orgaoParteEnvolvida.cnpj', 'CNPJ do órgão participante', 'cnpj'),
    field('unidadeOrgaoParteEnvolvida.nomeUnidade', 'Unidade participante'),
    field('unidadeOrgaoParteEnvolvida.codigoUnidade', 'Código da unidade participante'),
    field('numeroControlePncpCompra', 'Contratação de origem', 'purchase'),
    field('numeroControlePncpAta', 'Ata de origem', 'purchase'),
    field('identificadorCipi', 'Identificador CIPI'),
    field('urlCipi', 'Link CIPI', 'link'),
    field('informacaoComplementar', 'Informações complementares')
  ],
  termos: [
    field('numeroTermoContrato', 'Número', 'text', true),
    field('tipoTermoContratoNome', 'Tipo', 'text', true),
    field('dataAssinatura', 'Assinatura', 'date', true),
    field('objetoTermoContrato', 'Objeto'),
    field('dataVigenciaInicio', 'Início da vigência', 'date'),
    field('dataVigenciaFim', 'Fim da vigência', 'date'),
    field('prazoAditadoDias', 'Prazo aditado (dias)'),
    field('valorAcrescido', 'Valor acrescido', 'decimal'),
    field('valorGlobal', 'Valor global', 'decimal'),
    field('valorParcela', 'Valor da parcela', 'decimal'),
    field('numeroParcelas', 'Número de parcelas'),
    field('informativoObservacao', 'Observações'),
    field('informacaoComplementar', 'Informações complementares'),
    field('dataAtualizacao', 'Atualização', 'date')
  ],
  empenhos: [
    field('sequencialEmpenho', 'Sequencial'),
    field('numeroEmpenho', 'Número', 'text', true),
    field('valorTotal', 'Valor total', 'decimal', true),
    field('codigoEmenda', 'Emenda'),
    field('dataEmissaoEmpenho', 'Emissão', 'date', true),
    field('dataInclusao', 'Inclusão', 'datetime'),
    field('situacaoEmpenhoNome', 'Situação'),
    field('dataSituacaoEmpenho', 'Data da situação', 'datetime'),
    field('niCredorFornecedor', 'CPF/CNPJ do credor/fornecedor', 'cpf-cnpj'),
    field('nomeRazaoSocialCredorFornecedor', 'Credor/fornecedor'),
    field('nomeCredorFornecedor', 'Credor/fornecedor'),
    field('objetoEmpenho', 'Objeto'),
    field('observacao', 'Observações')
  ],
  instrumentocobranca: [
    field('sequencialInstrumentoCobranca', 'Sequencial'),
    field('numeroInstrumentoCobranca', 'Número', 'text', true),
    field('tipoInstrumentoCobranca.nome', 'Tipo', 'text', true),
    field('dataInclusao', 'Inclusão', 'datetime'),
    field('dataEmissaoDocumento', 'Emissão', 'date'),
    field('valorTotal', 'Valor total', 'decimal'),
    field('chaveNFe', 'Chave da nota fiscal eletrônica'),
    field('observacao', 'Observações'),
    field('notaFiscalEletronica.numero', 'Número da NF-e'),
    field('notaFiscalEletronica.serie', 'Série da NF-e'),
    field('notaFiscalEletronica.valorTotal', 'Valor total da NF-e', 'decimal'),
    // O PNCP repassa este valor como texto já formatado (ex.: "1.963,41").
    field('notaFiscalEletronica.valorNotaFiscal', 'Valor da NF-e')
  ]
};
function read(record, path) {
  let value = record;
  for (const part of path.split('.')) {
    if (value == null) return null;
    assert(isPlainObject(value), 'INVALID_UPSTREAM', `Campo ${path} inválido no PNCP.`, 502);
    value = value[part];
  }
  return value;
}
const nativeLabels = {
  tipoInstrumentoConvocatorioNome: 'Tipo de instrumento convocatório',
  srp: 'Sistema de Registro de Preços',
  orcamentoSigilosoDescricao: 'Orçamento sigiloso',
  modoDisputaNome: 'Modo de disputa',
  dataAberturaProposta: 'Início do recebimento de propostas',
  dataEncerramentoProposta: 'Fim do recebimento de propostas',
  numeroControlePncpCompra: 'Contratação de origem',
  numeroControlePncpAta: 'Ata de origem',
  usuarioNome: 'Fonte',
  linkProcessoEletronico: 'Processo eletrônico',
  'orgaoEntidade.esferaId': 'Esfera',
  'orgaoEntidade.poderId': 'Poder',
  'unidadeOrgao.codigoUnidade': 'Código da unidade',
  'orgaoSubRogado.razaoSocial': 'Órgão sub-rogado',
  'orgaoSubRogado.cnpj': 'CNPJ do órgão sub-rogado',
  'unidadeSubRogada.nomeUnidade': 'Unidade sub-rogada',
  'unidadeSubRogada.codigoUnidade': 'Código da unidade sub-rogada',
  'unidadeSubRogada.municipioNome': 'Município da unidade sub-rogada',
  'unidadeSubRogada.ufSigla': 'UF da unidade sub-rogada'
};
function nativeExtraField(path, normalized) {
  const label = own(nativeLabels, path) || indexedLabel(path.split('.').pop());
  if (typeof normalized === 'boolean') return indexedField(path, label, 'boolean', normalized);
  if (/valor/i.test(path)) {
    const decimal = optionalDecimal(normalized);
    return {
      field: path,
      title: label,
      type: decimal !== null ? 'decimal' : 'text',
      value: decimal ?? String(normalized)
    };
  }
  if (planReference(path, normalized) || /numeroControlePncp/i.test(path))
    return indexedField(path, label, 'control', normalized);
  if (/link|url/i.test(path)) return indexedField(path, label, 'link', normalized);
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:/.test(normalized) && /recebimento|proposta|inclusao|alteracao/i.test(path))
    return { field: path, title: label, type: 'datetime', value: String(normalized) };
  if (
    /^\d{4}-\d{2}-\d{2}/.test(normalized) &&
    /data|vigencia|assinatura|publicacao|atualizacao|cancelamento/i.test(path)
  )
    return { field: path, title: label, type: 'date', value: String(normalized) };
  return { field: path, title: label, type: 'text', value: String(normalized) };
}
function nativeExtraFields(record, curated) {
  record = displayValue(record);
  const leaves = [],
    stack = [{ value: record, path: '' }];
  while (stack.length) {
    const { value, path } = stack.pop();
    if (path && omittedFields.has(path)) continue;
    if (value == null) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, item] = entries[i];
        stack.push({ value: item, path: path ? `${path}.${key}` : key });
      }
      continue;
    }
    const normalized = indexedValue(value);
    if (normalized != null) leaves.push({ path, value: normalized });
  }
  // Curated fields are still considered as descriptions for their code pairs.
  const described = new Set(leaves.map(({ path }) => path));
  return leaves
    .filter(({ path }) => !curated.has(path) && !descriptionCounterparts(path).some(pair => described.has(pair)))
    .map(({ path, value }) => nativeExtraField(path, value))
    .filter(Boolean);
}
export function recordFields(kind, record) {
  assert(isPlainObject(record), 'INVALID_UPSTREAM', 'Documento PNCP inválido.', 502);
  const ata = kind === 'ata' ? controlDocument(record.numeroControlePNCP) : null;
  const fields = definitions[kind].flatMap(({ path, title, type, required }) => {
    let value = read(record, path);
    if (value == null && !required) return [];
    if (type === 'boolean')
      assert(
        value == null || typeof value === 'boolean',
        'INVALID_UPSTREAM',
        `Campo ${path} não é booleano no PNCP.`,
        502
      );
    else if (type === 'decimal' || type === 'quantity') value = decimalText(value);
    else {
      assert(value == null || scalarText(value) !== null, 'INVALID_UPSTREAM', `Campo ${path} inválido no PNCP.`, 502);
      value = scalarText(value);
    }
    const document = type === 'purchase' ? controlDocument(value) : null;
    const canLinkToOrigin =
      document &&
      validDocumentIdentity(document) &&
      document.type === (path === 'numeroControlePncpAta' ? 'ata' : 'edital') &&
      (ata?.type !== 'ata' ||
        (document.cnpj === ata.cnpj && document.ano === ata.ano && document.sequencial === ata.sequencial_compra));
    return [
      {
        field: path,
        title,
        type,
        value,
        ...(type === 'control'
          ? { url: controlLink(value) }
          : type === 'link'
            ? { url: safeLink(value) }
            : canLinkToOrigin
              ? { document }
              : {})
      }
    ];
  });
  if (kind === 'irp') {
    promoteSource(fields, 'usuarioNome', safeLink(record.urlPlataformaOrigem));
    promoteElectronicProcess(fields, 'urlProcessoEletronico');
  }
  if (kind === 'edital') {
    fields.push(...nativeExtraFields(record, new Set(definitions.edital.map(definition => definition.path))));
    promoteSource(fields, 'usuarioNome', safeLink(record.linkSistemaOrigem));
    promoteElectronicProcess(fields, 'linkProcessoEletronico');
  }
  return joinOrganizationFields(fields, 'native');
}
export function projectIrpItem(record) {
  const number = scalarText(record.numeroItem);
  assert(number && /^0*[1-9]\d*$/.test(number), 'INVALID_UPSTREAM', 'Número de item da IRP inválido.', 502);
  const fields = recordFields('itemIrp', {
    ...record,
    materialOuServico: irpItemType(record.materialOuServico),
    valorUnitarioEstimado: record.indicadorValorSigiloso === true ? null : record.valorUnitarioEstimado
  });
  return { sequencial: number, fields };
}
export function projectDocument(type, record) {
  const fields = recordFields(type, record);
  const object =
    type === 'irp' ? record.objetoIrp : type === 'contrato' ? record?.objetoContrato : record?.objetoCompra;
  assert(
    object == null || typeof object === 'string',
    'INVALID_UPSTREAM',
    'Objeto do documento inválido no PNCP.',
    502
  );
  const clean = value => scalarText(value)?.replace(/\s+/g, ' ').trim() || null;
  if (type === 'irp') {
    const number = clean(record.numeroIrp);
    return {
      fields,
      objeto: scalarText(object),
      titulo: number
        ? `IRP nº ${number}${record.anoIrp && !number.endsWith('/' + record.anoIrp) ? '/' + record.anoIrp : ''}`
        : scalarText(record.numeroControlePNCP),
      link_sistema_origem: safeLink(record.urlPlataformaOrigem)
    };
  }
  const number = clean(
      type === 'edital'
        ? record.numeroCompra
        : type === 'ata'
          ? record.numeroAtaRegistroPreco
          : record.numeroContratoEmpenho
    ),
    year = clean(type === 'edital' ? record.anoCompra : type === 'ata' ? record.anoAta : record.anoContrato);
  const kind =
    type === 'edital'
      ? clean(record.tipoInstrumentoConvocatorioNome) || 'Edital'
      : type === 'ata'
        ? 'Ata de Registro de Preços'
        : /empenho/i.test(record.tipoContrato?.nome || '')
          ? 'Empenho'
          : 'Contrato';
  const titulo = number
    ? `${kind} nº ${number}${year && !number.includes('/' + year) ? '/' + year : ''}`
    : clean(record.numeroControlePNCP);
  return { fields, objeto: scalarText(object), titulo, link_sistema_origem: safeLink(record.linkSistemaOrigem) };
}
