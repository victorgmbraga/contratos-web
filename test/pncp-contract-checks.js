import { AppError } from '../src/errors.js';
import { delay } from '../src/operation.js';
import { compareDecimal } from '../src/validation.js';

const unavailableCodes = new Set(['PNCP_UNAVAILABLE', 'PNCP_TIMEOUT', 'PNCP_TRANSPORT_ERROR', 'OPERATION_TIMEOUT']);

export async function retryCheck(check, { signal, wait = delay } = {}) {
  let outcome;
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      signal?.throwIfAborted();
      try {
        const detail = (await check()) || '';
        signal?.throwIfAborted();
        return { status: 'ok', detail };
      } catch (error) {
        signal?.throwIfAborted();
        if (error.code === 'INCONCLUSIVE_SAMPLE') return { status: 'inconclusiva', detail: error.message };
        const sourceChanged = error.code === 'SOURCE_CHANGED',
          httpStatus = error.details?.upstream_status;
        const unavailable =
          !sourceChanged && (unavailableCodes.has(error.code) || httpStatus === 429 || httpStatus >= 500);
        outcome = {
          status: unavailable ? 'indisponível' : 'falhou',
          detail: error.code ? `${error.code}: ${error.message}` : error.message
        };
        if (!sourceChanged && !unavailable) break;
        if (attempt < 3) await wait(attempt * 20000, signal);
      }
    }
  } catch (error) {
    if (!signal?.aborted) throw error;
    return { status: 'inconclusiva', detail: signal.reason.message };
  }
  return outcome;
}

export async function runChecks(checks, runtime, signal, log = () => {}) {
  let closing;
  const stop = () => {
    closing = runtime.close();
  };
  const results = [];
  const counts = { ok: 0, falhou: 0, indisponível: 0, inconclusiva: 0, 'não executada': 0 };
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (const { name, run } of checks) {
      const start = performance.now();
      const outcome = signal.aborted
        ? { status: 'não executada', detail: signal.reason.message }
        : await retryCheck(run, { signal });
      const result = { name, ...outcome };
      counts[result.status]++;
      results.push(result);
      log(result, (performance.now() - start) / 1000);
    }
  } finally {
    signal.removeEventListener('abort', stop);
    await (closing ?? runtime.close());
  }
  const summary =
    `${counts.ok}/${results.length} verificações passaram; ${counts.falhou} falharam; ` +
    `${counts.indisponível} indisponíveis; ${counts.inconclusiva} inconclusivas; ` +
    `${counts['não executada']} não executadas.`;
  const report = [
    `Verificação do contrato com o PNCP em ${new Date().toISOString()}.`,
    '',
    summary,
    '',
    '| Verificação | Resultado | Detalhe |',
    '| --- | --- | --- |',
    ...results.map(({ name, status, detail }) => {
      const cell = detail.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
      return `| ${name} | ${status === 'falhou' ? '**falhou**' : status} | ${cell} |`;
    })
  ].join('\n');
  return { report, summary, exitCode: counts.falhou ? 1 : counts.ok === results.length ? 0 : 2 };
}

export const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
export const fmt = value => Number(value).toLocaleString('pt-BR');

export async function checkDescendingValue(call, type) {
  const order = type === 'edital' ? '-valor_total_estimado' : 'valor';
  const { data } = await call('execute', { query: { document_type: type, order, size: 10 } });
  const values = data.map(row => row.valor_total_estimado).filter(value => value != null);
  let descending = false;
  for (let i = 1; i < values.length; i++) {
    const comparison = compareDecimal(values[i - 1], values[i]);
    expect(comparison >= 0, `${order}: ${values[i - 1]} veio antes de ${values[i]}`);
    if (comparison > 0) descending = true;
  }
  const detail = `${values.length} de ${data.length} registros com valor estimado`;
  if (!descending) throw new AppError('INCONCLUSIVE_SAMPLE', `${order}: ${detail}, sem dois valores distintos.`);
  return `${order}: ${detail}, em ordem decrescente`;
}

export async function probePncp(url, { signal, fetcher = fetch, origin }) {
  let response;
  try {
    response = await fetcher(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
      headers: { Accept: 'application/json', ...(origin && { Origin: origin }) }
    });
  } catch (error) {
    signal.throwIfAborted();
    throw new AppError('PNCP_UNAVAILABLE', `Falha de transporte na sondagem (${error.cause?.code ?? error.name}).`);
  }
  await response.body?.cancel().catch(() => {});
  if (response.status === 429 || response.status >= 500)
    throw new AppError('PNCP_UNAVAILABLE', `PNCP retornou HTTP ${response.status} na sondagem.`);
  return response;
}

export async function checkCors(path, { signal, fetcher }) {
  const origin = 'https://contratos-web.net.br';
  const response = await probePncp(`https://pncp.gov.br${path}`, { signal, fetcher, origin });
  const allowed = response.headers.get('Access-Control-Allow-Origin');
  expect(
    allowed === '*' || allowed === origin,
    `HTTP ${response.status}: Access-Control-Allow-Origin ${allowed === null ? 'ausente' : `inválido (${allowed})`} para ${origin}`
  );
  expect(response.ok, `HTTP ${response.status} em ${path} com Origin ${origin}`);
  return `HTTP ${response.status}, Access-Control-Allow-Origin ${allowed}`;
}

export function checkFilterSample({ data, total }, base, filters) {
  expect(total > 0 && total < base, `${fmt(total)} de ${fmt(base)}: o filtro não restringiu`);
  if (filters.ufs) {
    expect(data.length > 0, 'PNCP informou resultados de UF sem devolver a amostra.');
    const divergent = data.find(row => !filters.ufs.includes(row.uf));
    expect(!divergent, `UF esperada ${filters.ufs.join(', ')}; recebida ${divergent?.uf ?? 'ausente'}.`);
  }
  return `${fmt(total)} de ${fmt(base)}`;
}

export async function checkTemporalStatus(total, baseTotals) {
  baseTotals.edital ??= await total('edital');
  baseTotals.contrato ??= await total('contrato');
  const edital = await total('edital', '', {}, { status: 'recebendo_proposta' });
  expect(edital > 0 && edital < baseTotals.edital, `recebendo propostas: ${fmt(edital)}`);
  const contrato = await total('contrato', '', {}, { status: 'vigente' });
  expect(contrato > 0 && contrato < baseTotals.contrato, `vigentes: ${fmt(contrato)}`);
  return `recebendo propostas ${fmt(edital)}; contratos vigentes ${fmt(contrato)}`;
}
