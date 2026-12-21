import argumentsList from './pncp-arguments.json' with { type: 'json' };
import { assert } from './errors.js';
import {
  domainAliases,
  catalogDomains,
  referenceDomains,
  partialDomains,
  closedDomains,
  filterPresentation
} from './filter-domains.js';
// O PNCP aceita consultas longas (listas de termos com OR); 1.000 caracteres cobre as buscas prontas.
export const MAX_QUERY_TEXT = 1000;
export { domainAliases } from './filter-domains.js';

const column = (field, title, type = 'text', extra = {}) => ({ field, title, type, ...extra });
export const columns = [
  column('id', 'ID'),
  column('tipo_documento', 'Tipo'),
  column('numero_controle_pncp', 'Controle PNCP'),
  column('objeto_compra', 'Objeto', 'text', { visible: true, width: 470 }),
  column('titulo', 'Título', 'text', { visible: true, width: 260 }),
  column('orgao_cnpj', 'CNPJ do órgão', 'text', { mask: 'cnpj' }),
  column('orgao_nome', 'Órgão', 'text', { visible: true, width: 285, domain: 'orgaos' }),
  column('unidade_orgao_nome_unidade', 'Unidade', 'text', { visible: true, width: 240, domain: 'unidades' }),
  column('unidade_orgao_codigo_unidade', 'Código da unidade'),
  column('orgao_entidade_esfera_id', 'Esfera', 'text', { domain: 'esferas' }),
  column('orgao_entidade_poder_id', 'Poder', 'text', { domain: 'poderes' }),
  column('uf', 'UF', 'text', { visible: true, width: 85, domain: 'ufs' }),
  column('municipio_nome', 'Município', 'text', { visible: true, width: 180, domain: 'municipios' }),
  column('modalidade_nome', 'Modalidade', 'text', { visible: true, width: 195, domain: 'modalidades' }),
  column('situacao_compra_nome_pncp', 'Situação', 'text', { visible: true, width: 195, domain: 'situacoes' }),
  column('data_publicacao_pncp', 'Publicação', 'date', {
    visible: true,
    width: 145,
    native_range: ['data_publicacao_inicio', 'data_publicacao_fim']
  }),
  // `data`/`-data` do PNCP ordenam pela última atualização do registro, não pela publicação.
  column('data_atualizacao_pncp', 'Atualização', 'date', { native_order: { asc: 'data', desc: '-data' } }),
  // Em editais, o índice do PNCP usa a vigência para o período de recebimento de propostas.
  column('data_inicio_vigencia', 'Início das propostas', 'datetime', {
    width: 175,
    native_range: ['data_inicio_vigencia_inicio', 'data_inicio_vigencia_fim']
  }),
  column('data_fim_vigencia', 'Fim das propostas', 'datetime', { width: 175 }),
  column('valor_total_estimado', 'Valor estimado', 'decimal', {
    visible: true,
    width: 175,
    native_range: ['valor_total_estimado_min', 'valor_total_estimado_max']
  }),
  column('valor_total_homologado', 'Valor homologado', 'decimal', {
    native_range: ['valor_total_homologado_min', 'valor_total_homologado_max']
  }),
  column('tem_resultado', 'Tem resultado', 'boolean'),
  // Informações exibidas pelo portal PNCP em cada edital da listagem; opcionais na tabela.
  column('amparo_legal_nome', 'Amparo legal', 'text', { width: 240, domain: 'amparos_legais' }),
  column('modo_disputa_nome', 'Modo de disputa', 'text', { width: 170, domain: 'modos_disputa' }),
  column('srp', 'Registro de preços', 'boolean', { width: 150 }),
  column('fonte_orcamentaria_nome', 'Fonte orçamentária', 'text', { width: 170, domain: 'fontes_orcamentarias' }),
  column('usuario_nome', 'Fonte/Plataforma', 'text', { width: 200, domain: 'fontes' }),
  column('orgao_subrogado_nome', 'Órgão sub-rogado', 'text', { width: 240, domain: 'orgaos_subrogados' }),
  column('unidade_subrogada_nome', 'Unidade sub-rogada', 'text', { width: 220, domain: 'unidades_subrogadas' }),
  column('link_sistema_origem', 'Sistema de origem'),
  column('url_pncp', 'Link PNCP')
];
export const reserved = ['tipos_documento', 'q', 'status', 'ordenacao', 'pagina', 'tam_pagina', 'total'];
export const documentStatuses = {
  irp: ['todos', 'vigente', 'nao_vigente'],
  pcaorgao: ['todos'],
  edital: ['todos', 'recebendo_proposta', 'propostas_encerradas', 'encerradas'],
  ata: ['todos', 'vigente', 'nao_vigente'],
  contrato: ['todos', 'vigente', 'nao_vigente']
};
// Opções por documento do portal PNCP: ResultPanel.setOrder/setTabsMissingData.
const commonOrders = ['-data', 'data', 'relevancia'];
export const documentOrders = {
  irp: [...commonOrders, 'numero_controle_pncp'],
  pcaorgao: [...commonOrders],
  edital: [...commonOrders, 'numero_controle_pncp', '-valor_total_estimado'],
  ata: [...commonOrders],
  contrato: [...commonOrders, 'numero_contratacao', 'numero_controle_pncp', 'data_inicio_vigencia', 'valor_global']
};
export const orderLabels = {
  '-data': 'Mais recentes',
  data: 'Mais antigas',
  relevancia: 'Relevância',
  numero_controle_pncp: 'Controle PNCP',
  '-valor_total_estimado': 'Valor total estimado',
  numero_contratacao: 'Número da contratação',
  data_inicio_vigencia: 'Início da vigência',
  valor_global: 'Valor global'
};
export const documentNames = {
  edital: { singular: 'edital', plural: 'editais', label: 'Editais e Avisos de Contratações' },
  ata: { singular: 'ata', plural: 'atas', label: 'Atas de Registro de Preços' },
  contrato: { singular: 'contrato', plural: 'contratos', label: 'Contratos' },
  pcaorgao: { singular: 'plano', plural: 'planos', label: 'Planos de Contratações Anuais (PCA)' },
  irp: { singular: 'IRP', plural: 'IRPs', label: 'Intenções de Registro de Preços (IRP)' }
};
const commonColumns = columns.filter(
  c =>
    ![
      'modalidade_nome',
      'situacao_compra_nome_pncp',
      'valor_total_estimado',
      'valor_total_homologado',
      'tem_resultado',
      'amparo_legal_nome',
      'modo_disputa_nome',
      'srp',
      'fonte_orcamentaria_nome',
      'usuario_nome',
      'orgao_subrogado_nome',
      'unidade_subrogada_nome',
      'data_inicio_vigencia',
      'data_fim_vigencia'
    ].includes(c.field)
);
const contractColumns = [
  ...commonColumns,
  column('tipo_contrato_nome', 'Tipo de contrato', 'text', { visible: true, domain: 'tipos_contrato' }),
  column('fornecedor_nome', 'Fornecedor', 'text', { visible: true, domain: 'fornecedores' }),
  column('fornecedor_ni', 'CPF/CNPJ do fornecedor', 'text', { mask: 'cpf-cnpj' }),
  column('valor_global', 'Valor global', 'decimal', {
    visible: true,
    native_range: ['valor_global_min', 'valor_global_max']
  }),
  column('data_assinatura', 'Assinatura', 'date', {
    visible: true,
    native_range: ['data_assinatura_inicio', 'data_assinatura_fim']
  }),
  column('data_inicio_vigencia', 'Início da vigência', 'date', {
    visible: true,
    native_range: ['data_inicio_vigencia_inicio', 'data_inicio_vigencia_fim']
  }),
  column('data_fim_vigencia', 'Fim da vigência', 'date', {
    native_range: ['data_fim_vigencia_inicio', 'data_fim_vigencia_fim']
  }),
  column('possui_nfe', 'Possui nota fiscal', 'boolean')
];
const ataColumns = [
  ...commonColumns,
  column('modalidade_nome', 'Modalidade', 'text', { visible: true, domain: 'modalidades' }),
  column('data_assinatura', 'Assinatura', 'date', {
    visible: true,
    native_range: ['data_assinatura_inicio', 'data_assinatura_fim']
  }),
  column('data_inicio_vigencia', 'Início da vigência', 'date', {
    visible: true,
    native_range: ['data_inicio_vigencia_inicio', 'data_inicio_vigencia_fim']
  }),
  column('data_fim_vigencia', 'Fim da vigência', 'date', {
    visible: true,
    native_range: ['data_fim_vigencia_inicio', 'data_fim_vigencia_fim']
  }),
  column('cancelado', 'Cancelada', 'boolean', { visible: true, domain: 'situacao_ata' }),
  column('permite_adesao', 'Permite adesão', 'boolean', { visible: true })
];
const pcaColumns = [
  column('titulo', 'Plano', 'text', { visible: true, width: 160, domain: 'anos' }),
  column('ano', 'Exercício', 'text', { domain: 'anos' }),
  column('orgao_nome', 'Órgão', 'text', { visible: true, width: 360, domain: 'orgaos' }),
  column('orgao_cnpj', 'CNPJ do órgão', 'text', { visible: true, width: 195, mask: 'cnpj' }),
  column('valor_global', 'Valor planejado (busca)', 'decimal', { visible: true, width: 220 }),
  column('data_atualizacao_pncp', 'Atualização', 'date', {
    visible: true,
    width: 155,
    native_order: { asc: 'data', desc: '-data' }
  }),
  column('data_publicacao_pncp', 'Publicação', 'date', { visible: true, width: 145 }),
  ...columns.filter(c =>
    ['id', 'tipo_documento', 'orgao_entidade_esfera_id', 'orgao_entidade_poder_id', 'url_pncp'].includes(c.field)
  )
];
const irpColumns = [
  ...commonColumns.filter(c => !['link_sistema_origem', 'url_pncp'].includes(c.field)),
  column('prazo_manifestacao_interesse', 'Prazo de manifestação', 'datetime', {
    visible: true,
    width: 250,
    native_range: ['data_fim_vigencia_inicio', 'data_fim_vigencia_fim']
  }),
  column('tipo_item_irp', 'Tipo de item', 'text', { visible: true, width: 150 }),
  column('modalidade_nome', 'Modalidade', 'text', { visible: true, width: 195, domain: 'modalidades' }),
  column('tipo_nome', 'Instrumento convocatório', 'text', { domain: 'tipos' }),
  column('situacao_compra_nome_pncp', 'Situação', 'text', { domain: 'situacoes' }),
  column('permite_adesao', 'Permite adesão', 'boolean'),
  column('situacao_id', 'Código da situação', 'text', { domain: 'situacoes' }),
  column('aplicabilidade_margem_preferencia', 'Margem de preferência', 'boolean'),
  column('exigencia_conteudo_nacional', 'Exigência de conteúdo nacional', 'boolean'),
  column('cancelado', 'Cancelada', 'boolean'),
  column('url_pncp', 'Link PNCP')
];
const documentColumns = {
  irp: irpColumns,
  edital: columns,
  ata: ataColumns,
  contrato: contractColumns,
  pcaorgao: pcaColumns
};
export const columnsFor = type => documentColumns[type];
// Implementation availability and sampled live evidence are separate metadata.
export const documentaryEnabled = [
  'srp',
  'codigo_ibge',
  'tipos',
  'normativos_base',
  'amparos_legais',
  'fontes_orcamentarias',
  'fontes',
  'modos_disputa',
  'indicador_orcamento_sigiloso',
  'tem_ata_registro_preco',
  'tem_contrato_empenho',
  'tem_nfe_contrato',
  'exigencia_conteudo_nacional',
  'possui_emenda_parlamentar'
];
export const itemEnabled = [
  'criterios_julgamento',
  'categorias_leilao',
  'beneficios',
  'incentivo_produtivo_basico',
  'aplicabilidade_margem_preferencia_normal',
  'aplicabilidade_margem_preferencia_adicional'
];
const previouslyEnabled = [
  'ufs',
  'orgaos',
  'unidades',
  'municipios',
  'esferas',
  'poderes',
  'modalidades',
  'situacoes',
  'situacoes_item',
  'tipos_item',
  'anos',
  'data_publicacao_inicio',
  'data_publicacao_fim',
  'valor_total_estimado_min',
  'valor_total_estimado_max',
  'valor_total_homologado_min',
  'valor_total_homologado_max',
  ...documentaryEnabled,
  ...itemEnabled
];
// A configuração pública e o esquema devem rejeitar os mesmos nomes antes da publicação.
export function validatedFilterNames(value) {
  const names = value
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  for (const name of names)
    assert(
      argumentsList.some(a => a.name === name) && !reserved.includes(name),
      'INVALID_CONFIG',
      `Filtro validado desconhecido ou reservado: ${name}.`
    );
  return names;
}
export function filterCapabilities(config) {
  validatedFilterNames(config.PNCP_VALIDATED_FILTERS);
  return buildFilterCapabilities();
}
function buildFilterCapabilities() {
  return argumentsList.map(a => {
    const isReserved = reserved.includes(a.name);
    const type = ['tipos_item', 'tipos_margens_preferencia'].includes(a.name)
      ? 'enum'
      : a.format.includes('lista')
        ? 'list'
        : a.format.includes('booleano')
          ? 'boolean'
          : a.format === 'data'
            ? 'date'
            : a.format.includes('decimal')
              ? 'decimal'
              : a.format.includes('inteiro')
                ? 'integer'
                : 'text';
    const documents =
      a.context === 'Geral'
        ? ['edital', 'contrato', 'ata', 'pcaorgao', 'irp']
        : ['E', 'C', 'A', 'P', 'I']
            .filter(k => a.context.split(' ').includes(k))
            .map(k => ({ E: 'edital', C: 'contrato', A: 'ata', P: 'pcaorgao', I: 'irp' })[k]);
    const enabled = isReserved || a.context === 'Geral' || /\b[ECA]\b/.test(a.context);
    const domain = ['list', 'enum'].includes(type) ? domainAliases[a.name] || a.name : null;
    return {
      ...a,
      type,
      cardinality: type === 'list' ? 'multiple' : 'single',
      documents,
      reserved: isReserved,
      domain,
      domain_source: domain
        ? catalogDomains[a.name]
          ? 'catalog'
          : referenceDomains[a.name]
            ? 'reference'
            : 'search'
        : null,
      domain_kind: domain
        ? partialDomains.includes(domain) || partialDomains.includes(a.name)
          ? 'suggest'
          : closedDomains.includes(a.name)
            ? 'closed'
            : 'options'
        : null,
      state: enabled ? 'enabled' : 'unsupported_document',
      reason: enabled ? null : 'Tipo documental ainda não implementado.'
    };
  });
}
export function capabilities(config) {
  const additional = validatedFilterNames(config.PNCP_VALIDATED_FILTERS);
  return buildFilterCapabilities().map(capability => {
    const name = capability.name;
    return {
      ...capability,
      ...filterPresentation(name, capability.documents),
      validation_status:
        documentaryEnabled.includes(name) ||
        itemEnabled.includes(name) ||
        ['tipos_item', 'situacoes_item'].includes(name)
          ? 'sampled_live'
          : additional.includes(name)
            ? 'operator_declared'
            : 'integration_tested',
      evidence:
        documentaryEnabled.includes(name) || itemEnabled.includes(name)
          ? 'live_api:2026-10-06; docs/consultas-pncp.md'
          : ['tipos_item', 'situacoes_item'].includes(name)
            ? 'live_api:2026-10-05; docs/consultas-pncp.md'
            : previouslyEnabled.includes(name) || capability.reserved
              ? 'supplied_reference:2.0.0'
              : 'portal_bundle:buildCurrentQueryParams; automated_integration_tests; docs/consultas-pncp.md'
    };
  });
}
export function schema(config) {
  return {
    source: 'pncp',
    api_version: '2.0',
    live: true,
    document_types: Object.entries(documentNames).map(([id, names]) => ({
      id,
      name: names.label,
      ...names,
      enabled: true
    })),
    columns,
    columns_by_document: documentColumns,
    capabilities: capabilities(config),
    statuses: documentStatuses.edital,
    statuses_by_document: documentStatuses,
    orders: documentOrders.edital,
    orders_by_document: documentOrders,
    order_labels: orderLabels,
    limits: {
      page_sizes: [10, 25, 50, 100],
      default_page_size: config.PNCP_PAGE_SIZE,
      search_window: 10000,
      export_documents: config.PNCP_MAX_EXPORT_DOCUMENTS,
      max_q_length: MAX_QUERY_TEXT
    }
  };
}
