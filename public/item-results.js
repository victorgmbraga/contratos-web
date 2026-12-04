import { isCnpj } from '../src/cnpj.js';
import { date, quantity, formatCnpj, fmtInt } from './format.js';

// Resultado homologado dos itens de edital, exibido à parte do valor estimado: são conceitos
// distintos (estimativa do órgão e valor adjudicado ao fornecedor) e nunca entram na mesma conta.

/** Preço em reais com ao menos duas casas, sem descartar as demais casas informadas pelo PNCP. */
export function price(value) {
  if (value === null || value === undefined) return '—';
  const match = String(value).match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return String(value);
  const fraction = (match[3] || '').replace(/0+$/, '').padEnd(2, '0');
  return `${match[1]}R$ ${match[2].replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${fraction}`;
}

// Escala inteira comum para dividir sem ponto flutuante nos valores (só o percentual é arredondado).
function scaled(value) {
  const match =
    typeof value === 'string' || typeof value === 'number' ? String(value).match(/^(\d+)(?:\.(\d+))?$/) : null;
  return match ? { digits: BigInt(match[1] + (match[2] || '')), scale: (match[2] || '').length } : null;
}
/** Comparação do valor unitário homologado com o estimado. */
export function differenceText(homologated, estimated) {
  const a = scaled(homologated),
    b = scaled(estimated);
  if (!a || !b || b.digits === 0n) return null;
  const scale = Math.max(a.scale, b.scale),
    x = a.digits * 10n ** BigInt(scale - a.scale),
    y = b.digits * 10n ** BigInt(scale - b.scale),
    difference = x - y;
  if (difference === 0n) return 'Igual ao estimado';
  const direction = difference < 0n ? 'abaixo' : 'acima',
    magnitude = difference < 0n ? -difference : difference;
  // Décimos de ponto percentual, arredondados para o mais próximo.
  const tenths = (magnitude * 2000n + y) / (2n * y);
  const value = tenths === 0n ? 'Menos de 0,1' : `${fmtInt(tenths / 10n)},${tenths % 10n}`;
  return `${value}% ${direction} do estimado`;
}

/** Fornecedor como exibido: CNPJ só de pessoa jurídica; o CPF de pessoa física não é mostrado. */
export function supplierText(result) {
  const name = result.fornecedor ?? 'Fornecedor não informado';
  if (result.tipo_pessoa === 'PJ' && isCnpj(result.fornecedor_ni)) {
    return `${name} · CNPJ ${formatCnpj(result.fornecedor_ni)}`;
  }
  if (result.tipo_pessoa === 'PF') return `${name} · Pessoa física`;
  return name;
}

/**
 * Lista dos resultados de um item.
 * @param {(tag: string, text?: string, className?: string) => HTMLElement} el
 * @param {any[]} results Resultados projetados pelo Worker.
 * @param {unknown} estimated Valor unitário estimado do item (texto decimal), quando divulgado.
 * @param {boolean} [byDiscount] Julgamento por maior desconto: o percentual aparece mesmo quando é zero.
 */
export function renderItemResults(el, results, estimated, byDiscount = false) {
  const list = el('ol', undefined, 'item-results-list');
  for (const result of results) {
    const entry = el('li', undefined, 'item-result');
    // O PNCP usa 0001-01-01 como data vazia: sem data real, só o motivo indica cancelamento.
    const cancelDate = /^0001-/.test(result.data_cancelamento ?? '') ? null : result.data_cancelamento,
      cancelled = cancelDate != null || result.motivo_cancelamento;
    entry.append(el('p', supplierText(result), 'item-result-supplier'));
    const notes = [
      result.situacao,
      result.porte && `Porte ${result.porte}`,
      results.length > 1 &&
        /^[1-9]\d*$/.test(result.ordem_classificacao_srp ?? '') &&
        `${result.ordem_classificacao_srp}º classificado`
    ].filter(Boolean);
    if (cancelled)
      notes.push(
        `Cancelado${cancelDate ? ` em ${date(cancelDate)}` : ''}${result.motivo_cancelamento ? `: ${result.motivo_cancelamento}` : ''}`
      );
    if (notes.length) entry.append(el('p', notes.join(' · '), 'item-meta'));
    // Em julgamento por maior desconto, o resultado traz o percentual e valores zerados: um preço
    // zero não é comparado com o estimado.
    const discount = result.percentual_desconto != null && (byDiscount || Number(result.percentual_desconto)),
      difference = Number(result.valor_unitario_homologado)
        ? differenceText(result.valor_unitario_homologado, estimated)
        : null;
    const values = el('dl', undefined, 'item-values item-result-values');
    for (const [label, value] of [
      ['Valor unitário homologado', price(result.valor_unitario_homologado)],
      ['Quantidade homologada', quantity(result.quantidade_homologada)],
      ['Valor total homologado', price(result.valor_total_homologado)],
      ['Data do resultado', result.data_resultado ? date(result.data_resultado) : '—'],
      ['Comparação com o estimado', difference ?? '—'],
      ...(discount ? [['Desconto homologado', `${quantity(result.percentual_desconto)}%`]] : []),
      ...(result.moeda_estrangeira
        ? // O PNCP informa a cotação: reais por uma unidade da moeda estrangeira.
          [[`Cotação de ${result.moeda_estrangeira} (R$)`, quantity(result.valor_nominal_moeda_estrangeira)]]
        : [])
    ]) {
      const field = el('div');
      field.append(el('dt', label), el('dd', value));
      values.append(field);
    }
    entry.append(values);
    list.append(entry);
  }
  return list;
}
