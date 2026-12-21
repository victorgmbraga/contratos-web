# Histórico de mudanças

As versões seguem o [versionamento semântico](https://semver.org/lang/pt-BR/). A versão fica em [`package.json`](package.json); o site publicado acompanha a `main`.

## 2.12.0

- Exporta até 100 documentos em Excel, com abas separadas para itens, resultados, links de arquivos e avisos. Em PCA e IRP, a opção de exportar apenas itens pula consultas desnecessárias. A geração ocorre no navegador, inclusive no HTML único.
- Mostra o ciclo da contratação, abre contratos vinculados dentro do painel e reconhece referências explícitas entre PCA e edital. A consulta ao plano do órgão por exercício aparece separada dos vínculos confirmados.
- Adiciona favoritos e comparação dos primeiros 100 resultados ao repetir buscas salvas. Mantém as últimas cinco comparações com mudanças e destaca prazos nos próximos sete dias.
- Reutiliza páginas já consultadas do histórico de IRP por até um minuto no painel. Acrescenta colunas opcionais de código da situação e margem de preferência.
- Separa o orçamento do módulo Excel, carregado sob demanda, e mantém o build sem dependências de produção.

- Adiciona a pesquisa de Intenções de Registro de Preços (IRP) com 16 filtros, prazo de manifestação e links diretos para detalhes, itens, arquivos e histórico. O CSV inclui o prazo e o tipo de item. O JSON completo inclui as listagens e os links de download.
- Adiciona os Planos de Contratações Anuais (PCA) à pesquisa, com filtros de ano, órgão, esfera e poder. Os detalhes mostram o consolidado, os valores por categoria e os itens de cada unidade. A tabela e o CSV mantêm o valor da busca e o painel avisa quando o consolidado difere. O JSON completo inclui as unidades e seus itens.
- Oculta **ID do critério de julgamento** (`criterio_julgamento_id`) nos detalhes quando o PNCP não informa o nome correspondente; **Critério de julgamento** continua exibido quando o nome vem preenchido.
- Alinha filtros, ordenação e ajuda de busca às atualizações recentes do PNCP: habilita os filtros de fim da vigência (`data_fim_vigencia_inicio/fim`) e o atalho da coluna **Fim da vigência** em contratos; restringe `permite_adesao` a atas e IRPs e `exigencia_conteudo_nacional` a editais e IRPs (onde a API do PNCP efetivamente indexa esses campos); remove de atas as ordenações `valor`/`-valor` retiradas do portal oficial; e atualiza **Onde a busca procura** para exibir os campos pesquisados pelo PNCP conforme o tipo selecionado (editais, atas ou contratos).
- A exportação completa reconfere a quantidade de arquivos e termos, assim como a de eventos de editais e atas, quando a última página está cheia. Se o histórico de um contrato terminar abaixo da contagem informada pelo PNCP, o JSON preserva os eventos recebidos e registra um aviso.
- Datas incompletas impedem a pesquisa até que o campo seja corrigido ou limpo. Ao repetir uma consulta pelo teclado em **Detalhes** ou nas abas de listagens, o foco permanece no painel.
- Os builds do site e do HTML único rejeitam filtros desconhecidos ou reservados em `PNCP_VALIDATED_FILTERS`. A consulta de itens sinaliza dados inválidos quando o PNCP fornece `temResultado` em formato incompatível.
- Atualiza as dependências de desenvolvimento: ESLint 10.17.0, Playwright 1.66.0, Prettier 3.10.3 e Vite 8.4.4 (com Rolldown 1.5.1).

## 2.11.0 — 2026-12-07

- Adiciona `npm run build:html` para gerar um HTML único que abre diretamente no navegador. O arquivo `contratos-web.html` é anexado às releases do GitHub.
- Reforça o núcleo PNCP, o foco de teclado e o catálogo de municípios: o zero de orçamento sigiloso também é reconhecido em notação científica (como `0e-4`) em detalhes indexados, detalhes nativos e itens, mantendo a rejeição de valores malformados; requisições de primeiro plano passam à frente da pré-carga em segundo plano também na fila de ritmo, com admissão síncrona ao envio para respeitar `Retry-After` e preservar o intervalo em falhas de orçamento; limpar um filtro pelo botão de limpeza devolve o foco ao controle do campo (ou ao seu bloco, se desabilitado); expandir detalhes de registros filhos de contrato (como empenhos) usa `aria-disabled` durante o carregamento para manter o foco no botão; e o carregamento do catálogo de municípios aplica prazo de 15 s na requisição e na leitura do corpo para liberar o fallback e novas tentativas.
- Amplia o orçamento de tamanho para 53 KiB no JavaScript da aplicação e 88 KiB no JavaScript total (gzip): o build já estava no teto (49,75 e 82,99 KiB), e cada correção pequena exigia compensar bytes. Worker e CSS mantêm os limites.
- Corrige dados exibidos e exportados: a ordenação **Mais recentes**/**Mais antigas** do PNCP segue a data de atualização do registro, então a ordenação pelo título da tabela passa de **Publicação** para **Atualização**; o zero que o PNCP informa no valor estimado de editais e itens com orçamento sigiloso (sem resultado) deixa de aparecer como valor na tabela, nos detalhes, na aba **Itens**, no CSV e na exportação completa; o resultado de item em moeda estrangeira passa a rotular a cotação em reais; eventos de empenho no histórico do contrato mostram o sequencial do empenho.
- Aprimora filtros, buscas salvas e foco de teclado: campos com sugestões (como **Órgão**) aceitam digitação enquanto a lista inicial carrega; o filtro de município usa só códigos IBGE, também nas sugestões de reserva e nos recentes; código IBGE, percentual de desconto, texto e data inválidos destacam o campo recusado; buscas salvas sem nome e com critérios diferentes recebem nome numerado em vez de substituir a anterior; o foco volta ao título ou ao menu após ordenar, a **Atualizar**/**Tentar novamente** ao fim da consulta, a **Pesquisar** ao cancelar e ao bloco do resultado de item ao repetir a consulta.
- Busca e CSV da página atual compartilham a conferência de página e total. Artefatos de falha dos testes de navegador recebem a tentativa no nome, e o teste de layout do cabeçalho espera o estilo do breakpoint, eliminando uma falha intermitente em 768 px.
- Reforça o diagnóstico, as buscas prontas e os workflows de CI: o diagnóstico passa a indexar sequenciais filhos por contrato e recurso e preserva o foco de teclado entre **Verificar acesso** e **Cancelar**; o carregamento de buscas prontas aplica prazo de 15 s (`AbortSignal.timeout`) para liberar nova tentativa em requisições presas; todas as GitHub Actions ficam fixadas por SHA de commit completo e o workflow semanal de contrato do PNCP dispensa `npm ci`/cache e desativa `persist-credentials` no checkout.
- Aprimora interface, filtros, tabela e acessibilidade: cancelar o redimensionamento de colunas antes de trocar o tipo documental impede a transferência de larguras entre layouts; retentativas de campos de opções como UF ignoram o cache parcial no cliente e no Worker; a recuperação do catálogo local de municípios limpa o estado de falha ao reabrir filtros; o fechamento de **Colunas** no mobile devolve o foco a **Mais ações** sem afetar **Filtros**; a exportação no desktop transfere o foco para **Cancelar** e o devolve a **Exportar** ou aos controles de busca quando superada; remover chips de filtro ou atualizar rótulos preserva o foco; o tooltip do limite de janela continua visível ao atravessar o espaço até ele e ao selecionar texto; cabeçalhos ordenáveis anunciam **Ordenar por** e expõem `aria-keyshortcuts`, além de remoções de redundâncias e tree-shaking de `pncp-arguments.json` no bundle da interface.
- Nos detalhes de editais, mostra os prazos de recebimento de propostas sem segundos e com a indicação **(horário de Brasília)**, inclusive em links diretos, que antes exibiam só a data. Mantém o ID do critério de julgamento quando o PNCP não informa o nome e oculta **Criado em**, que não tem significado documentado pela fonte.
- Usa a URL de pesquisa do PNCP sem barra final na aplicação e no diagnóstico.
- Aprimora o painel de detalhes, itens e formatação: resultados homologados de itens ocupam no máximo um slot do agendador, cedem prioridade para paginação/abas e pausam enquanto **Itens** está oculta; a página de itens normaliza decimais em notação científica sem falhar por campos vazios ou não escalares; a restauração pelo histórico mantém o foco na aba ativa ou num controle visível do diálogo; contratos listados numa ata conferem `numeroControlePncpAta`; sinalizadores indexados só projetam booleanos reais; datas/horários inválidos preservam o texto original e campos decimais de 100 dígitos com `,00` voltam a ser aceitos ao remover zeros redundantes.
- Reforça a validação e o núcleo PNCP: rejeita arrays esparsos e normativos acima de 256 caracteres na validação de consultas e domínios; preserva o primeiro snapshot vigente no cache de instrumentos de cobrança, purga entradas vencidas e limita o volume acumulado em bytes; aplica limite de profundidade JSON na leitura do PNCP; normaliza `item_url` terminando em `/app/` para o link canônico do documento; rejeita `sequencialResultado` malformado ou em branco; evita clonar `_raw` na exportação CSV (`projectCsvRow`) e valida a interface pelo `schema` do Worker (`validateQueryForSchema`), removendo a cópia duplicada do catálogo de argumentos do bundle principal.
- A exportação completa sempre consulta instrumentos de cobrança frescos no PNCP e reutiliza a própria cópia entre páginas. O carregamento travado da configuração do Worker é abortado e refeito após o timeout. O cache de opções de filtros remove trabalhos enfileirados sem leitores, cai para o IndexedDB quando o `localStorage` expira, respeita o cancelamento e `close()` durante aberturas travadas, limita entradas em memória (LRU), poda entradas vencidas no IndexedDB e protege a exclusão condicional contra concorrência entre abas e valores corrompidos (`BigInt`/ciclos). O cache de rótulos preserva a ordem de recência entre abas e o build dispensa o polyfill redundante de `modulepreload`.
- Resultados ativos com a data vazia do PNCP não aparecem mais como cancelados. Em julgamento por maior desconto, o desconto aparece mesmo quando é 0%, e um valor unitário zerado não é comparado com o estimado. Números de ata como `0311/2025-1` não repetem o ano no título. O diagnóstico consulta empenhos num contrato que os possui.
- O resultado homologado de itens julgados por maior desconto mostra o **Desconto homologado** e deixa de comparar o valor zerado com o estimado. Resultados cancelados sem data (o PNCP envia 01/01/0001) mostram só o cancelamento e o motivo.
- Os itens de editais mostram a unidade de medida junto da quantidade (ex.: **400 HORA**). O histórico de contratos identifica termos pelo número quando não há título, e atas vinculadas não repetem o ano já presente no número.
- Instrumentos de cobrança mostram o valor da NF-e como o PNCP o informa (texto já formatado, como `1.963,41`), sem falhar no painel nem na exportação completa. O histórico de contratos passa a mostrar o título de termos aditivos (`tituloDocumentoTermoContrato`).
- Valores de filtro que o PNCP repete com espaços diferentes (como `Quilograma`, `Quilograma ` e `Quilograma  ` em unidades de medida) aparecem como uma única opção, que seleciona todas as variantes; antes, as opções eram indistinguíveis e cada uma trazia só parte dos editais.
- Termos de contrato sem documentos mostram a lista de arquivos vazia, em vez de erro, no painel e na exportação completa: o PNCP responde 404 na lista e 0 na quantidade.
- A relação de municípios usa os nomes atuais da API de localidades do IBGE, corrigindo 32 nomes desatualizados, como **São Luiz do Anauá**, **Assú** e **Tabocão**. Abrir um filtro não espera mais a pré-carga das opções em segundo plano quando ela está lenta no PNCP.
- Contratos vinculados a uma ata voltam a mostrar o Controle PNCP, a unidade e o link, lidos de `numeroControle` e `unidadeExecutora`. Empenhos mostram o credor informado em `nomeCredorFornecedor`, e instrumentos de cobrança, o valor da NF-e em `valorNotaFiscal`. Teclas de acento isoladas não geram mais erro na busca por digitação dos seletores.
- O CSV também neutraliza textos iniciados por `＝`, `＋`, `－` ou `＠` (largura total), que algumas planilhas interpretam como fórmula. Na exportação completa, uma listagem cujo total informado excede o limite de registros é interrompida já na primeira página, sem consumir as requisições da exportação.
- Quando o índice do PNCP não traz o link do documento, o **Link PNCP** passa a apontar para o edital, a ata ou o contrato identificado, em vez da página inicial do portal. O orçamento de JavaScript total sobe de 82 para 83 KiB com gzip, já que o limite anterior não deixava folga.
- Habilita em atas filtros por partes envolvidas, cancelamento, fim da vigência, sistema de origem, normativo legal, amparo legal e modo de disputa. As colunas **Fim da vigência** e **Cancelada** ganham atalhos para os filtros.
- Atualiza axe-core para 4.14.1 e as dependências transitivas compatíveis. Remove a substituição de minimatch, já aceito na versão 11 pelo ESLint.

- Adiciona a **Exportação completa** ao menu Exportar: para consultas de até 100 documentos, gera um JSON estruturado por documento (detalhes, itens e resultados homologados, listagens das abas e registros filhos) com os links de download dos arquivos, respeitando o limite de requisições do PNCP.
- A exportação completa rejeita documentos duplicados, distingue arquivos de links disponíveis, gera o JSON em blocos e aplica limites à operação inteira. A coleta de itens de editais consulta o total no início e o reconfere no fim quando há várias páginas.
- Valida o número de cada item na exportação JSON, aplica o teto de bytes durante a leitura do PNCP e rejeita documentos duplicados ou sem identidade no CSV da página atual.
- Sinaliza mudanças no total de listagens paginadas no JSON e preserva buscas simultâneas quando a exportação que carregava o mesmo domínio atinge um limite.

- Oculta as barras de rolagem no layout mobile e preserva a rolagem do conteúdo.
- Move o botão **Mais** para junto de **Filtros** no cabeçalho mobile.

- Preserva entradas decimais negativas para correção, revela filtros inválidos e valida intervalos antes de aplicar a busca.
- Valida buscas antes de salvar e informa quando elas ficam disponíveis apenas na sessão.
- Oferece retorno à última página disponível quando uma página de resultados deixa de existir.
- Consulta o catálogo local de municípios mesmo quando a lista inicial do PNCP falha.
- Cancela páginas pendentes ao encerrar a exportação CSV e limita a quantidade de opções renderizadas nos filtros.
- Exclui a pasta de navegadores do lint e inclui avisos de auditoria das ferramentas de desenvolvimento no CI.
- Reforça validações e limites do núcleo PNCP: rejeição de `ExactJsonNumber` em objetos externos, teto de `Retry-After` (5 min), normalização de links `/app/...` e zeros à esquerda em notação científica, travessia iterativa de detalhes e campos extras sem vulnerabilidade a protótipos, limite `PNCP_MAX_DETAIL_ITEMS` nas listagens e exportação completa, neutralização de fórmulas CSV com prefixos invisíveis/de controle e teto de timeout de 32 bits.
- Corrige ciclo de vida do Web Worker, caches persistentes e Service Worker: configuração recarregável em caso de falha transitória, descarte consistente de filas e erros de aborto, timeout e recuperação de conexões do IndexedDB, prioridade de domínios em primeiro plano ao abrir filtros, validação de rótulos/recentes entre abas e cache do Service Worker restrito ao escopo com respostas `200` `basic`.
- Melhora interface, acessibilidade e teclado virtual: preserva popovers/seletores ao redimensionar apenas altura no mobile, evita fechamento acidental de diálogos por arraste, respeita `prefers-reduced-motion` nas animações de ícones, corrige o cabeçalho de detalhes no mobile, amplia indicadores de foco e alto contraste (`forced-colors`), separa folha de estilos enxuta para `pncp-diagnostic.html` (reduzindo o CSS total de 18,5 para 12,1 KiB gzip) e reforça a CSP (`form-action 'self'`) e `_headers`.
- Aprimora CI, testes e manutenção: protege execuções da `main` contra cancelamento concorrente, estabiliza o cache `apt-browser` pela revisão do Playwright, corrige detecção de quebras de contrato em `test/pncp-contract.mjs`, amplia testes de acessibilidade (claro/escuro, editais/atas/contratos) e movimento reduzido, endurece `scripts/update-municipios.mjs` e atualiza a documentação.

## 2.10.3 — 2026-11-16

### Dependências

- ESLint 10.15.0, Playwright 1.65.1 e Prettier 3.10.1.

## 2.10.2 — 2026-11-11

### Dependências

- Vite 8.3.8.

### Testes

- A verificação semanal com o PNCP real passa a registrar como falta de resposta, e não como mudança de contrato, a indisponibilidade do PNCP na verificação das sugestões.

## 2.10.1 — 2026-11-08

### Dependências

- Playwright 1.65.0, Vite 8.3.6 e globals 17.14.0.
- `minimatch` 11.0.5 forçado por `overrides` no lugar da versão usada pelo ESLint, que tinha uma vulnerabilidade moderada (GHSA-g3hv-75wg-m249); `npm audit` sem vulnerabilidades.

## 2.10.0 — 2026-11-07

### Funcionalidades

- Resultado homologado dos itens de edital na aba **Itens**: fornecedor, quantidade, valores unitário e total homologados, data e a comparação do unitário homologado com o estimado, em bloco separado dos valores estimados. Itens de registro de preços mostram um resultado por fornecedor classificado. O CPF de pessoa física não é exibido.
- Novo método `itemResults` no Worker (protocolo 2), com decimais exatos e validação da resposta do PNCP; a verificação semanal com o PNCP real passou a conferir o resultado de um item de referência.

## 2.9.0 — 2026-11-06

### Qualidade

- Verificação semanal do contrato com o PNCP real (`pncp-contract.yml`): busca e colunas padrão dos três tipos, um filtro de cada tipo, status temporal, operadores de busca, busca com 1.000 caracteres, buscas prontas abaixo da janela de 10.000 resultados, listas e catálogos, sugestões e detalhes de documentos de referência. Uma mudança na API abre (ou atualiza) uma issue; falta de resposta do PNCP só gera aviso.
- Testes esperam condições com prazo em tempo, e não um número fixo de rodadas do laço de eventos ou pausas fixas antes de medir, para não falhar de forma intermitente sob carga.

### Desempenho

- JavaScript total de 80,06 para 74,83 KiB com gzip: as buscas prontas passam a um arquivo baixado ao abrir o painel, e o build remove do bundle as descrições do catálogo de argumentos do PNCP, que só documentam o repositório.

### Integração contínua

- `actions/cache` atualizado para a v6.1.0 (Node 24); todas as actions em versões exatas.
- Os pacotes do sistema usados pelos navegadores ficam em cache entre execuções, e o passo que os instala tem 15 minutos: o espelho do Ubuntu chegou a entregar as fontes a cerca de 30 KB/s e estourou o limite anterior de 10 minutos.
- Auditoria das dependências de execução no CI (a aplicação publicada não tem nenhuma); o Dependabot já existente segue propondo as demais atualizações.

## 2.8.1 — 2026-11-05

### Filtros

- O resumo de filtros aplicados mostra o nome da opção também nos filtros de escolha única com lista de opções: **Tipo de item** (Material ou Serviço, em vez de M ou S) e **Tipo de margem de preferência**.

### Integração contínua

- A instalação do navegador no CI separa as dependências do sistema (apt, com retentativas e tempo limite) do download do navegador (com limite e três tentativas). Antes, o limite de tempo interrompia o `npx`, mas deixava o `apt-get` rodando com o bloqueio do dpkg, e as tentativas seguintes falhavam na hora.
- O cache dos navegadores usa a revisão definida pelo Playwright em vez do `package-lock.json`, que muda a cada versão do app e fazia o cache quase nunca ser reaproveitado.

## 2.8.0 — 2026-11-05

### Busca

- **Buscas prontas**, no painel do botão de marcador ao fim do campo de busca: Microsoft, Oracle, Adobe, Symantec e Broadcom, antivírus e proteção de endpoints, Graebert e CAD, MongoDB e NoSQL, desenvolvimento de software e infraestrutura/service desk. São as pesquisas dos scripts de extração do PNCP, em editais de serviço divulgados com itens em andamento ou homologados (as duas últimas também na esfera federal e em pregão eletrônico). Escolher uma aplica os termos com `OR` e os filtros e pesquisa.
- **Minhas buscas**: salve a busca atual com um nome neste navegador (até 30), use-a depois com um clique ou remova-a.
- A busca textual passa a aceitar até 1.000 caracteres (antes, 128), para listas de termos com `OR`. O PNCP aceita consultas desse tamanho.
- As dicas de busca ficam numa seção recolhível do mesmo painel.

### Desempenho

- Limites do orçamento de JavaScript: aplicação de 47 para 50 KiB e total de 78 para 82 KiB com gzip, por causa das listas de termos das buscas prontas.

## 2.7.1 — 2026-11-05

### Busca

- As dicas de busca ganharam a seção recolhível **Onde a busca procura**, com os campos que o PNCP informa pesquisar nas contratações: números de controle e da contratação, objeto e informação complementar, órgão e unidade (inclusive sub-rogados), itens, GTIN, NCM/NBS, patrimônio ou registro imobiliário, fornecedores e ano. O guia de uso traz a mesma lista.

## 2.7.0 — 2026-11-05

### Busca

- Botão **Dicas de busca** (?) no fim do campo de busca, com os operadores que o PNCP aceita: `OR` em maiúsculas para qualquer termo (`microsoft OR o365 OR office`), `NOT` para excluir e aspas para frase exata. Cada exemplo preenche a busca. O painel avisa que o PNCP procura o texto também na descrição dos itens, e o guia de uso ganhou a seção **Combinar termos**.

## 2.6.1 — 2026-11-05

### Testes

- Os testes de navegador rodam em processos separados, até três ao mesmo tempo, e o roteiro de interface foi dividido em três partes (`ui-smoke-1/2/3.mjs`) com as mesmas verificações. A suíte local passou de cerca de 2 min para cerca de 55 s; `--serial` mantém a execução de um arquivo por vez.
- No CI, os navegadores do Playwright ficam em cache e a instalação tem limite de tempo com até três tentativas, evitando os travamentos no download.

## 2.6.0 — 2026-11-05

### Filtros

- **Município** e **Município do fornecedor** passam a usar a relação oficial do IBGE (5.571 municípios), carregada só quando o campo é usado: ao abrir, mostram as capitais ou os municípios das UFs escolhidas, e a busca funciona desde a primeira letra, sem acentos e aceitando a UF no termo. Os nomes aparecem como `Município/UF`, inclusive em links compartilhados, sem consultar o PNCP. Se a relação não carregar, os campos voltam às sugestões do PNCP.
- Órgão, unidade, fornecedor, fonte/plataforma e os campos sub-rogados, que dependem da busca do PNCP a partir de três caracteres, mostram antes disso as opções **usadas recentemente** neste navegador (até oito por campo).
- As orientações dentro das listas de opções ("Digite ao menos 3 caracteres…", "Consultando opções…") passam a ser anunciadas por uma região de status fora da lista, corrigindo uma violação de acessibilidade (`aria-required-children`).

## 2.5.4 — 2026-11-05

### Filtros

- O espaçamento vertical do modal de filtros fica uniforme: campos de data, texto, lista e seleção múltipla têm a mesma altura, e áreas vazias (opções escolhidas) e margens extras das listas não aumentam mais algumas linhas.

## 2.5.3 — 2026-11-04

### Filtros

- A busca pelo nome do filtro usa o mesmo destaque de foco dos demais campos (borda azul com halo), em vez do contorno genérico afastado do campo.

## 2.5.2 — 2026-11-04

### Filtros

- No celular, campos de data vazios passam a mostrar o formato `dd/mm/aaaa`, como os demais campos mostram seus exemplos.

## 2.5.1 — 2026-11-04

### Filtros

- Os grupos do modal de filtros abrem e fecham com animação de altura e opacidade, e a seta do título gira junto; com movimento reduzido, a transição é desligada.
- As linhas divisórias entre os grupos foram removidas.

## 2.5.0 — 2026-11-04

### Filtros

- Campos de valor monetário usam a máscara de reais (`R$ 1.000,50`); percentuais aceitam só dígitos, vírgula e `%` (`5,25%`); quantidades passam a usar vírgula decimal (`1.500,5`).
- O ponto vale apenas como separador de milhar. O envio à API continua com o decimal com ponto (`1000.50`), e valores restaurados de links voltam ao padrão brasileiro.
- Valores mal formados, como `1000.50`, mostram erro no campo e impedem aplicar os filtros em vez de serem descartados.

### Projeto

- O orçamento de JavaScript total do build passa de 75 KiB para 78 KiB gzip; a `main` já estava em 74,97 KiB. Os limites da aplicação (45 KiB) e do Worker (38 KiB) não mudam.

## 2.4.0 — 2026-11-04

### Pesquisa

- Editais ganham colunas opcionais com os dados que o portal PNCP mostra em cada edital da listagem: **Amparo legal**, **Modo de disputa**, **Registro de preços**, **Fonte orçamentária**, **Fonte/Plataforma**, **Órgão sub-rogado** e **Unidade sub-rogada**. Também entram no CSV de editais.
- Os critérios ativos acima da tabela passam a mostrar datas (`01/10/2026`), valores (`R$ 1.000,50`), percentuais e quantidades no padrão brasileiro.

## 2.3.1 — 2026-11-04

### Detalhes

- UF e Município passam a formar o campo **Localidade da Unidade** (`Município/UF`), como no PNCP, inclusive na unidade sub-rogada e nas partes envolvidas.
- O código IBGE e o nome da UF da unidade deixam de aparecer nos detalhes; o filtro por código IBGE continua na pesquisa.

## 2.3.0 — 2026-11-04

### Pesquisa

- Editais ganham o status **Encerradas** (`encerradas`), como no portal do PNCP; "Propostas encerradas" passa a se chamar **Em julgamento (propostas encerradas)**.
- Filtro de **início do recebimento de propostas** (`data_inicio_vigencia_inicio`/`fim`) habilitado para editais, no grupo **Principais**.
- Colunas opcionais **Início das propostas** e **Fim das propostas** (data e hora) em editais, também incluídas no CSV.

### Testes

- IDs de teste duplicados renomeados (`BROWSER-30/31`, `FILTERS-UI-23/24`).

## 2.2.2 — 2026-11-04

### Interface

- **Filtros** e **Exportar** voltam a exibir somente o ícone, com o nome no tooltip, como os demais botões.
- Na aba **Detalhes**, **Controle PNCP**, **Contratação de origem** e **Ata de origem** (quando existirem), **Fonte** e **Processo eletrônico** passam a ser os primeiros campos, em negrito, antes dos campos principais de cada tipo.

## 2.2.1 — 2026-11-04

### Interface

- Remove a linha de resumo e o botão **Abrir no PNCP** acima das abas dos detalhes; os campos principais de cada tipo passam a aparecer primeiro e em negrito na aba **Detalhes**. A página oficial continua acessível pelo link de **Controle PNCP**.

## 2.2.0 — 2026-11-04

### Desempenho

- O Worker começa a carregar em paralelo ao download de `browser-config.json`, e o boot do tema é embutido no HTML (sem requisição extra antes da primeira pintura).
- A pré-carga das opções de filtros e a validação das consultas compartilham o mesmo cache e as requisições em andamento: links com filtros de lista não repetem a consulta de domínios.
- A exportação completa mantém até duas páginas adiantadas, ficando limitada pelo ritmo de chamadas e não pela latência do PNCP.
- Operações além do limite aguardam numa fila do Worker em vez de falhar com `CONCURRENCY_LIMIT`.
- A imagem de compartilhamento passou de 215 KB para 83 KB.

### Interface

- Modal de filtros com o grupo **Principais** e busca pelo nome do filtro.
- Painel de detalhes com resumo dos fatos principais e o botão **Abrir no PNCP**.
- **Filtros** e **Exportar** exibem o rótulo em telas largas.
- Contagens de editais usam "editais", como o seletor de tipo.
- Leitores de tela: tooltips não repetem o nome dos botões; avisos usam regiões vivas sempre presentes e erros são anunciados como alerta.
- O CSV passa a se chamar `contratos-web-<data>.csv`.

### Projeto

- Código formatado com Prettier (120 colunas), conferido no CI.
- Cobertura mínima calculada somente sobre o código de produção.
- Opções adicionais de verificação de tipos (`noUnusedLocals`, `strictFunctionTypes` e outras).
- Nomes legados `compras-*` substituídos por `contratos-web` (pacote e variáveis `CONTRATOS_QA_*` dos testes).
- Documentação: decisões de arquitetura, guia de uso, comportamento da interface separado e guia de contribuição.

## 2.1.0 e anteriores

Consulte o [histórico do Git](https://github.com/victorgmbraga/contratos-web/commits/main).
