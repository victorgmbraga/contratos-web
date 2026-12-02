import { money, quantity } from './format.js';

// Campos decimais dos filtros usam vírgula. Valores e quantidades aceitam ponto de milhar.
// O rascunho e a API usam o decimal canônico com ponto (ex.: "1000.50").

/** @param {string} name @returns {'money' | 'percent' | 'quantity'} */
export function decimalKind(name) {
  if (/percentual/.test(name)) return 'percent';
  if (/valor/.test(name)) return 'money';
  return 'quantity';
}

const messages = {
  money: 'Informe um valor em reais, por exemplo R$ 1.000,50.',
  percent: 'Informe um percentual com vírgula para decimais, por exemplo 5,25%.',
  quantity: 'Informe uma quantidade com vírgula para decimais, por exemplo 1.500,5.'
};

/**
 * Converte o texto exibido no decimal canônico da API.
 * @param {'money' | 'percent' | 'quantity'} kind
 * @param {string} text
 * @returns {{ value: string | undefined, error?: string }}
 */
export function parseDecimalInput(kind, text) {
  let body = String(text ?? '').trim();
  if (!body) return { value: undefined };
  if (kind === 'money') body = body.replace(/^R\$\s*/, '');
  if (kind === 'percent') body = body.replace(/\s*%$/, '');
  if (/[-−()]/.test(body)) return { value: undefined, error: 'Informe um valor sem sinal negativo.' };
  const format = kind === 'percent' ? /^(\d+)(?:,(\d+))?$/ : /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d+))?$/;
  const match = format.exec(body);
  if (!match) return { value: undefined, error: messages[kind] };
  const integer = match[1].replace(/\./g, ''),
    fraction = match[2] ?? '';
  let value = fraction ? `${integer}.${fraction}` : integer;
  if (value.length > 100 && fraction) {
    const trimmed = fraction.replace(/0+$/, '');
    value = trimmed ? `${integer}.${trimmed}` : integer;
  }
  if (value.length > 100) return { value: undefined, error: 'Informe um número com até 100 caracteres.' };
  return { value };
}

/**
 * Exibe o decimal canônico da API no padrão brasileiro do campo.
 * @param {'money' | 'percent' | 'quantity'} kind
 * @param {string | number | null | undefined} value
 */
export function formatDecimalInput(kind, value) {
  if (value === null || value === undefined || value === '') return '';
  const text = String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) return text;
  if (kind === 'money') return money(text);
  if (kind === 'percent') return `${quantity(text).replaceAll('.', '')}%`;
  return quantity(text);
}
