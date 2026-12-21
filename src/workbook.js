import { zip } from './zip.js';
import { assert } from './errors.js';
import { columnsFor } from './schema.js';
import { delay } from './operation.js';

const encoder = new TextEncoder();
const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const xml = text =>
  text
    .replace(/_x[\da-f]{4}_/gi, t => '_x005F_' + t.slice(1))
    // eslint-disable-next-line no-control-regex -- caracteres proibidos no XML 1.0
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '�')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;');
function letter(index) {
  let result = '';
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
// Identificadores e textos (inclusive os que começam com "=") nunca viram fórmulas.
// Valores que excedem os 15 dígitos significativos do Excel ficam em texto.
function cell(ref, key, value, header = false) {
  if (value == null || value === '') return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  assert(
    text.length <= 32767,
    'XLSX_CELL_LIMIT',
    'Uma célula excede o limite do Excel. Use a exportação em JSON.',
    422
  );
  if (!header && typeof value === 'boolean') return '<c r="' + ref + '" t="b"><v>' + Number(value) + '</v></c>';
  if (
    !header &&
    key !== 'valor' &&
    /^(valor|quantidade|percentual|desconto)/i.test(key) &&
    /^-?\d+(\.\d+)?$/.test(text) &&
    text.replace(/\D/g, '').length <= 15
  )
    return '<c r="' + ref + '"><v>' + text + '</v></c>';
  return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xml(text) + '</t></is></c>';
}
const fields = list => Object.fromEntries((list ?? []).map(f => [f.field, f.value]));
function addDocument(sheets, entry, itemsOnly) {
  const { documento: d, identificacao: id, listagens: lists } = entry;
  const parent = {
    documentoPNCP: d.numero_controle_pncp || d.url_pncp || String(entry.indice),
    cnpjOrgao: d.orgao_cnpj,
    orgao: d.orgao_nome,
    exercicio: id?.ano
  };
  for (const warning of entry.erros) sheets.Avisos.push({ ...parent, ...warning });
  for (const unit of lists.unidades ?? []) {
    const plan = fields(unit.fields);
    for (const item of unit.itens ?? [])
      sheets.Itens.push({
        ...parent,
        sequencialPca: unit.sequencial,
        codigoUnidade: plan.codigoUnidade,
        unidade: plan.nomeUnidade,
        ...item
      });
  }
  for (const item of lists.itens ?? [])
    sheets.Itens.push({ ...parent, numeroItem: item.sequencial, ...fields(item.fields) });
  if (itemsOnly) return;
  const columns = columnsFor(entry.tipo_documento);
  sheets.Documentos.push({ ...parent, ...Object.fromEntries(columns.map(c => [c.field, d[c.field]])) });
  const details = (section, list) => {
    for (const f of list ?? []) sheets.Detalhes.push({ ...parent, secao: section, campo: f.title, valor: f.value });
  };
  details('Documento', entry.detalhes?.fields);
  for (const { resultados, ...item } of entry.itens ?? []) {
    sheets.Itens.push({ ...parent, ...item });
    for (const result of resultados ?? [])
      sheets.Resultados.push({ ...parent, numeroItem: item.numeroItem, ...result });
  }
  for (const file of entry.arquivos) sheets.Arquivos.push({ ...parent, ...file });
  for (const [section, records] of Object.entries(lists)) {
    if (['itens', 'arquivos'].includes(section)) continue;
    for (const { fields: list, detalhes, detalhe, ...record } of records) {
      delete record.itens;
      delete record.arquivos;
      sheets.Listagens.push({ ...parent, secao: section, ...record, ...fields(list) });
      details(section + '/' + record.sequencial, detalhes?.fields ?? detalhe);
    }
  }
}

export async function workbook(entries, itemsOnly, limit, signal) {
  const sheets = itemsOnly
    ? { Itens: [], Avisos: [] }
    : { Documentos: [], Itens: [], Resultados: [], Arquivos: [], Detalhes: [], Listagens: [], Avisos: [] };
  for (const entry of entries) addDocument(sheets, entry, itemsOnly);
  const files = {},
    names = Object.keys(sheets);
  let bytes = 0;
  const check = length => {
    bytes += length;
    assert(bytes <= limit, 'FULL_EXPORT_BYTES_LIMIT', 'Planilha muito grande. Delimite a pesquisa.', 422);
  };
  let links = '',
    tabs = '',
    types = '';
  for (const [index, name] of names.entries()) {
    const id = index + 1,
      path = 'worksheets/sheet' + id + '.xml',
      rows = sheets[name];
    tabs += '<sheet name="' + name + '" sheetId="' + id + '" r:id="r' + id + '"/>';
    links += '<Relationship Id="r' + id + '" Type="' + relNs + '/worksheet" Target="' + path + '"/>';
    types += '<Override PartName="/xl/' + path + '" ContentType="' + media + 'worksheet+xml"/>';
    const namesInRows = new Set();
    for (const row of rows) for (const key of Object.keys(row)) namesInRows.add(key);
    const keys = Array.from(namesInRows);
    if (!keys.length) keys.push('documentoPNCP');
    assert(
      rows.length < 1048576 && keys.length <= 16384,
      'XLSX_SHEET_LIMIT',
      'A planilha excede os limites do Excel.',
      422
    );
    const letters = keys.map((_, i) => letter(i));
    let body =
      '<worksheet xmlns="' +
      sheetNs +
      '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="' +
      keys.length +
      '" width="25" customWidth="1"/></cols><sheetData>';
    for (let i = 0; i <= rows.length; i++) {
      if (i % 256 === 0) await delay(0, signal);
      const line =
        '<row r="' +
        (i + 1) +
        '">' +
        keys.map((key, j) => cell(letters[j] + (i + 1), key, i ? rows[i - 1][key] : key, !i)).join('') +
        '</row>';
      check(encoder.encode(line).length);
      body += line;
    }
    files['xl/' + path] = encoder.encode(
      body + '</sheetData><autoFilter ref="A1:' + letters.at(-1) + (rows.length + 1) + '"/></worksheet>'
    );
  }
  const rel = items =>
    encoder.encode(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        items +
        '</Relationships>'
    );
  files['_rels/.rels'] = rel('<Relationship Id="r1" Type="' + relNs + '/officeDocument" Target="xl/workbook.xml"/>');
  files['xl/_rels/workbook.xml.rels'] = rel(links);
  files['xl/workbook.xml'] = encoder.encode(
    '<workbook xmlns="' + sheetNs + '" xmlns:r="' + relNs + '"><sheets>' + tabs + '</sheets></workbook>'
  );
  files['[Content_Types].xml'] = encoder.encode(
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      media +
      'sheet.main+xml"/>' +
      types +
      '</Types>'
  );
  signal.throwIfAborted();
  return zip(files, signal);
}
