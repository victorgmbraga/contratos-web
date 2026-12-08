import { AppError } from '../src/errors.js';
import { browserSettings } from '../src/browser/client.js';
import { delay } from '../src/operation.js';
import { PncpClient } from '../src/pncp-core.js';
import { QueryService } from '../src/query-core.js';
import { compareDecimal, validDate } from '../src/validation.js';

const unavailableCodes = new Set(['PNCP_UNAVAILABLE', 'PNCP_TIMEOUT', 'PNCP_TRANSPORT_ERROR', 'OPERATION_TIMEOUT']);
const probeTimeoutSeconds = 15;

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
  const samples =
    type === 'ata'
      ? [
          { size: 100 },
          { size: 100, status: 'vigente', q: 'material de expediente' },
          { size: 100, status: 'vigente', q: 'medicamento' }
        ]
      : [{ size: 10 }];
  const counts = [];
  for (const sample of samples) {
    const { data } = await call('execute', { query: { document_type: type, order, ...sample } });
    const values = data.map(row => row.valor_total_estimado).filter(value => value != null);
    const scope = sample.q ? ` (vigentes, “${sample.q}”)` : '';
    const detail = `${values.length} de ${data.length} registros com valor estimado${scope}`;
    let descending = false;
    for (let i = 1; i < values.length; i++) {
      const comparison = compareDecimal(values[i - 1], values[i]);
      expect(comparison >= 0, `${order}${scope}: ${values[i - 1]} veio antes de ${values[i]}`);
      if (comparison > 0) descending = true;
    }
    if (descending) return `${order}: ${detail}, em ordem decrescente`;
    counts.push(detail);
  }
  throw new AppError('INCONCLUSIVE_SAMPLE', `${order}: ${counts.join(' | ')}, sem dois valores distintos.`);
}

async function probePncp(url, { signal, fetcher = fetch, origin }) {
  signal.throwIfAborted();
  let response;
  try {
    response = await fetcher(url, {
      signal,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
      headers: { Accept: 'application/json', ...(origin && { Origin: origin }) }
    });
  } catch (error) {
    throw new AppError('PNCP_UNAVAILABLE', `Falha de transporte na sondagem (${error.cause?.code ?? error.name}).`);
  }
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel().catch(() => {});
    throw new AppError('PNCP_UNAVAILABLE', `PNCP retornou HTTP ${response.status} na sondagem.`);
  }
  return response;
}

export async function probePncpStatus(url, { signal }) {
  const response = await probePncp(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(probeTimeoutSeconds * 1000)])
  });
  await response.body?.cancel().catch(() => {});
  return response.status;
}

export async function checkCors(run, { signal, fetcher }) {
  const origin = 'https://contratos-web.net.br';
  const config = browserSettings({ PNCP_MAX_RETRIES: 0, PNCP_READ_TIMEOUT_SECONDS: probeTimeoutSeconds });
  let detail;
  const client = new PncpClient(config, {
    fetcher: async (url, { signal: requestSignal }) => {
      const response = await probePncp(url, { signal: requestSignal, fetcher, origin });
      const allowed = response.headers.get('Access-Control-Allow-Origin');
      const validOrigin = allowed === '*' || allowed === origin;
      if (!validOrigin || !response.ok) {
        await response.body?.cancel().catch(() => {});
        const message = validOrigin
          ? `${new URL(url).pathname} com Origin ${origin}`
          : `Access-Control-Allow-Origin ${allowed === null ? 'ausente' : `inválido (${allowed})`} para ${origin}`;
        throw new AppError('INVALID_UPSTREAM', `HTTP ${response.status}: ${message}`, 502);
      }
      detail = `HTTP ${response.status}, Access-Control-Allow-Origin ${allowed}`;
      return response;
    }
  });
  await run(new QueryService(config, client), signal);
  return detail;
}

export function checkFilterDomains({ filters }) {
  const missing = ['modalidades', 'situacoes', 'ufs', 'item_tipos', 'item_situacoes'].filter(
    name => !filters[name]?.length
  );
  expect(!missing.length, `listas vazias ou ausentes: ${missing.join(', ')}`);
}

export function checkDocumentDetail({ fields, objeto }) {
  const filled = fields.filter(field => field.value !== null && field.value !== undefined && field.value !== '');
  expect(filled.length >= 10, `detalhes com só ${filled.length} campos preenchidos`);
  expect(objeto, 'detalhes sem objeto');
  return `${filled.length} campos preenchidos`;
}

export function checkFilterSample({ data, total }, base, filters) {
  expect(total > 0 && total < base, `${fmt(total)} de ${fmt(base)}: o filtro não restringiu`);
  const { ufs, srp, data_publicacao_inicio: since, valor_total_estimado_min: minimum } = filters;
  if (ufs || srp !== undefined || since || minimum !== undefined)
    expect(data.length > 0, 'PNCP informou resultados do filtro sem devolver a amostra.');
  for (const row of data) {
    if (ufs) expect(ufs.includes(row.uf), `UF esperada ${ufs.join(', ')}; recebida ${row.uf ?? 'ausente'}.`);
    if (srp !== undefined) expect(row.srp === srp, `SRP esperado ${srp}; recebido ${row.srp ?? 'ausente'}.`);
    if (since) {
      const publication = row.data_publicacao_pncp;
      const date = publication?.slice(0, 10);
      expect(
        validDate(date) && !Number.isNaN(Date.parse(publication)) && date >= since,
        `Publicação a partir de ${since}; recebida ${publication ?? 'ausente'}.`
      );
    }
    if (minimum !== undefined) {
      const value = row.valor_total_estimado;
      expect(
        value != null && compareDecimal(value, minimum) >= 0,
        `Valor estimado mínimo ${minimum}; recebido ${value ?? 'ausente'}.`
      );
    }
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
