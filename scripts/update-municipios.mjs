// Atualiza public/municipios-ibge.json a partir da relação de municípios do IBGE
// redistribuída por kelvins/municipios-brasileiros (licença MIT), com os nomes atuais da API de
// localidades do IBGE (municípios renomeados, como São Luiz do Anauá, ficam desatualizados na origem).
//   node scripts/update-municipios.mjs [municipios.json estados.json localidades.json]
// Sem argumentos, baixa os três arquivos das fontes.
import { readFile, writeFile } from 'node:fs/promises';

const source = 'https://raw.githubusercontent.com/kelvins/municipios-brasileiros/main/json/';
const localities = 'https://servicodados.ibge.gov.br/api/v1/localidades/municipios?view=nivelado';
if (process.argv.length !== 2 && process.argv.length !== 5)
  throw new Error('Informe os três arquivos (municipios.json, estados.json e localidades.json) ou nenhum.');
async function load(name, path) {
  if (path) return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  const response = await fetch(name.startsWith('https:') ? name : source + name, {
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error(`Falha ao baixar ${name}: HTTP ${response.status}`);
  return JSON.parse((await response.text()).replace(/^\uFEFF/, ''));
}
const [municipalities, states, current] = await Promise.all([
  load('municipios.json', process.argv[2]),
  load('estados.json', process.argv[3]),
  load(localities, process.argv[4])
]);
if (!Array.isArray(states) || !Array.isArray(municipalities) || !Array.isArray(current))
  throw new Error('Arquivos de entrada devem conter listas JSON.');
const names = new Map(current.map(m => [String(m?.['municipio-id'] ?? ''), m?.['municipio-nome']]));
// A UF sai dos dois primeiros dígitos do código IBGE (public/municipality-catalog.js).
const ufs = {};
for (const state of states) {
  const code = String(state?.codigo_uf ?? ''),
    uf = typeof state?.uf === 'string' ? state.uf.trim() : '';
  if (!/^\d{2}$/.test(code) || !/^[A-Z]{2}$/.test(uf) || Object.hasOwn(ufs, code))
    throw new Error(`Estado inválido: ${code} (${uf})`);
  ufs[code] = uf;
}
if (Object.keys(ufs).length !== 27) throw new Error(`Esperava 27 UFs, encontrei ${Object.keys(ufs).length}.`);
const rows = municipalities
  .map(m => ({
    id: String(m?.codigo_ibge ?? ''),
    name: (n => (typeof n === 'string' ? n.trim() : ''))(names.get(String(m?.codigo_ibge ?? ''))),
    capital: m?.capital === 1 || m?.capital === true
  }))
  .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
if (rows.length <= 5000) throw new Error(`Quantidade inesperada de municípios: ${rows.length}.`);
for (const { id, name } of rows)
  if (!/^\d{7}$/.test(id) || !name || /^\d/.test(name) || !ufs[id.slice(0, 2)])
    throw new Error(`Município inválido: ${id}`);
if (new Set(rows.map(({ id }) => id)).size !== rows.length) throw new Error('Códigos IBGE repetidos.');
if (names.size !== rows.length) throw new Error('As relações de municípios têm tamanhos diferentes.');
await writeFile(
  new URL('../public/municipios-ibge.json', import.meta.url),
  JSON.stringify({
    fonte: 'IBGE (nomes da API de localidades), via kelvins/municipios-brasileiros (MIT)',
    ufs,
    capitais: rows.filter(row => row.capital).map(row => row.id),
    municipios: rows.map(row => row.id + row.name)
  }) + '\n'
);
console.log(`${rows.length} municípios gravados.`);
