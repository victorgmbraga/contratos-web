import { setTimeout as delay } from 'node:timers/promises';

const unavailableCodes = new Set(['PNCP_UNAVAILABLE', 'PNCP_TIMEOUT', 'PNCP_TRANSPORT_ERROR', 'OPERATION_TIMEOUT']);

export async function retryCheck(check, wait = delay) {
  let outcome;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return { status: 'ok', detail: (await check()) || '' };
    } catch (error) {
      const sourceChanged = error.code === 'SOURCE_CHANGED',
        httpStatus = error.details?.upstream_status;
      const unavailable =
        !sourceChanged && (unavailableCodes.has(error.code) || httpStatus === 429 || httpStatus >= 500);
      outcome = {
        status: unavailable ? 'indisponível' : 'falhou',
        detail: error.code ? `${error.code}: ${error.message}` : error.message
      };
      if (!sourceChanged && !unavailable) break;
      if (attempt < 3) await wait(attempt * 20000);
    }
  }
  return outcome;
}

export const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
export const fmt = value => Number(value).toLocaleString('pt-BR');

export async function checkTemporalStatus(total, baseTotals) {
  baseTotals.edital ??= await total('edital');
  baseTotals.contrato ??= await total('contrato');
  const edital = await total('edital', '', {}, { status: 'recebendo_proposta' });
  expect(edital > 0 && edital < baseTotals.edital, `recebendo propostas: ${fmt(edital)}`);
  const contrato = await total('contrato', '', {}, { status: 'vigente' });
  expect(contrato > 0 && contrato < baseTotals.contrato, `vigentes: ${fmt(contrato)}`);
  return `recebendo propostas ${fmt(edital)}; contratos vigentes ${fmt(contrato)}`;
}
