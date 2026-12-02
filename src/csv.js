import { assert } from './errors.js';

function startsWithFormula(text) {
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x200b || code === 0xfeff || /\s/u.test(text[i])) i++;
    else break;
  }
  return i < text.length && '=+-@＝＋－＠'.includes(text[i]);
}
function cell(value, type) {
  let text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const decimal = type === 'decimal' && /^-?\d+(?:\.\d+)?$/.test(text);
  if (!decimal && startsWithFormula(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

export function csvWriter(columns, limit) {
  const encoder = new TextEncoder(),
    chunks = [];
  let bytes = 0;
  function append(text) {
    const chunk = encoder.encode(text);
    assert(
      bytes + chunk.byteLength <= limit,
      'EXPORT_BYTES_LIMIT',
      'Limite do buffer CSV excedido. Delimite a pesquisa.',
      422
    );
    bytes += chunk.byteLength;
    chunks.push(chunk);
  }
  append('\ufeff' + columns.map(c => cell(c.field)).join(',') + '\r\n');
  return {
    chunks,
    get bytes() {
      return bytes;
    },
    append(documents) {
      append(documents.map(doc => columns.map(c => cell(doc[c.field], c.type)).join(',') + '\r\n').join(''));
    }
  };
}
