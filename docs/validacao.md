# Testes e validação

Execute os comandos na raiz com Node.js 24 (LTS) ou superior e dependências instaladas por `npm ci`. As versões das ferramentas estão em [`package.json`](../package.json) e [`package-lock.json`](../package-lock.json).

## Lint

```sh
npm run lint
```

O [ESLint](../eslint.config.js) verifica `src/`, `public/`, `test/` e `scripts/` com as regras recomendadas e ajustes próprios do projeto: código de distribuição não pode usar `console`, comparações usam `===` (exceto com `null`), não há `var`, `catch` vazio é permitido e a validação de parâmetros (`src/validation.js`) pode inspecionar caracteres de controle. O workflow de validação executa o lint antes dos testes.

## Formatação

```sh
npm run format        # aplica o Prettier
npm run format:check  # confere sem alterar (executado no CI antes do lint)
```

O [Prettier](../.prettierrc.json) formata `src/`, `public/`, `test/`, `types/`, `scripts/` e os arquivos de configuração da raiz, com largura de 120 colunas. A reformatação inicial do repositório está listada em [`.git-blame-ignore-revs`](../.git-blame-ignore-revs); use `git config blame.ignoreRevsFile .git-blame-ignore-revs` para que o `git blame` a ignore.

## Tipos

```sh
npm run typecheck
```

O [TypeScript](../tsconfig.json) verifica `src/` e `public/` com `checkJs` e `allowJs`, sem emitir arquivos. As anotações JSDoc descrevem os contratos que o lint não alcança: configuração pública, erros da aplicação, opções do cliente PNCP, progresso da exportação e paginação compartilhada. Elementos do DOM são tratados como `any` nos pontos de acesso (`$` e `el`); seus contratos são verificados pelos testes de navegador. `public/sw.js` fica fora da verificação porque roda no escopo de Service Worker, incompatível com as bibliotecas de DOM usadas pelo restante.

O comando também executa [`tsconfig.contracts.json`](../tsconfig.contracts.json), com `strict` e `noImplicitAny`, nos contratos compartilhados, na persistência de colunas e no acesso ao IndexedDB. [`types/contracts.d.ts`](../types/contracts.d.ts) descreve consultas, resultados do serviço, exportação, seleção de documentos e preferências persistidas. Esses contratos também são usados no estado da interface e nos resultados do núcleo. Casos negativos em [`types/contracts.check.ts`](../types/contracts.check.ts) garantem que formatos incompatíveis sejam rejeitados. A adoção estrita é gradual; o restante do JavaScript continua sob a configuração geral.

## Núcleo e interface

As regressões incluem o recorte de exportação independente do tamanho de coleta, tentativas HTTP sem reter vagas durante a espera, rejeição de cache que excede limites e recuperação de preferências de colunas inválidas. [`test/options-db.test.js`](../test/options-db.test.js) cobre conclusão e aborto de transações, indisponibilidade do banco e fallback do cache em memória.

[`test/irp.test.js`](../test/irp.test.js) cobre filtros, identidade, CSV, sigilo de valores e exportação completa com falha parcial de histórico.

[`test/pca.test.js`](../test/pca.test.js) cobre pesquisa, CSV, detalhes, links e JSON do PCA, incluindo a rejeição de itens de outra unidade.

[`test/full-export.test.js`](../test/full-export.test.js) cobre o JSON de editais, atas e contratos, a coleta de anexos em várias páginas, mudanças do total, itens duplicados, cancelamento e limites compartilhados. [`test/export.test.js`](../test/export.test.js) confere a integridade dos dois escopos do CSV. Para executar esses casos isoladamente, use `node --test test/full-export.test.js test/export.test.js`.

```sh
npm test
```

A cobertura é conferida pelo mesmo conjunto:

```sh
npm run test:coverage
```

O runner mede linhas, branches e funções somente do código de produção (`src/` e `public/`; `test/` e `vite.config.js` ficam fora da conta) e falha abaixo de 80%, 89% e 85%. No CI, somente `test:coverage` executa esse conjunto, sem repeti-lo com `npm test`. Módulos que dependem de tabela, seletores nativos ou layout móvel são cobrados principalmente pela suíte de navegador; a cobertura unitária não substitui esses fluxos.

O runner nativo executa até quatro arquivos de `test/*.test.js` em paralelo, com isolamento por processo. Os casos dentro de cada arquivo continuam sequenciais. A suíte cobre:

- Critérios, tipos documentais, os 84 filtros, domínios, formatos, intervalos, precisão decimal e identificadores.
- Pesquisa, paginação, ordenações compatíveis por tipo, projeção de dados, identidades e detalhes dos cinco tipos.
- HTTP 204/404 nos recursos permitidos, histórico de contrato com total desconhecido, falhas de formato, transporte e contagem.
- CSV, consistência entre páginas, limites de bytes/documentos, progresso, cancelamento e proteção de campos textuais contra interpretação como fórmulas, preservando decimais negativos.
- Exportação completa ([`test/full-export.test.js`](../test/full-export.test.js)): JSON por documento com itens, resultados, listagens, registros filhos e links dos arquivos, sem downloads, limite de 100 documentos, falhas por seção e cancelamento.
- Configuração pública, fila, tentativas, prazo de operação e comunicação com o Worker. [`pncp-rate.test.js`](../test/pncp-rate.test.js) verifica com relógio controlado o cancelamento durante a espera e `Retry-After` aplicado às chamadas já enfileiradas.
- URL compartilhável da busca e dos detalhes, restauração dos controles, página, documento e aba, Voltar/Avançar e descarte de respostas atrasadas. Links diretos de editais consultam a API de consulta quando a linha não está disponível na busca.
- Pré-carga das opções, validade de quatro horas, compactação, armazenamento indisponível, deduplicação e amparos por normativo.
- Modal com todos os filtros compatíveis, edição sem confirmação intermediária, campos sem restrição, cancelamento do rascunho, sugestões independentes e rolagem que mantém as opções e ações do rodapé acessíveis.
- Ícones de coluna com filtragem direta e tooltip neutro nos três tipos, menus preservados nas colunas com ordenação, opções e intervalos, direcionamento independente de listas lentas e preservação do foco escolhido pelo usuário.
- Preferência de tema, acompanhamento do sistema, persistência, sincronização entre abas e armazenamento bloqueado. Renderização, contraste e controles são conferidos nos testes de navegador.
- Seleção múltipla por campos de busca, pesquisa local sem acentos, marcação e remoção, teclado e menus suspensos que acompanham a rolagem sem alterar a altura dos grupos.
- Parser exato com corpus independente de tokens/erros, números extensos, zeros finais, notação científica, Unicode, chaves repetidas/especiais e estruturas profundas. As fixtures usam JSON textual para não arredondar os dados antes do teste.
- Paginação da tabela e dos detalhes, páginas de dez registros no painel, navegação numerada, total desconhecido e preservação da página confirmada quando outra consulta falha.

[`test/interface.test.js`](../test/interface.test.js) usa um DOM mínimo e o serviço tipado para verificar os fluxos da interface. O agendador da limpeza de URLs de CSV é injetado no fixture: o teste verifica o prazo de 10 segundos e a revogação, e o teardown libera os recursos sem esperar esse tempo real. O comportamento padrão no browser mantém o mesmo prazo. Os testes usam fontes controladas; a renderização é verificada no navegador.

[`test/pncp-contract.test.js`](../test/pncp-contract.test.js) usa recortes de respostas reais em [`test/fixtures/pncp-options.json`](../test/fixtures/pncp-options.json), independentes de `schema` e `demoFetch`. A interface também exercita essas respostas ao selecionar sistemas de origem com listas ausentes ou vazias em cache. [`test/pncp-real-contract.test.js`](../test/pncp-real-contract.test.js) verifica pesquisas, detalhes e históricos dos três tipos com as respostas completas em [`test/fixtures/pncp-live/`](../test/fixtures/pncp-live/). A [origem e as regras de atualização das fixtures](../test/fixtures/README.md) explicam as capturas. Esses contratos são locais e não fazem chamadas ao PNCP no CI.

## Navegador e artefato estático

Instale o Chromium usado pelo Playwright:

```sh
npx playwright install chromium
npm run test:browser
```

O sistema precisa das bibliotecas exigidas pelo navegador. Quando necessário, a instalação do Playwright aceita `--with-deps`. Para usar Firefox:

```sh
npx playwright install firefox
CONTRATOS_QA_BROWSER=firefox npm run test:browser
```

Para executar a mesma suíte com WebKit:

```sh
npx playwright install webkit
CONTRATOS_QA_BROWSER=webkit npm run test:browser
```

Para testar os dois navegadores sem recompilar entre as execuções:

```sh
npm run build:qa
npm run test:budget
npm run test:browser -- --skip-build
CONTRATOS_QA_BROWSER=firefox npm run test:browser -- --skip-build
```

`build:qa` gera `dist-browser/`, `dist-browser-test/` e `dist-html/` uma vez. `--skip-build` reutiliza os três builds. No CI, cada navegador recebe uma cópia do mesmo artefato em seu próprio job. O runner informa a duração de cada etapa em linhas `TIME` e o total em `TIME browser-total`.

Cada arquivo de teste roda num processo próprio ([`test/browser-file.mjs`](../test/browser-file.mjs)), com seu navegador e servidor estático numa porta livre, e até três arquivos rodam ao mesmo tempo (o número de núcleos menos um, limitado a três). A saída de cada arquivo é impressa inteira quando ele termina, e depois de uma falha nenhum arquivo novo começa. Use `--serial` para executar um arquivo por vez com a saída ao vivo, ou `CONTRATOS_QA_BROWSER_WORKERS=2` para escolher o número de processos:

```sh
npm run test:browser -- --skip-build --serial
CONTRATOS_QA_BROWSER_WORKERS=2 npm run test:browser -- --skip-build
node test/browser-file.mjs ui-smoke-2.mjs   # um único arquivo
```

O comando [`test/browser-smoke.mjs`](../test/browser-smoke.mjs) executa as seguintes etapas:

| Etapa | Cobertura |
| --- | --- |
| Diagnóstico de falhas | Uma falha controlada verifica captura de screenshot, trace, mensagens do console e erros de página nos dois navegadores |
| Componente de tabela | Cem linhas, conteúdo tratado como texto, paginação, foco, menus, teclado, redimensionamento, movimentação, visibilidade, cabeçalho fixo e destruição |
| Paginação compartilhada | [`test/pagination.browser.mjs`](../test/pagination.browser.mjs): janela de páginas, atalhos, teclado/foco, carregamento, total desconhecido e números longos nos dois temas, de 320 a 1068 px |
| Build de testes | `dist-browser-test/` com fonte controlada no Worker |
| Interface ([`ui-smoke-1.mjs`](../test/ui-smoke-1.mjs), [`-2`](../test/ui-smoke-2.mjs) e [`-3`](../test/ui-smoke-3.mjs), com a sessão comum em [`ui-smoke-session.js`](../test/ui-smoke-session.js)) | Presença e tipos dos 72/24/31 filtros compatíveis, interações representativas por controle, nomes acessíveis do cabeçalho, três tipos, links, histórico, paginação, painéis, CSV e cancelamento; o núcleo confere exaustivamente os 84 filtros |
| Botões | Transições de cor sem alterar a geometria, movimentos específicos de busca, filtros, colunas, exportação e tema no hover e no foco por teclado, supressão com `prefers-reduced-motion: reduce`, feedback de toque e paginação recriada durante a consulta |
| Seletores | Menus reais, teclado e cancelamento, busca por letras, URL/Voltar, filtros, menu Mais, detalhes, temas/contraste, limites do viewport, estados e opções dinâmicas, formulários e texto não confiável |
| Temas | Alternância, restauração, sincronização, contraste mínimo de 4,5:1 nos textos verificados e 3:1 nas barras de rolagem, interação das barras, filtros, detalhes, avisos, carregamento e tela pequena |
| Rótulos de filtros | [`test/filter-labels.browser.mjs`](../test/filter-labels.browser.mjs): resolução e persistência de nomes de Órgão e Unidade em URLs compartilhadas e após recarregamento |
| Layout móvel | 320, 352, 358, 360, 390, 430, 560 e 700 px; três tipos, cartões/tabela, ações, toque, filtros, seções/URL, paginação, paisagem e viewport reduzido; [`filter-layout.js`](../test/filter-layout.js) concentra geometria dos menus e do modal, rolagem e cabeçalho até 1440 px |
| Links diretos de detalhes | [`test/detail-links.browser.mjs`](../test/detail-links.browser.mjs): documento e aba, recarregamento, Voltar/Avançar, resultados ausentes, layout do cabeçalho móvel e cancelamento |
| Descrições e cartões | [`test/details-overflow.browser.mjs`](../test/details-overflow.browser.mjs): abas acessíveis com descrições extensas, leitura completa segura, fechamento/histórico e cartões criados somente quando visíveis |
| Acessibilidade | [`test/accessibility.browser.mjs`](../test/accessibility.browser.mjs): axe-core nas regras WCAG 2.0, 2.1 e 2.2 A/AA sobre editais, atas e contratos, temas claro e escuro, modal de filtros, diálogo de colunas, menu de exportação, painel de detalhes e visualização móvel; falha em violações críticas ou sérias |
| Cache no navegador | Quota real de `localStorage`, compactação, reutilização após reinicialização e expiração |
| Buscas prontas e salvas | [`test/search-library.browser.mjs`](../test/search-library.browser.mjs): busca pronta aplica texto e filtros e pesquisa, busca salva persiste após recarregar, pesquisa e é removida, e axe no painel em 1280 e 390 px nos dois temas |
| Dicas de busca | [`test/search-help.browser.mjs`](../test/search-help.browser.mjs): posição no campo, painel dentro da tela, exemplos, Escape e foco, texto enviado ao PNCP sem alteração e axe em 1280 e 390 px nos dois temas |
| Municípios e recentes | [`test/municipality-filter.browser.mjs`](../test/municipality-filter.browser.mjs): relação do IBGE carregada só ao usar o campo, busca desde a primeira letra sem consultar o PNCP, nome após recarregar, usados recentemente e axe nas listas com títulos e orientações |
| Service Worker | Atualização do worker legado, assets em cache para abas já abertas, build atual em novas abas, retenção de duas versões após atualização ou rollback e acesso à rede quando o armazenamento falha |
| Build de produção | `dist-browser/`, assets e Worker na raiz e em subdiretório |
| HTML único | [`test/standalone.browser.mjs`](../test/standalone.browser.mjs) abre o arquivo isolado por `file://` e confere estilo, Worker, buscas prontas e catálogo de municípios |
| Layout | Cores, fontes, espaçamentos e bordas comparados com [`test/layout-baseline.json`](../test/layout-baseline.json), nos três tipos em 1440, 1068 e 390 pixels; o subdiretório conserva seus testes de assets, Worker e links |
| Exportação | [`test/browser-artifact.mjs`](../test/browser-artifact.mjs): download pelo menu e leitura do JSON com detalhes, itens e links de arquivos. No CSV, coleta de 10.000 documentos sintéticos, resposta da interface durante a operação, cancelamento e reutilização do Worker |
| Bundles | Ausência de dependências de Node, variáveis do processo e fixtures de teste em produção |

Esses ensaios servem arquivos estáticos e verificam a ausência de chamadas a uma API da hospedagem. A fonte de grande volume e os casos de falha são sintéticos. O workflow de contrato com o PNCP confere CORS a partir da origem publicada.

O teste isolado da tabela está em [`results-table.browser.mjs`](../test/results-table.browser.mjs). A referência visual mantém cores, fontes e espaçamentos; os papéis de display nativos da tabela e as bordas por célula representam sua estrutura semântica. Os testes de navegação utilizam identificadores da aplicação e papéis acessíveis.

Para guardar evidências localmente quando um teste de navegador falhar, defina um diretório antes da execução:

```sh
CONTRATOS_QA_DIAGNOSTICS_DIR=/tmp/contratos-evidencias npm run test:browser -- --skip-build
```

Cada etapa que falhar grava `failure.txt`, `console.json`, screenshots das páginas abertas e um trace por contexto quando disponíveis. Abra o trace com `npx playwright show-trace caminho/para/context-1-trace.zip`. O CI salva essas evidências como `browser-failure-chromium`, `browser-failure-firefox` ou `browser-failure-webkit` por sete dias. Os dados do navegador usados nesses testes são sintéticos. Uma etapa bem-sucedida não gera artefatos de diagnóstico. Novas suítes devem chamar `diagnoseBrowserFailure(error)` antes de fechar páginas, contextos ou o navegador, preservando o erro original.

O workflow [`validate.yml`](../.github/workflows/validate.yml) executa em pull requests e pushes para `main`, além de permitir execução manual. Cada referência tem sua própria fila com `queue: max`, que preserva até 100 execuções pendentes. O job `validate` audita as dependências de execução (`npm audit --omit=dev`; a aplicação publicada não tem nenhuma), executa formatação, lint, as duas verificações de tipos e os testes com cobertura uma vez; gera os três builds, verifica o orçamento e compartilha `browser-builds-<tentativa>`. Uma auditoria adicional sinaliza alertas altos de desenvolvimento no log sem bloquear a publicação estática. A matriz `browser` executa Chromium e Firefox em paralelo, cada um instalando apenas seu navegador e testando os mesmos arquivos com `--skip-build`. O navegador fica em cache (`~/.cache/ms-playwright`, pela revisão em `playwright-core/browsers.json`, que só muda com a versão do Playwright). As dependências do sistema (`playwright install-deps`) são instaladas num passo próprio, com retentativas e tempo limite configurados no apt e os pacotes `.deb` em cache pela mesma revisão do Playwright (`~/.cache/apt-browser`, limpos e renovados quando a revisão muda), porque o espelho do Ubuntu às vezes entrega as fontes a dezenas de KB/s; o download do navegador vem depois, com limite de 150 s por tentativa e até três tentativas, porque ocasionalmente trava nos runners. Separar os passos evita que um `apt-get` interrompido pelo limite continue segurando o bloqueio do dpkg e derrube as tentativas seguintes. Uma falha não cancela a coleta de resultados do outro navegador. O job `deploy` depende de `validate` e de toda a matriz, baixa o mesmo build para conferência e publica o pacote de `dist-browser/` preparado pelo job `validate` nas execuções da `main` fora de pull requests. Os nomes dos artefatos incluem a tentativa que gerou o build. Reexecutar apenas o deploy reutiliza os artefatos dessa validação enquanto estiverem disponíveis. Após publicar, [`test/verify-deployment.mjs`](../test/verify-deployment.mjs) confere o hash e o tipo de conteúdo HTTP da página e dos recursos principais do domínio público contra o build validado. A comparação usa tanto as URLs normais da aplicação quanto URLs com um parâmetro por tentativa. Até oito tentativas, com intervalo de cinco segundos, acomodam a propagação do Pages. A verificação não consulta o PNCP.

Somente `main`, fora de pull requests, é publicada; falha ou cancelamento da validação impede o deploy. Se a verificação posterior falhar, a publicação já ocorreu e o job fica com erro para sinalizar o problema. As permissões de escrita de Pages e identidade ficam restritas ao job de deploy. A recomendação é exigir as verificações desse workflow em `main` (**Settings → Branches → Require status checks**), já que o repositório não controla a proteção de branch por arquivo.

O workflow separado [`webkit.yml`](../.github/workflows/webkit.yml) executa a suíte completa no WebKit às segundas-feiras, às 07:20 UTC, e aceita execução manual pela aba Actions. Ele compila os builds de teste e produção, preserva diagnósticos em caso de falha e não publica o site. A verificação periódica não substitui testes com Safari em dispositivos reais.

O [Dependabot](../.github/dependabot.yml) abre atualizações semanais agrupadas para dependências de desenvolvimento e mensais para as ações, sem propor versões principais automaticamente. Seus pull requests passam pela mesma validação e matriz de navegadores, sem publicar no Pages. [`test/workflow.test.js`](../test/workflow.test.js) verifica as dependências, os dois navegadores, o compartilhamento do artefato sem recompilação, a restrição à `main` e a ausência de outro caminho de publicação.

### Medir tamanho e renderização

Use os builds gerados pela suíte ou prepare-os explicitamente antes de medir:

```sh
npm run build
npm run test:budget
npm run build -- --mode test
node test/measure-build.mjs
node test/table-benchmark.mjs
```

Na transição da versão 2.11.0 para 2.12.0 por push na `main`, o job `release` aguarda o deploy verificado, publica a tag e a release com o HTML já validado e confere o SHA do commit e o digest do arquivo. A execução no PR não publica. O workflow de anexos continua disponível para releases publicadas manualmente.

Os limites gzip de JavaScript são 55 KiB para a interface principal, 38 KiB para o Worker, 92 KiB para o conjunto sem Excel, 4 KiB para o módulo de planilha sob demanda e 96 KiB no total.

O script `measure-build.mjs` informa bytes brutos e gzip por asset e totais de JavaScript/CSS. `npm run test:budget` falha quando o JavaScript/CSS do build ultrapassa os limites definidos em [`test/performance-budget.mjs`](../test/performance-budget.mjs); ele roda no workflow de validação e antes da publicação. `table-benchmark.mjs` mede a atualização de 100 registros com todas as colunas, até dois frames após a consulta, descarta o aquecimento e informa sete amostras, mediana e quantidade de nós DOM. Ele usa o mesmo navegador e as mesmas opções do runner descritas abaixo. Compare execuções no mesmo navegador, máquina e condições de carga. O teste de exportação informa separadamente o custo da coleta de 10.000 documentos; esse conjunto não é montado na tabela.

### Opções do runner

| Variável | Uso |
| --- | --- |
| `CONTRATOS_QA_BROWSER` | `chromium` (padrão), `firefox` ou `webkit` |
| `CONTRATOS_QA_BROWSER_EXECUTABLE` | Caminho de um navegador instalado no ambiente |
| `CONTRATOS_QA_CHROMIUM_EXECUTABLE` | Caminho alternativo de executável, usado quando a opção geral não está definida |
| `CONTRATOS_QA_CHROMIUM_MODULE` | Módulo que fornece um executável Chromium |
| `CONTRATOS_QA_PLAYWRIGHT_MODULE` | Módulo Playwright fornecido pelo ambiente |
| `CONTRATOS_QA_SCREENSHOT_DIR` | Diretório existente para as capturas da interface |
| `CONTRATOS_QA_DIAGNOSTICS_DIR` | Diretório para evidências das etapas de navegador que falharem |

Preserve o proxy e a confiança TLS exigidos pelo ambiente de execução. Um resultado só é aprovado quando o comando termina com código zero. Os resultados e tempos devem ser obtidos da execução em análise.

## Verificação manual

```sh
npm run build
npm run preview
```

Abra `http://127.0.0.1:8000` (ou `http://localhost:8000`) e confira a consulta à fonte real. Confira a troca dos cinco tipos, aplicação de filtros, compartilhamento/recarregamento da URL, detalhes, paginação e CSV. Abra um documento, escolha uma aba e copie a URL em outra janela: documento e aba devem ser restaurados, inclusive quando o item não aparece nos resultados. Confira também fechamento e Voltar/Avançar, sem repetir a busca ao trocar apenas a aba. O ícone do GitHub deve abrir o repositório em nova aba; em até 700 px, fica no menu **Mais**.

Em um celular, confira que busca, filtros, tipo documental e ordenação permanecem visíveis, sem rolagem horizontal do cabeçalho. Alterne cartões/tabela em **Mais**, abra detalhes, selecione outra seção e compartilhe a URL. Confira a rolagem entre os grupos de filtros, a aplicação/cancelamento e os botões fixos com o teclado virtual aberto. Verifique orientação retrato/paisagem, áreas seguras, zoom e o retorno dos controles ao cabeçalho ao ampliar a tela. O teste [`mobile.browser.mjs`](../test/mobile.browser.mjs) cobre os fluxos com viewport e toque emulados; a altura reduzida simula espaço limitado e não abre um teclado virtual real.

Os testes de navegador usam dados sintéticos de [`test/demo-fixtures.js`](../test/demo-fixtures.js): 64 editais, 24 atas e 32 contratos. Os status de vigência usam a data fixa `2026-10-07`; relevância e recebimento de propostas não reproduzem integralmente a fonte. Os links são ilustrativos.

## Dependências e actions

As actions dos workflows usam versões exatas (por exemplo, `actions/cache@v6.1.0`), conferidas em `test/workflow.test.js`. O [Dependabot](../.github/dependabot.yml) propõe toda segunda-feira as versões menores e correções das dependências de desenvolvimento, agrupadas num pull request; versões principais ficam de fora, porque exigem validação conjunta com a suíte de navegador. As actions são verificadas mensalmente. O ESLint 10.15.0 e seu pacote de configuração já aceitam `minimatch` 11. O lockfile fixa a versão instalada dentro das faixas declaradas por esses pacotes.

## Esperas nos testes

Testes esperam condições, não intervalos fixos. Nos testes de interface com DOM simulado, `until(condição)` aguarda com prazo em tempo (5 s), e não um número de rodadas do laço de eventos, que varia sob cobertura e execução em paralelo. Nos testes de navegador, as esperas usam `waitForFunction`, `waitFor` ou o fim das animações (`document.getAnimations()`); pausas fixas só aparecem onde o teste comprova que algo não acontece (por exemplo, que nenhum download ocorre depois de cancelar). Atributos atualizados em eventos assíncronos, como `aria-expanded` no evento `toggle` de um popover, também são aguardados em vez de lidos logo após o clique.

## Contrato com o PNCP real

Os testes do CI usam dados sintéticos e não percebem mudanças na API do PNCP, que não é versionada. O workflow [`pncp-contract.yml`](../.github/workflows/pncp-contract.yml) roda toda segunda-feira (e manualmente) [`test/pncp-contract.mjs`](../test/pncp-contract.mjs), que usa o mesmo serviço do Worker com o `fetch` do Node para conferir:

- busca de editais, atas, contratos e PCA com verificação das colunas padrão em uma amostra de 100 documentos por tipo, além de uma busca de IRPs que verifica identidade e prazo de manifestação mesmo com poucos registros;
- um filtro de cada tipo (lista, enumeração, booleano, data, decimal, situação dos itens), que precisa restringir o total sem zerá-lo, e o status temporal. A checagem também confere UF, SRP, data de publicação e valor estimado mínimo em cada resultado amostrado, com comparação decimal exata;
- os operadores das dicas de busca (E, `OR`, `NOT`, aspas), a busca com 1.000 caracteres e as buscas prontas abaixo da janela de 10.000 resultados;
- listas de filtros, catálogo de países, sugestões (o PNCP responde 400 com menos de três caracteres) e o código IBGE dos municípios;
- ordenação decrescente por valor em editais, comparando os valores estimados como decimais exatos. A checagem ignora nulos e exige dois valores distintos para concluir;
- permissão de CORS na busca, nos filtros e nos detalhes de compra e contrato, enviando `Origin: https://contratos-web.net.br` sem credenciais, conferindo `Access-Control-Allow-Origin` e validando o conteúdo da mesma resposta com o cliente da aplicação;
- detalhes, itens, resultado homologado de item e listagens relacionadas (`arquivos` e `historico`) dos documentos de referência usados pelo diagnóstico.

Falhas temporárias de rede e respostas HTTP 429 ou 5xx têm novas tentativas. Ao atingir o prazo global de 24 minutos, a execução cancela requisições e esperas pendentes e registra a checagem interrompida e as não executadas. O resumo do workflow inclui o relatório parcial. Uma quebra de contrato detectada gera código 1 e abre a issue "Verificação semanal do PNCP falhou" ou comenta na que estiver aberta. Uma execução inconclusiva gera código 2 e um aviso no workflow. Para rodar localmente, use `node test/pncp-contract.mjs`.

## Diagnóstico do PNCP

Abra [`pncp-diagnostic.html`](../public/pncp-diagnostic.html) servido pelo mesmo domínio HTTPS da aplicação. **Verificar acesso** consulta diretamente o PNCP na página e no Worker. **Cancelar** interrompe a verificação; **Salvar evidência** baixa um JSON com origem, data, navegador, status/cabeçalhos legíveis e resultado das operações.

A sondagem direta da página lê até 5 MiB da resposta. Ao exceder o limite, a leitura é cancelada e o erro é registrado no relatório junto com o status e os cabeçalhos disponíveis.

O diagnóstico cobre buscas dos cinco tipos, paginação, ordenação/UF, filtros, sugestões, catálogos, detalhes e registros filhos. Usa documentos públicos definidos em [`public/pncp-diagnostic.js`](../public/pncp-diagnostic.js); quando disponíveis, escolhe os filhos retornados pelas listagens.

Uma resposta vazia ou HTTP 404 não comprova a consulta de um registro existente. O significado de 404 depende do recurso, conforme [Consultas ao PNCP](consultas-pncp.md). CORS, TLS e falhas de rede podem impedir que o JavaScript leia o status HTTP.

Verifique a aplicação nos navegadores e dispositivos usados pelo público, incluindo retomada de uma aba suspensa. Testes com dados sintéticos, viewport móvel ou WebKit automatizado não substituem consultas reais, dispositivo móvel ou Safari. Desempenho e acesso ao PNCP dependem da origem, da rede, do navegador e dos limites configurados.
