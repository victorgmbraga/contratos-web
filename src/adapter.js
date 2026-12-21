import { isCnpj } from './cnpj.js';
import { isExactJsonNumber } from './exact-json.js';
import { assert, fail } from './errors.js';

export const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !isExactJsonNumber(value);
export const scalarText = value =>
  value === null || value === undefined
    ? null
    : isExactJsonNumber(value)
      ? value.toString()
      : typeof value === 'string' || typeof value === 'number'
        ? String(value)
        : null;
function plainLeaf(item) {
  if (!isExactJsonNumber(item)) return item;
  const text = item.toString();
  return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : text;
}
export function plain(value, leaf = plainLeaf) {
  const root = leaf(value);
  if (root === null || typeof root !== 'object') return root;
  const output = Array.isArray(root) ? [] : {},
    pending = [[root, output]];
  const seen = new WeakMap([[root, output]]);
  while (pending.length) {
    const [source, target] = pending.pop();
    for (const [key, item] of Object.entries(source)) {
      let normalized = leaf(item);
      if (normalized !== null && typeof normalized === 'object') {
        const previous = seen.get(normalized);
        if (previous) normalized = previous;
        else {
          const child = Array.isArray(normalized) ? [] : {};
          seen.set(normalized, child);
          pending.push([normalized, child]);
          normalized = child;
        }
      }
      Object.defineProperty(target, key, { value: normalized, enumerable: true, writable: true, configurable: true });
    }
  }
  return output;
}
/** Com orçamento sigiloso, o PNCP informa 0 no lugar do valor estimado; zero ali não é um valor real. */
export function secretZero(secret, value) {
  if (secret !== true) return false;
  const match = scalarText(value)?.match(/^-?0+(?:\.0+)?(?:[eE]([+-]?\d+))?$/);
  return Boolean(match && (!match[1] || Math.abs(Number(match[1])) <= 1000));
}
export function decimalText(value) {
  if (value !== null && value !== undefined && scalarText(value) === null)
    fail('INVALID_UPSTREAM', 'Campo monetário com tipo incompatível no PNCP.', 502);
  const s = scalarText(value);
  if (s === null) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return s;
  const match = s.match(/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/);
  if (!match || Math.abs(Number(match[4])) > 1000) fail('INVALID_UPSTREAM', 'Valor monetário inválido no PNCP.', 502);
  const digits = match[2] + (match[3] || '');
  const at = match[2].length + Number(match[4]);
  if (at <= 0) return match[1] + '0.' + '0'.repeat(-at) + digits;
  const intPart = (at >= digits.length ? digits + '0'.repeat(at - digits.length) : digits.slice(0, at)).replace(
    /^0+(?=\d)/,
    ''
  );
  return match[1] + (at >= digits.length ? intPart : `${intPart}.${digits.slice(at)}`);
}
export function safeLink(value, portal = false) {
  if (typeof value !== 'string' || !value) return portal ? 'https://pncp.gov.br/app' : null;
  try {
    let url;
    if (portal && /^\/(?:app\/)?(?:compras|editais|atas|contratos|irp|pca)\//.test(value)) {
      url = new URL(value.startsWith('/app/') ? value : '/app' + value, 'https://pncp.gov.br');
      if (!/^\/app\/(?:compras|editais|atas|contratos|irp|pca)\//.test(url.pathname)) return 'https://pncp.gov.br/app';
    } else url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      (portal && url.origin !== 'https://pncp.gov.br')
    )
      return portal ? 'https://pncp.gov.br/app' : null;
    // The search index uses /compras; the public portal opens purchases at /app/editais.
    if (portal)
      url.pathname = url.pathname
        .replace(/^\/(?:app\/)?compras\//, '/app/editais/')
        .replace(/^\/(editais|atas|contratos|irp|pca)\//, '/app/$1/');
    return url.href;
  } catch {
    return portal ? 'https://pncp.gov.br/app' : null;
  }
}
/** @param {unknown} value @returns {string | null} */
export function safeFileLink(value) {
  const link = safeLink(value);
  if (!link) return null;
  const url = new URL(link);
  // PNCP can leak an internal server port into file URLs. Its public downloads
  // use the default port; other hosts and links outside file listings keep theirs.
  if (url.hostname === 'pncp.gov.br' && url.port) url.port = '';
  return url.href;
}
export function itemSituation(item) {
  // The live read endpoint uses situacaoCompraItem; the manual uses ...Id.
  const fields = ['situacaoCompraItem', 'situacaoCompraItemId'];
  const values = fields.map(field => {
    const value = item[field];
    assert(
      value == null || scalarText(value) !== null,
      'INVALID_UPSTREAM',
      `Campo ${field} com tipo incompatível no PNCP.`,
      502,
      { field }
    );
    return scalarText(value);
  });
  assert(
    !values[0] || !values[1] || values[0] === values[1],
    'INVALID_UPSTREAM',
    'Situações conflitantes nos campos de situação do item PNCP.',
    502,
    { fields }
  );
  return values[0] || values[1] || null;
}
export const irpItemType = value => (value === 'M' ? 'Material' : value === 'S' ? 'Serviço' : value);
export function identity(raw) {
  const type = scalarText(raw.document_type);
  const control = scalarText(raw.numero_controle_pncp);
  const id = scalarText(raw.id);
  return type && (control || id) ? `${type}:${control || id}` : null;
}
export const unpadSequence = value => value.replace(/^0+(?=\d)/, '');
export function controlDocument(control) {
  const match = scalarText(control)?.match(/^([A-Z0-9]{12}\d{2})-([123])-(\d+)\/(\d{4})(?:-(\d+))?$/);
  if (!match) return null;
  const [, cnpj, kind, sequence, ano, ataSequence] = match;
  const sequencial = unpadSequence(sequence);
  if (sequencial === '0') return null;
  if (ataSequence) {
    const ata = unpadSequence(ataSequence);
    if (kind !== '1' || ata === '0') return null;
    return { type: 'ata', cnpj, ano, sequencial: ata, sequencial_compra: sequencial };
  }
  return { type: kind === '3' ? 'irp' : kind === '2' ? 'contrato' : 'edital', cnpj, ano, sequencial };
}
const portalPath = type =>
  type === 'irp' ? 'irp' : type === 'ata' ? 'atas' : type === 'contrato' ? 'contratos' : 'editais';
const positive = value => typeof value === 'string' && value.length <= 256 && /^0*[1-9]\d*$/.test(value);
const year = value => typeof value === 'string' && /^\d{4}$/.test(value);
const differsSequence = (value, expected) => {
  const sequence = value?.replace(/^0+/, '');
  return /^\d+$/.test(sequence || '') && sequence !== expected;
};
export function documentPortalLink({ type, cnpj, ano, sequencial = undefined, sequencial_compra = null }) {
  if (type === 'pcaorgao') return `https://pncp.gov.br/app/pca/${cnpj}/${ano}`;
  return `https://pncp.gov.br/app/${portalPath(type)}/${cnpj}/${ano}/${type === 'ata' ? `${unpadSequence(sequencial_compra)}/` : ''}${unpadSequence(sequencial)}`;
}
export function validDocumentIdentity(document, type = document.type) {
  const { cnpj, ano, sequencial, sequencial_compra } = document;
  if (type === 'pcaorgao') return isCnpj(cnpj) && year(ano) && (sequencial === undefined || positive(sequencial));
  return (
    ['edital', 'ata', 'contrato', 'irp'].includes(type) &&
    isCnpj(cnpj) &&
    year(ano) &&
    positive(sequencial) &&
    (type !== 'ata' || positive(sequencial_compra))
  );
}
const conflictingIdentity = Symbol('conflicting document identity');

function indexedDocumentIdentity(raw, url) {
  const type = raw.document_type,
    ata = type === 'ata',
    sequencial_compra = ata ? scalarText(raw.numero_sequencial_compra_ata) : null;
  const purchase = {
    cnpj: scalarText(raw.orgao_cnpj),
    ano: scalarText(raw.ano),
    sequencial: scalarText(raw.numero_sequencial)
  };
  if (type === 'pcaorgao') {
    const plan = { type, cnpj: purchase.cnpj, ano: purchase.ano };
    if (!validDocumentIdentity(plan)) return null;
    const route = url.split(/[?#]/)[0].replace(/\/+$/, '');
    return route === 'https://pncp.gov.br/app' || route === documentPortalLink(plan) ? plan : conflictingIdentity;
  }
  const document = ata ? { type, ...purchase, sequencial_compra } : { type, ...purchase };
  const control = controlDocument(raw.numero_controle_pncp);
  const route = url.match(
    /^(https:\/\/pncp\.gov\.br\/app\/(?:editais|atas|contratos|irp)\/[A-Z0-9]{12}\d{2}\/\d{4})((?:\/\d+){1,2})\/?(?=[?#]|$)/
  );
  const controlUrl = control && documentPortalLink(control);
  const routeUrl = route && route[1] + route[2].replace(/\/0+(?=\d)/g, '/');
  if (controlUrl && routeUrl && controlUrl !== routeUrl) return conflictingIdentity;
  const indexed = controlUrl ?? routeUrl;
  if (indexed) {
    const [kind, cnpj, ano, first, second] = indexed.split('/').slice(4);
    // O ano indexado da ata pode diferir do ano da compra usado na rota.
    if (ata && year(document.ano)) document.ano = ano;
    if (
      kind !== portalPath(type) ||
      ata !== Boolean(second) ||
      (isCnpj(document.cnpj) && document.cnpj !== cnpj) ||
      (year(document.ano) && document.ano !== ano) ||
      differsSequence(document.sequencial, second ?? first) ||
      differsSequence(sequencial_compra, first)
    )
      return conflictingIdentity;
  }
  return validDocumentIdentity(document) ? document : null;
}
export function documentIdentity(raw, url = safeLink(raw.item_url, true)) {
  const document = indexedDocumentIdentity(raw, url);
  if (document !== conflictingIdentity) return document;
  fail('INVALID_UPSTREAM', 'Identificadores conflitantes no índice do PNCP.', 502);
}
export const project = raw => projectRow(raw, documentIdentity, true);
export const projectCsvRow = raw => projectRow(raw, documentIdentity, false);
export const projectSearchRow = raw => projectRow(raw, indexedDocumentIdentity, true);

function projectRow(raw, identify, includeRaw) {
  const mapping = {
    id: 'id',
    tipo_documento: 'document_type',
    numero_controle_pncp: 'numero_controle_pncp',
    objeto_compra: 'description',
    titulo: 'title',
    orgao_cnpj: 'orgao_cnpj',
    orgao_id: 'orgao_id',
    unidade_id: 'unidade_id',
    orgao_nome: 'orgao_nome',
    unidade_orgao_nome_unidade: 'unidade_nome',
    unidade_orgao_codigo_unidade: 'unidade_codigo',
    orgao_entidade_esfera_id: 'esfera_id',
    orgao_entidade_poder_id: 'poder_id',
    uf: 'uf',
    municipio_nome: 'municipio_nome',
    modalidade_nome: 'modalidade_licitacao_nome',
    situacao_compra_nome_pncp: 'situacao_nome',
    data_publicacao_pncp: 'data_publicacao_pncp',
    data_atualizacao_pncp: 'data_atualizacao_pncp',
    // Em editais, a vigência indexada é o período de recebimento de propostas.
    data_inicio_vigencia: 'data_inicio_vigencia',
    data_fim_vigencia: 'data_fim_vigencia'
  };
  if (['ata', 'contrato'].includes(raw.document_type)) Object.assign(mapping, { data_assinatura: 'data_assinatura' });
  if (raw.document_type === 'irp')
    Object.assign(mapping, {
      prazo_manifestacao_interesse: 'prazo_manifestacao_interesse',
      tipo_item_irp: 'tipo_item_irp',
      situacao_id: 'situacao_id',
      tipo_nome: 'tipo_nome'
    });
  if (raw.document_type === 'contrato')
    Object.assign(mapping, {
      tipo_contrato_nome: 'tipo_contrato_nome',
      fornecedor_nome: 'fornecedor_nome',
      fornecedor_ni: 'fornecedor_ni'
    });
  const identifierFields = [
    'id',
    'numero_controle_pncp',
    'orgao_cnpj',
    'orgao_id',
    'unidade_id',
    'unidade_codigo',
    'situacao_id',
    'esfera_id',
    'poder_id',
    'fornecedor_ni'
  ];
  const result = Object.fromEntries(
    Object.entries(mapping).map(([key, origin]) => {
      const value = raw[origin];
      if (
        value !== undefined &&
        value !== null &&
        (identifierFields.includes(origin) ? scalarText(value) === null : typeof value !== 'string')
      )
        fail('INVALID_UPSTREAM', `Campo ${origin} com tipo incompatível no PNCP.`, 502);
      return [key, scalarText(value)];
    })
  );
  if (raw.tem_resultado !== undefined && raw.tem_resultado !== null && typeof raw.tem_resultado !== 'boolean')
    fail('INVALID_UPSTREAM', 'tem_resultado não é booleano no PNCP.', 502);
  const url = safeLink(raw.item_url, true),
    indexed = identify(raw, url),
    conflict = indexed === conflictingIdentity,
    document = conflict ? null : indexed;
  const estimated = decimalText(raw.valor_total_estimado);
  Object.assign(result, {
    valor_total_estimado: secretZero(raw.indicador_orcamento_sigiloso, estimated) ? null : estimated,
    valor_total_homologado: decimalText(raw.valor_total_homologado),
    tem_resultado: typeof raw.tem_resultado === 'boolean' ? raw.tem_resultado : null,
    link_sistema_origem: conflict ? null : safeLink(raw.link_sistema_origem),
    url_pncp: conflict
      ? null
      : url.replace(/\/+$/, '') === 'https://pncp.gov.br/app' && document
        ? documentPortalLink(document)
        : url,
    _identity: identity(raw),
    ...(conflict ? { _identity_conflict: true } : {}),
    _purchase:
      document?.type === 'edital' ? { cnpj: document.cnpj, ano: document.ano, sequencial: document.sequencial } : null,
    _document: document
  });
  // Somente editais consomem o registro bruto no painel; os demais tipos não o transportam.
  if (raw.document_type === 'edital') {
    if (includeRaw) result._raw = plain(raw);
    // Campos que o portal PNCP mostra em cada edital da listagem, disponíveis como colunas opcionais.
    const text = name => {
      const value = raw[name];
      if (value == null) return null;
      if (typeof value === 'string') return value;
      assert(
        Array.isArray(value) && value.every(item => typeof item === 'string'),
        'INVALID_UPSTREAM',
        `Campo ${name} com tipo incompatível no PNCP.`,
        502
      );
      return value.length ? value.join('; ') : null;
    };
    for (const name of [
      'amparo_legal_nome',
      'modo_disputa_nome',
      'fonte_orcamentaria_nome',
      'usuario_nome',
      'orgao_subrogado_nome',
      'unidade_subrogada_nome'
    ])
      result[name] = text(name);
    assert(raw.srp == null || typeof raw.srp === 'boolean', 'INVALID_UPSTREAM', 'srp não é booleano no PNCP.', 502);
    result.srp = raw.srp ?? null;
  }
  if (raw.document_type === 'pcaorgao') {
    result.ano = scalarText(raw.ano);
    result.titulo = result.ano ? `PCA ${result.ano}` : result.titulo;
    result.valor_global = decimalText(raw.valor_global);
    if (document) result._identity = `pcaorgao:${document.cnpj}/${document.ano}`;
  }
  if (raw.document_type === 'irp') {
    result.tipo_item_irp = irpItemType(result.tipo_item_irp);
    result.prazo_manifestacao_interesse ||= result.data_fim_vigencia;
  }
  if (['ata', 'irp'].includes(raw.document_type))
    for (const field of raw.document_type === 'irp'
      ? ['cancelado', 'permite_adesao', 'exigencia_conteudo_nacional', 'aplicabilidade_margem_preferencia']
      : ['cancelado', 'permite_adesao']) {
      assert(
        raw[field] == null || typeof raw[field] === 'boolean',
        'INVALID_UPSTREAM',
        `${field} não é booleano no PNCP.`,
        502
      );
      result[field] = raw[field] ?? null;
    }
  if (raw.document_type === 'contrato') {
    assert(
      raw.possui_nfe == null || typeof raw.possui_nfe === 'boolean',
      'INVALID_UPSTREAM',
      'possui_nfe não é booleano no PNCP.',
      502
    );
    Object.assign(result, { valor_global: decimalText(raw.valor_global), possui_nfe: raw.possui_nfe ?? null });
  }
  return result;
}
