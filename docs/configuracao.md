# Configuração, rede e limites

Os padrões estão em [`src/settings.js`](../src/settings.js), e [`src/browser/client.js`](../src/browser/client.js) valida as opções públicas e as bases permitidas do PNCP.

## Configuração pública

Edite [`public/browser-config.json`](../public/browser-config.json) antes de `npm run build`, ou o `browser-config.json` publicado, e recarregue a aplicação. `{}` aplica os padrões. Somente as chaves das tabelas abaixo são permitidas. Números e booleanos devem usar seus tipos JSON; `PNCP_VALIDATED_FILTERS` é uma string.

```json
{
  "PNCP_PAGE_SIZE": 50,
  "PNCP_MAX_EXPORT_DOCUMENTS": 10000
}
```

O arquivo inteiro é público. Chaves desconhecidas são rejeitadas; credenciais e variáveis do processo não entram no bundle. O Vite não carrega arquivos `.env` neste projeto. As bases do navegador devem ser exatamente as bases públicas padrão do PNCP.

Cada aba da aplicação possui um Worker, um cliente e uma fila compartilhada entre pesquisa, detalhes e CSV. Concorrência e ritmo são **por aba**, sem coordenação com outras abas ou dispositivos. Operações além do limite aguardam numa fila FIFO do Worker e podem ser canceladas antes de iniciar; só uma fila com mais de quatro vezes o limite devolve `CONCURRENCY_LIMIT`, com possibilidade de repetir. Os números de status dos erros são da aplicação; `details.upstream_status` só existe quando houve resposta HTTP legível da fonte.

O navegador usa `GET`, `mode: cors`, `credentials: omit`, `cache: no-store`, `redirect: error` e somente `Accept: application/json`. Ele não segue redirecionamentos; o navegador controla o estabelecimento da conexão. CORS, TLS e offline podem resultar em `PNCP_TRANSPORT_ERROR` sem HTTP conhecido. `Retry-After` só é considerado quando CORS permite ler esse cabeçalho; caso contrário, a espera local limitada permanece. O prazo absoluto também é conferido após retomar atividade.

O cache de opções da interface é independente do cache HTTP: usa `localStorage` com validade fixa de 4 horas, definida em `src/browser/filter-options-cache.js`, sem chave de configuração pública. O Worker mantém em memória, por aba, as respostas de domínio que já buscou, reutilizando-as por até quatro horas. As listas persistidas pela interface também podem ser lidas do IndexedDB quando o armazenamento local não comporta as opções.

## Endereço e fonte

| Chave | Padrão | Uso |
| --- | --- | --- |
| `PNCP_SEARCH_BASE_URL` | `https://pncp.gov.br/api/search` | Base para pesquisa, filtros e sugestões |
| `PNCP_DETAIL_BASE_URL` | `https://pncp.gov.br/api/pncp/v1` | Base para atas/contratos, itens, arquivos, catálogos e demais listagens dos detalhes |
| `PNCP_CONSULTATION_BASE_URL` | `https://pncp.gov.br/api/consulta/v1` | Base para os campos documentais de editais, usados nos links diretos de detalhes |
| `PNCP_VALIDATED_FILTERS` | `""` | Nomes de filtros cuja validação externa é declarada pelo operador, separados por vírgula |

As bases devem ser as URLs públicas padrão do PNCP. Não são aceitos hosts alternativos, credenciais, query string ou fragmento.

Para mudar a porta ou o endereço do servidor de desenvolvimento Vite, use seus argumentos. Essas opções não alteram a configuração do navegador:

```sh
npm run dev -- --host 127.0.0.1 --port 8100
```

O build e o servidor de desenvolvimento usam `public/browser-config.json`.

## Tempos e concorrência

| Chave | Padrão | Efeito |
| --- | --- | --- |
| `PNCP_IRP_HISTORY_TIMEOUT_SECONDS` | `90` | Tempo máximo por requisição de histórico da IRP, incluindo a contagem. O limite da operação continua valendo. |
| `PNCP_READ_TIMEOUT_SECONDS` | `30` | Timeout da requisição à fonte, incluindo a leitura |
| `PNCP_OPERATION_TIMEOUT_SECONDS` | `120` | Prazo total da operação a partir da vaga no Worker, incluindo a fila de chamadas ao PNCP e as tentativas |
| `PNCP_FULL_EXPORT_TIMEOUT_SECONDS` | `900` | Prazo da exportação completa em JSON, da busca inicial à geração do arquivo |
| `PNCP_MAX_RETRIES` | `2` | Novas tentativas após a chamada inicial; `0` desativa novas tentativas |
| `PNCP_MAX_CONCURRENT_REQUESTS` | `2` | Chamadas simultâneas à fonte por Worker |
| `PNCP_REQUESTS_PER_SECOND` | `2` | Ritmo de início de chamadas por Worker |
| `PNCP_MAX_CONCURRENT_OPERATIONS` | `4` | Operações simultâneas; excedentes aguardam na fila (até quatro vezes este valor) e, além disso, recebem `CONCURRENCY_LIMIT` |

O cliente tenta novamente erros de transporte e respostas HTTP 429, 502, 503 e 504 dentro do orçamento de tentativas e tempo. Aplica espera crescente e considera `Retry-After` da fonte. Uma chamada cancelada antes de começar não reserva um intervalo futuro. A espera entre tentativas ocorre após liberar a vaga de concorrência. HTTP 429 adia também as chamadas que já aguardavam o limitador, respeitando o prazo de cada operação.

## Paginação e orçamento

| Chave | Padrão | Efeito |
| --- | --- | --- |
| `PNCP_PAGE_SIZE` | `50` | Tamanho padrão de consulta do serviço; aceita 10, 25, 50 ou 100 |
| `PNCP_EXPORT_PAGE_SIZE` | `100` | Tamanho das páginas da coleta completa para CSV; aceita 10, 25, 50 ou 100 |
| `PNCP_MAX_DETAIL_ITEMS` | `20000` | Limite dos itens de contratação, das listagens de atas/contratos e dos arquivos de termos recebidos por operação; o total disponível nas páginas não consome esse limite. Listas sem paginação são contabilizadas antes do recorte local |
| `PNCP_MAX_EXPORT_DOCUMENTS` | `10000` | Total máximo aceito para exportar; não pode superar 10.000 |
| `PNCP_MAX_EXPORT_BYTES` | `52428800` (50 MiB) | Limite do CSV montado em memória |
| `PNCP_MAX_FULL_EXPORT_BYTES` | `52428800` (50 MiB) | Teto aplicado separadamente à soma dos bytes lidos das respostas do PNCP e ao JSON final, incluindo cabeçalho e documentos |
| `PNCP_MAX_FULL_EXPORT_REQUESTS` | `1500` | Chamadas ao PNCP por exportação completa em JSON, incluindo busca, seções e tentativas |
| `PNCP_MAX_OPERATION_BYTES` | `104857600` (100 MiB) | Soma dos bytes lidos das respostas da fonte na operação |
| `PNCP_MAX_REQUESTS_PER_OPERATION` | `1000` | Orçamento de chamadas, incluindo domínios e tentativas |

A interface usa 100 documentos por página na busca (`TABLE_PAGE_SIZE`) e dez registros por página em todas as listagens de detalhes (`DETAIL_PAGE_SIZE`), incluindo os itens. `TABLE_PAGE_SIZE` fica em `public/app.js` e `DETAIL_PAGE_SIZE` em `public/details-panel.js`; alterar `PNCP_PAGE_SIZE` não muda os tamanhos visuais. `PNCP_EXPORT_PAGE_SIZE` controla apenas a coleta completa para CSV. A opção **Página atual** preserva o número e o tamanho da página exibida. A janela de busca é fixa em 10.000 documentos.

Os limites numéricos exigem valores de pelo menos 1, exceto `PNCP_MAX_RETRIES`, que aceita zero; exceto ritmo de requisições, todos os valores numéricos exigem inteiros. O navegador administra sua própria memória. Dimensione a memória total com margem para buffers, respostas e arquivos de exportação.

## Metadados de validação dos filtros

O método `schema` publica 84 filtros habilitados: 72 de editais, 24 de atas e 31 de contratos. `PNCP_VALIDATED_FILTERS` é opcional e altera apenas a classificação de validação para `operator_declared` nos filtros sem classificação `sampled_live`. Essa declaração não altera a disponibilidade nem a compatibilidade documental e não comprova o efeito do filtro no PNCP. A aplicação rejeita nomes desconhecidos ou reservados ao carregar a configuração. Os comandos `npm run build` e `npm run build:html` também interrompem a compilação se houver um nome inválido.

As capacidades publicam tipo, cardinalidade, contexto, provedor de domínio e classificação de validação. Domínios fechados exigem pertencimento ao catálogo antes da pesquisa e do CSV; listas parciais usam sugestões. Países preservam IDs como `BRA`, e reservas/remanescentes usam a enumeração de referência. Consulte os [filtros disponíveis](consultas-pncp.md#filtros-disponíveis) e os procedimentos de [validação do PNCP](validacao.md#diagnóstico-do-pncp).

## Rede e implantação

Instalar dependências requer acesso ao registro npm. Cada navegador precisa de acesso HTTPS ao PNCP e respostas com CORS válido. A hospedagem serve módulos, Worker e configuração com MIME correto; consulte [Hospedagem estática](hospedagem-estatica.md). Node.js não é necessário no destino publicado.

Na exportação, os padrões de 100 registros por página e duas chamadas por segundo exigem cerca de 50 segundos para iniciar as 100 buscas de uma coleta de 10.000 documentos, além de domínios e tentativas. A coleta mantém até duas páginas adiantadas (limitadas por `PNCP_MAX_CONCURRENT_REQUESTS`), de modo que a latência de cada resposta não se soma ao tempo total enquanto ficar abaixo do intervalo do ritmo. O prazo de 120 segundos pode encerrar uma coleta lenta. Refine os critérios ou ajuste os limites conforme a rede e o dispositivo. O CSV é codificado em lotes, limitado a 50 MiB por padrão e transferido como buffers.
