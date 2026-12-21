import { isCnpj } from '../src/cnpj.js';
import { validDate } from '../src/validation.js';

// Formatação compartilhada dos valores projetados do PNCP.
// Situação da Contratação: PNCP, Manual de Integração, tabela de domínio 7.13.
const purchaseStatusClasses = new Map([
  ['divulgada no pncp', 'status-cell--divulgada'],
  ['revogada', 'status-cell--revogada'],
  ['anulada', 'status-cell--anulada'],
  ['suspensa', 'status-cell--suspensa']
]);
const integerFormatter = new Intl.NumberFormat('pt-BR'),
  timeFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' });
const fmtInt = value => integerFormatter.format(value);
const ISO_TS = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|([+-])(\d{2}):?(\d{2}))?$/i;
const ISO_TS_PREFIX = /^\d{4}-\d{2}-\d{2}[T ]/i;
function parseIsoTimestamp(value) {
  const match = typeof value === 'string' && ISO_TS.exec(value);
  if (!match) return null;
  const [, day, hour, minute, second, zone, , offsetHour, offsetMinute] = match;
  if (
    !validDate(day) ||
    +hour > 23 ||
    +minute > 59 ||
    (second && +second > 59) ||
    (offsetHour && (+offsetHour > 23 || +offsetMinute > 59))
  )
    return null;
  return { day, hour, minute, zone };
}
const time = value => {
  if (!value) return '—';
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return date(text);
  if (ISO_TS_PREFIX.test(text) && !parseIsoTimestamp(text)) return text;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? text : timeFormatter.format(parsed);
};
// Prazos mantêm o horário publicado pelo PNCP, inclusive quando há fuso explícito.
const brasiliaTime = value => {
  const parts = parseIsoTimestamp(value);
  if (!parts) return typeof value === 'string' && ISO_TS_PREFIX.test(value) ? value : time(value);
  const zone = parts.zone?.toUpperCase();
  return `${parts.day.split('-').reverse().join('/')} ${parts.hour}:${parts.minute} (${zone === 'Z' ? 'UTC' : parts.zone || 'horário de Brasília'})`;
};
const date = value => {
  if (!value) return '—';
  const text = String(value);
  const day = validDate(text) ? text : parseIsoTimestamp(text)?.day;
  return day ? day.split('-').reverse().join('/') : value;
};
function quantity(value) {
  if (value === null || value === undefined) return '—';
  const match = String(value).match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return String(value);
  const fraction = (match[3] || '').replace(/0+$/, '');
  return `${match[1]}${match[2].replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${fraction ? ',' + fraction : ''}`;
}
function money(value) {
  if (value === null || value === undefined) return '—';
  const match = String(value).match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return String(value);
  return `${match[1]}R$ ${match[2].replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${(match[3] || '').padEnd(2, '0')}`;
}
export function deadlineSoon(value, now = Date.now()) {
  if (typeof value !== 'string') return false;
  const stamp = validDate(value) ? value + 'T23:59:59-03:00' : parseIsoTimestamp(value);
  if (!stamp) return false;
  const end = Date.parse(typeof stamp === 'string' ? stamp : stamp.zone ? value : value + '-03:00');
  return end >= now && end - now <= 7 * 86400000;
}
// Cells render source text as text and nodes; the table only appends them.
export function createCellRenderer(el) {
  return function renderCell(value, column, row = null) {
    const node = el(
      'span',
      value === null || value === undefined
        ? '—'
        : column.type === 'date'
          ? date(value)
          : column.type === 'datetime'
            ? brasiliaTime(value)
            : column.type === 'decimal'
              ? money(value)
              : column.type === 'boolean'
                ? value
                  ? 'Sim'
                  : 'Não'
                : column.mask === 'cnpj'
                  ? formatCnpj(value)
                  : column.mask === 'cpf-cnpj'
                    ? formatCpfCnpj(value)
                    : String(value)
    );
    if (
      !row?.cancelado &&
      ['prazo_manifestacao_interesse', 'data_fim_vigencia'].includes(column.field) &&
      deadlineSoon(value)
    )
      node.className = 'deadline-soon';
    if (column.field === 'objeto_compra') {
      node.className = 'object-text';
      node.title = value ?? '';
    }
    if (column.type === 'decimal') node.className = 'money-cell';
    if (column.field === 'situacao_compra_nome_pncp') {
      const label = String(value ?? '')
        .normalize('NFC')
        .trim()
        .replace(/\s+/g, ' ');
      node.className = `status-cell ${purchaseStatusClasses.get(label.toLocaleLowerCase('pt-BR')) || 'status-cell--unknown'}`;
      if (!label) node.textContent = '—';
      node.title = label || 'Situação não informada';
    }
    return node;
  };
}
const unmaskDocument = value => String(value).replace(/[./-]/g, '');
export function formatCnpj(value) {
  if (value === null || value === undefined) return value;
  const text = String(value);
  // "CNPJ - nome" mantém o nome e mascara somente o identificador.
  const joined = text.match(/^(.*?)(\s+-\s+[\s\S]*)$/);
  if (joined) return formatCnpj(joined[1]) + joined[2];
  const id = unmaskDocument(text);
  return isCnpj(id) ? id.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5') : text;
}
export function formatCpf(value) {
  if (value === null || value === undefined) return value;
  const digits = unmaskDocument(value);
  return /^\d{11}$/.test(digits) ? digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : String(value);
}
export function formatCpfCnpj(value) {
  if (value === null || value === undefined) return value;
  const digits = unmaskDocument(value);
  if (isCnpj(digits)) return formatCnpj(digits);
  if (/^\d{11}$/.test(digits)) return formatCpf(digits);
  return String(value);
}
// Valor de um filtro simples como o usuário o lê nos critérios ativos (datas e números no padrão brasileiro).
export function filterValueText(capability, value) {
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  const text = String(value);
  if (capability?.type === 'date') return date(text);
  if (capability?.type === 'decimal') {
    if (/percentual/.test(capability.name)) return `${quantity(text)}%`;
    return /valor/.test(capability.name) ? money(text) : quantity(text);
  }
  if (capability?.type === 'integer' && /^-?\d+$/.test(text)) return fmtInt(Number(text));
  return text;
}
export { fmtInt, time, date, brasiliaTime, quantity, money };
