import { assert, checkKeys } from './errors.js';
import { isPlainObject, scalarText, validDocumentIdentity } from './adapter.js';
import { filterCapabilities, documentStatuses, documentOrders, MAX_QUERY_TEXT } from './schema.js';

function everyItem(list, check) {
  for (let i = 0; i < list.length; i++) if (!Object.hasOwn(list, i) || !check(list[i])) return false;
  return true;
}
export function validateDocumentType(type) {
  assert(
    Object.hasOwn(documentStatuses, type),
    'DOCUMENT_TYPE_UNAVAILABLE',
    'Escolha edital, ata, contrato, PCA ou IRP.',
    409
  );
  return type;
}
export function validateDomains(type, normatives, field, config) {
  validateDocumentType(type);
  assert(
    !field ||
      filterCapabilities(config).some(c => !c.reserved && c.name === field && c.domain && c.documents.includes(type)),
    'INVALID_DOMAIN_FIELD',
    'Campo de domínio não disponível para o tipo documental.'
  );
  assert(
    normatives == null ||
      (Array.isArray(normatives) &&
        normatives.length > 0 &&
        normatives.length <= 100 &&
        everyItem(normatives, n => typeof n === 'string' && n.length <= 256 && /^\d+$/.test(n))),
    'INVALID_DOMAIN',
    'Normativos devem ser IDs separados por pipe.'
  );
}
export function validateSuggest(type, field, text, size, config) {
  validateDocumentType(type);
  assert(
    filterCapabilities(config).some(
      c =>
        !c.reserved &&
        c.name === field &&
        c.state === 'enabled' &&
        c.domain_kind === 'suggest' &&
        c.documents.includes(type)
    ),
    'INVALID_SUGGEST_FIELD',
    'Campo de sugestão não habilitado para o tipo documental.'
  );
  assert(
    typeof text === 'string' &&
      text.length >= 3 &&
      text.length <= 128 &&
      Number.isSafeInteger(size) &&
      size >= 1 &&
      size <= 20,
    'INVALID_SUGGEST',
    'Sugestões exigem 3–128 caracteres e tamanho de 1–20.'
  );
}
export function validateDocument(document, allowed = Object.keys(documentStatuses)) {
  const type = allowed.length === 1 && allowed[0] === 'edital' ? (document?.type ?? 'edital') : document?.type;
  assert(
    isPlainObject(document) && allowed.includes(type) && validDocumentIdentity(document, type),
    'INVALID_DOCUMENT_IDENTITY',
    'Identificadores do documento inválidos.'
  );
}
export function validateDetailPage(page, size) {
  assert(
    Number.isSafeInteger(page) && page > 0 && [10, 25, 50, 100].includes(size),
    'INVALID_PAGINATION',
    'Paginação de detalhes inválida.'
  );
}
export function itemNumberKey(value) {
  const text = scalarText(value)?.replace(/^0+/, '');
  return /^\d+$/.test(text ?? '') ? text : null;
}
export function queryableItemNumber(value) {
  const number = Number(itemNumberKey(value));
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

export const validDate = s =>
  typeof s === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
export const validDecimal = s => typeof s === 'string' && /^\d+(?:\.\d+)?$/.test(s) && s.length <= 100;
export function compareDecimal(a, b) {
  const parts = s => {
    const rawNeg = s.startsWith('-');
    const [rawI, f = ''] = (rawNeg ? s.slice(1) : s).split('.');
    const i = rawI.replace(/^0+(?=\d)/, '');
    const neg = rawNeg && !(i === '0' && /^0*$/.test(f));
    return { neg, i, f };
  };
  const x = parts(a),
    y = parts(b);
  if (x.neg !== y.neg) return x.neg ? -1 : 1;
  const l = Math.max(x.f.length, y.f.length);
  const out =
    x.i.length === y.i.length
      ? (x.i + x.f.padEnd(l, '0')).localeCompare(y.i + y.f.padEnd(l, '0'), 'en')
      : x.i.length - y.i.length;
  return x.neg ? -Math.sign(out) : Math.sign(out);
}
function validateFiltersForCapabilities(filters, caps, documentType = 'edital') {
  assert(isPlainObject(filters), 'INVALID_TYPE', 'pncp_filters deve ser um objeto.');
  const map = Object.assign(Object.create(null), Object.fromEntries(caps.map(c => [c.name, c])));
  for (const name of Object.keys(filters))
    assert(!map[name]?.reserved, 'RESERVED_PARAMETER', `${name} é reservado ao adaptador.`);
  checkKeys(
    filters,
    caps.filter(c => !c.reserved).map(c => c.name),
    'pncp_filters'
  );
  const out = {};
  for (const [name, value] of Object.entries(filters)) {
    const cap = map[name];
    assert(
      cap.documents.includes(documentType),
      'DOCUMENT_FILTER_UNAVAILABLE',
      `Filtro ${name} não está disponível para ${documentType}.`,
      409,
      { field: name, document_type: documentType }
    );
    assert(cap.state === 'enabled', 'CAPABILITY_UNAVAILABLE', `Filtro ${name} não está implementado.`, 409, {
      field: name,
      reason: cap.reason
    });
    if (cap.type === 'list') {
      assert(
        Array.isArray(value) &&
          value.length >= 1 &&
          value.length <= 100 &&
          everyItem(
            value,
            v =>
              typeof v === 'string' &&
              v.length > 0 &&
              v.length <= 256 &&
              !v.includes('|') &&
              !/[\u0000-\u001f]/u.test(v)
          ),
        'INVALID_TYPE',
        `${name} exige lista de strings, sem pipe.`
      );
      if (name === 'ufs')
        assert(
          value.every(v =>
            [
              'AC',
              'AL',
              'AP',
              'AM',
              'BA',
              'CE',
              'DF',
              'ES',
              'GO',
              'MA',
              'MT',
              'MS',
              'MG',
              'PA',
              'PB',
              'PR',
              'PE',
              'PI',
              'RJ',
              'RN',
              'RS',
              'RO',
              'RR',
              'SC',
              'SP',
              'SE',
              'TO'
            ].includes(v)
          ),
          'INVALID_DOMAIN',
          'UF inválida.'
        );
      if (name === 'esferas')
        assert(
          value.every(v => ['F', 'E', 'M', 'D', 'N'].includes(v)),
          'INVALID_DOMAIN',
          'Esfera inválida.'
        );
      if (name === 'poderes')
        assert(
          value.every(v => ['E', 'L', 'J', 'N'].includes(v)),
          'INVALID_DOMAIN',
          'Poder inválido.'
        );
      if (name === 'paises_fornecedor')
        assert(
          value.every(v => /^[A-Z]{3}$/.test(v)),
          'INVALID_DOMAIN',
          'Países exigem IDs do catálogo PNCP, como BRA; não use códigos BCB.'
        );
      else if (!['ufs', 'esferas', 'poderes', 'anos', 'unidades_medida', 'partes_envolvidas'].includes(name))
        assert(
          value.every(v => /^\d+$/.test(v)),
          'INVALID_DOMAIN',
          `${name} exige IDs do domínio, não nomes ou códigos administrativos.`
        );
    } else if (cap.type === 'enum') {
      assert(
        typeof value === 'string' && (name === 'tipos_item' ? ['S', 'M'].includes(value) : /^\d+$/.test(value)),
        'INVALID_DOMAIN',
        `${name} exige uma única opção do domínio.`
      );
    } else if (cap.type === 'boolean') assert(typeof value === 'boolean', 'INVALID_TYPE', `${name} exige booleano.`);
    else if (cap.type === 'date')
      assert(validDate(value), 'INVALID_DATE', `${name} exige data real AAAA-MM-DD.`, 400, { field: name });
    else if (cap.type === 'decimal')
      assert(validDecimal(value), 'INVALID_DECIMAL', `${name} exige decimal como string com ponto.`);
    else if (cap.type === 'integer')
      assert(Number.isSafeInteger(value) && value >= 0, 'INVALID_TYPE', `${name} exige inteiro não negativo.`);
    else
      assert(
        typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('|'),
        'INVALID_TYPE',
        `${name} exige string única.`,
        400,
        { field: name }
      );
    if (name === 'codigo_ibge')
      assert(/^\d{7}$/.test(value), 'INVALID_DOMAIN', 'codigo_ibge exige sete dígitos.', 400, { field: name });
    if (name.startsWith('resultado_percentual_desconto_'))
      assert(
        compareDecimal(value, '100') <= 0,
        'INVALID_DOMAIN',
        'Percentual de desconto deve estar entre 0 e 100, sem o símbolo %.',
        400,
        { field: name }
      );
    out[name] = value;
  }
  for (const key of Object.keys(out)) {
    const pair = key.endsWith('_inicio')
      ? key.slice(0, -7) + '_fim'
      : key.endsWith('_min')
        ? key.slice(0, -4) + '_max'
        : null;
    if (pair && out[pair] !== undefined)
      assert(
        map[key].type === 'decimal' ? compareDecimal(out[key], out[pair]) <= 0 : out[key] <= out[pair],
        'INVERTED_RANGE',
        `Intervalo invertido: ${key} / ${pair}.`,
        400,
        { field: key, end_field: pair }
      );
  }
  return out;
}
export function validateFilters(filters, config, documentType = 'edital') {
  return validateFiltersForCapabilities(filters, filterCapabilities(config), documentType);
}
function validateQueryWith(input, caps, statuses, orders, maxQueryText, defaultSize) {
  checkKeys(input, ['api_version', 'document_type', 'q', 'status', 'pncp_filters', 'order', 'page', 'size'], 'query');
  const q = {
    api_version: '2.0',
    document_type: 'edital',
    q: '',
    status: 'todos',
    pncp_filters: {},
    order: '-data',
    page: 1,
    size: defaultSize,
    ...input
  };
  assert(q.api_version === '2.0', 'INCOMPATIBLE_VERSION', 'Use api_version 2.0.');
  assert(
    typeof q.document_type === 'string' && Object.hasOwn(statuses, q.document_type),
    'DOCUMENT_TYPE_UNAVAILABLE',
    'Escolha editais (edital), atas (ata), contratos (contrato), planos (pcaorgao) ou intenções (irp).',
    409
  );
  assert(
    typeof q.q === 'string' && q.q.length <= maxQueryText,
    'INVALID_QUERY_TEXT',
    `A busca textual permite até ${maxQueryText.toLocaleString('pt-BR')} caracteres.`
  );
  assert(
    statuses[q.document_type].includes(q.status),
    'INVALID_STATUS',
    'Status temporal inválido para o tipo documental.'
  );
  assert(
    orders[q.document_type].includes(q.order),
    'INVALID_ORDER',
    'Ordenação não disponível para o tipo documental.'
  );
  assert(Number.isSafeInteger(q.page) && q.page > 0, 'INVALID_PAGE', 'page deve ser inteiro positivo.');
  assert([10, 25, 50, 100].includes(q.size), 'INVALID_SIZE', 'size deve ser 10, 25, 50 ou 100.');
  q.pncp_filters = validateFiltersForCapabilities(q.pncp_filters, caps, q.document_type);
  assert(q.page * q.size <= 10000, 'PAGE_OUT_OF_RANGE', 'Página além da janela de 10000 documentos.', 422, {
    last_page: Math.floor(10000 / q.size)
  });
  return q;
}
export function validateQueryForSchema(input, schema, defaultSize = schema.limits.default_page_size) {
  return validateQueryWith(
    input,
    schema.capabilities,
    schema.statuses_by_document,
    schema.orders_by_document,
    schema.limits.max_q_length,
    defaultSize
  );
}
export function validateQuery(input, config) {
  return validateQueryWith(
    input,
    filterCapabilities(config),
    documentStatuses,
    documentOrders,
    MAX_QUERY_TEXT,
    config.PNCP_PAGE_SIZE
  );
}
