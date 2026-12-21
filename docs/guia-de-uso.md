# Guia de uso

Este guia explica como pesquisar no [Contratos Web](https://contratos-web.net.br/). A aplicação consulta diretamente o Portal Nacional de Contratações Públicas (PNCP); os dados exibidos são os da fonte no momento da consulta.

## Escolher o tipo de documento

O seletor ao lado da busca alterna entre cinco tipos:

- **Editais**: editais e avisos de contratações (licitações, dispensas e inexigibilidades);
- **Atas**: atas de registro de preços;
- **Contratos**: contratos e empenhos.
- **IRP** reúne as intenções de registro de preços.
- **PCA** reúne os planos de contratações anuais de cada órgão.

Cada tipo tem colunas, filtros e ordenações próprios. Trocar o tipo reinicia os critérios.

## Acompanhar oportunidades

Nos detalhes de um documento, use a estrela para adicioná-lo aos **Favoritos**. Abra **Buscas prontas e dicas** para consultar a lista ou remover um favorito. Cabem até 100 documentos neste navegador.

Em **Minhas buscas**, salve os critérios e execute a consulta. Ao buscar novamente ou atualizar a primeira página, o aplicativo compara até 100 resultados identificáveis com a consulta anterior. O aviso separa os novos na página dos atualizados. Abra o histórico da busca para conferir os documentos e os campos que mudaram. Uma mudança de posição pode trazer um documento antigo para a primeira página. O histórico conserva as últimas cinco consultas com mudanças e é apagado ao remover a última busca com aqueles critérios.

O acompanhamento acontece ao consultar o PNCP. Não há notificações em segundo plano. Os dados ficam no navegador e podem ser perdidos se o armazenamento estiver indisponível ou for limpo. O destaque **Prazo próximo** sinaliza o encerramento em até sete dias das propostas, da manifestação de interesse ou da vigência. Datas sem hora consideram o fim do dia em Brasília.

## Navegar pelo ciclo da contratação

Abra **Ciclo da contratação** na aba **Detalhes**. A etapa atual aparece em negrito. Em editais e atas, abra as listagens vinculadas e escolha **Abrir Ata** ou **Abrir Contrato**. Use **Voltar** para recuperar a aba anterior. O PNCP pode publicar um contrato sem ata.

Um controle PNCP explícito permite abrir o edital indicado no item do plano ou a unidade de planejamento indicada no edital. O atalho **Consultar PCA do órgão** usa o órgão e o exercício como contexto. Confira os itens antes de concluir que a contratação integra aquele plano.

## Exportar para Excel

Em **Exportar**, escolha **Excel (.xlsx)** para consultas com até 100 documentos. No celular, use o menu de mais ações. As abas **Documentos**, **Itens**, **Resultados**, **Arquivos**, **Detalhes** e **Listagens** compartilham a coluna `documentoPNCP`. Os arquivos têm links de download. Confira **Avisos** para identificar seções incompletas. Identificadores e números que podem exceder a precisão do Excel ficam como texto.

Para PCA e IRP, **Itens em Excel** coleta somente os itens e as unidades necessárias. Essa opção evita a espera pelo histórico. Em planos extensos, restrinja a busca por órgão e ano. Se uma célula ultrapassar 32.767 caracteres, use o JSON.

## Consultar uma intenção de registro de preços

1. Selecione **IRP** e escolha **Prazo aberto** ou [abra a busca de IRPs com prazo aberto](https://contratos-web.net.br/?tipos_documento=irp&status=vigente). Use os filtros de **Prazo de manifestação** para delimitar o período. O prazo indica até quando outros órgãos podem manifestar interesse.
2. Para filtrar por município, digite ao menos três caracteres e escolha uma sugestão do PNCP. Em IRPs, o portal usa identificadores próprios de município.
3. Abra o resultado para conferir os detalhes, os itens e os arquivos. A aba **Histórico** consulta o PNCP ao ser aberta e pode levar mais de um minuto. Você pode consultar as outras abas enquanto aguarda. Ao reabrir uma página do histórico em até um minuto, o painel pode reutilizar a resposta anterior. A exportação consulta a fonte novamente.

O CSV traz uma linha por IRP. Para obter itens, links dos arquivos e eventos, escolha **Exportação completa**. Como a coleta do histórico pode demorar, delimite a busca e confira os avisos no JSON.

## Consultar um plano de contratações anual

1. Selecione **PCA** ou [abra a busca de planos](https://contratos-web.net.br/?tipos_documento=pcaorgao). Pesquise pelo nome do órgão. Em **Filtros**, escolha **Ano** para limitar o exercício. Também é possível filtrar por órgão, esfera e poder.
2. Abra o plano. **Detalhes** mostra o valor consolidado e a quantidade de itens. A tabela usa o valor do índice de busca. Se o PNCP atualizar as duas fontes em momentos diferentes, o painel avisa quando os valores divergem.
3. Consulte **Categorias** para ver os totais por tipo de despesa. Em **Unidades**, escolha **Ver itens da unidade** para consultar descrições, quantidades, datas desejadas e valores informados. Use **Voltar** para retornar ao plano. A URL permite compartilhar a unidade e a aba aberta.

O CSV contém uma linha por órgão e exercício. Para obter os itens, delimite a busca e escolha **Exportação completa**. O JSON organiza os itens por unidade. Planos muito grandes podem ultrapassar os limites de coleta mesmo quando a busca retorna um único órgão. Confira os avisos e a seção `erros` no arquivo. O planejamento pode mudar ao longo do exercício e não garante a abertura de uma licitação.

## Pesquisar

Digite palavras do objeto, do órgão ou outros termos no campo de busca e pressione **Enter** ou o botão de lupa. Os atalhos `/` e `Ctrl+K` (`⌘K` no macOS) levam ao campo de busca. Durante a consulta, o botão de lupa vira **Cancelar pesquisa**.

Ao abrir a página sem critérios, a aplicação mostra os documentos atualizados mais recentemente no PNCP do tipo escolhido. As ordenações **Mais recentes** e **Mais antigas** seguem a data de atualização do registro, não a de publicação.

### Buscas prontas e buscas salvas

O botão de marcador no fim do campo de busca abre **Buscas prontas e dicas**:

- **Buscas prontas** pesquisam editais de serviço divulgados, com itens em andamento ou homologados, por fornecedor ou tema: Microsoft, Oracle, Adobe, Symantec e Broadcom, antivírus e proteção de endpoints, Graebert e CAD, MongoDB e NoSQL, e, só na esfera federal e em pregão eletrônico, desenvolvimento de software e infraestrutura/service desk. Escolher uma preenche o texto (os termos combinados com `OR`) e os filtros e pesquisa na hora; depois, ajuste os filtros se precisar.
- **Minhas buscas** guarda neste navegador a busca atual (texto, mesmo que ainda não pesquisado, filtros, status e tipo de documento) com o nome que você escolher. Um nome já usado é substituído. Cabem até 30 buscas; o **×** remove uma delas. Se o armazenamento falhar, o painel informa que a busca fica disponível apenas na sessão atual. As buscas salvas não vão para outros navegadores; para compartilhar uma consulta, copie o link.

A busca textual aceita até 1.000 caracteres, o suficiente para listas de termos com `OR`.

### Combinar termos

A busca do PNCP aceita operadores. A seção **Dicas de busca** do mesmo painel mostra estes exemplos, e cada um pode ser escolhido para preencher a busca:

| Para encontrar | Digite | Exemplo |
| --- | --- | --- |
| Todas as palavras | os termos separados por espaço | `microsoft office` |
| Qualquer uma delas | `OR`, em maiúsculas, entre os termos | `microsoft OR o365 OR office` |
| Excluir um termo | `NOT` antes do termo | `office NOT microsoft` |
| Uma frase exata | o texto entre aspas | `"microsoft office"` |

Maiúsculas não fazem diferença nos termos. `or` minúsculo é tratado como palavra comum, e `-` e `*` não funcionam como operadores. A busca não se restringe ao objeto: uma busca por `microsoft` traz, por exemplo, compras de notebooks com Windows, porque o termo aparece nos itens. Segundo o PNCP, o texto é procurado conforme o tipo de documento:

- **Editais**: número de controle PNCP (com máscara), número da contratação (número e ano), descrição do objeto e informação complementar, CNPJ/nome do órgão e código/nome da unidade (inclusive sub-rogados), descrição ou informação complementar dos itens, GTIN, NCM/NBS, patrimônio ou registro imobiliário, fornecedor ou arrematante (CNPJ, CPF, nome ou identificação estrangeira) e ano da contratação;
- **Atas**: número de controle PNCP da ata e da contratação, número/ano da ata e número do processo, objeto e informação complementar, órgão e unidade da contratação (inclusive sub-rogados) e órgão/unidade das partes envolvidas;
- **Contratos e empenhos**: número de controle PNCP do contrato/empenho e da contratação, número do processo, objeto e informação complementar, órgão e unidade compradora/executora (inclusive sub-rogados), fornecedor/arrematante e subcontratado (nacionais ou estrangeiros), chave da NF-e, número do empenho e dados da emenda parlamentar (código, número, tipo e autor).

Não há como restringir a busca a um desses campos. A lista do tipo selecionado também aparece em **Onde a busca procura**, nas dicas de busca.

## Filtrar

O botão **Filtros** abre o modal com todos os filtros compatíveis com o tipo:

- **Principais** reúne os mais usados: período de publicação, início do recebimento de propostas (editais) ou da vigência (atas e contratos), UF, município, órgão, modalidade, situação, faixas de valor e fornecedor (conforme o tipo).
- **Status temporal** dos editais: recebendo propostas, em julgamento (propostas encerradas), encerradas ou todos; de atas e contratos: vigentes, não vigentes ou todos. Em IRPs, escolha prazo aberto, prazo encerrado ou todos.
- **Buscar filtro pelo nome** encontra rapidamente um filtro específico, por exemplo "valor" ou "homologação".
- Campos de lista abrem opções pesquisáveis.
- Fora da pesquisa de IRPs, **Município** e **Município do fornecedor** usam a relação oficial do IBGE: ao abrir, mostram as capitais (ou os municípios das UFs já escolhidas) e filtram a partir da primeira letra, sem acento e com a UF no nome (por exemplo `Bom Jesus/PI`). Digitar a UF junto, como "bom jesus pi", também funciona.
- Órgão, unidade, fornecedor, fonte/plataforma, partes envolvidas e os campos sub-rogados dependem da busca do PNCP, que exige ao menos três caracteres. Antes disso, a lista mostra as opções **usadas recentemente** neste navegador.
- Datas e valores com **mínimo**/**máximo** ou **a partir de**/**até** formam intervalos; preencha só um lado para limitar apenas esse lado.
- Números seguem o padrão brasileiro: vírgula para decimais e ponto apenas para separar milhares. Valores em reais aparecem como `R$ 1.000,50`, percentuais aceitam só dígitos, vírgula e `%` (por exemplo `5,25%`) e quantidades usam vírgula (`1.500,5`). Um número com ponto no lugar da vírgula, como `1000.50`, é indicado como inválido e impede aplicar os filtros até ser corrigido.

Os filtros se combinam: o resultado precisa atender a todos. Dentro de um mesmo filtro de lista, as opções escolhidas se somam (qualquer uma delas serve). As alterações valem somente depois de **Aplicar e pesquisar**; fechar o modal descarta o rascunho. O número ao lado de **Filtros** indica quantos critérios estão ativos, e **Limpar filtros** remove todos.

O ícone de funil no cabeçalho de uma coluna abre diretamente o filtro correspondente.

Em atas, **Ata cancelada** pode ser combinado com **Status temporal**. As colunas **Fim da vigência** (em atas e contratos) e **Cancelada** (em atas) abrem os filtros correspondentes. Para filtrar por **Partes envolvidas**, digite parte do nome e escolha uma sugestão do PNCP.

Se um campo estiver inválido ao aplicar os filtros, o modal mantém o rascunho e leva você até o campo. Se você começou a digitar uma data, complete o dia, o mês e o ano ou limpe o campo antes de pesquisar. Valores negativos são recusados. Em listas extensas, digite parte do nome ou o ID para encontrar opções além das primeiras 50.

## Ler os resultados

- A tabela mostra até 100 documentos por página; no celular, os resultados aparecem como cartões, e o menu **Mais** alterna para tabela.
- Clicar no título de uma coluna ordenável alterna entre ordem crescente e decrescente; o seletor de ordenação oferece as opções do PNCP para o tipo.
- O botão de colunas escolhe quais colunas aparecem, sua ordem e largura; a escolha fica salva neste navegador para cada tipo. Em editais, a lista de colunas também oferece os dados que o PNCP mostra em cada edital: **Início das propostas** e **Fim das propostas** (data e hora), **Amparo legal**, **Modo de disputa**, **Registro de preços**, **Fonte orçamentária**, **Fonte/Plataforma**, **Órgão sub-rogado** e **Unidade sub-rogada**.

### Janela de 10.000 resultados

O PNCP permite navegar somente pelos primeiros 10.000 resultados de uma pesquisa. Quando o total é maior, um ícone de alerta aparece ao lado da contagem. Para alcançar os demais documentos, refine a pesquisa (por exemplo, por período, UF ou órgão).

## Ver os detalhes

Clique em uma linha ou cartão para abrir o painel de detalhes. Na aba **Detalhes**, a identificação (Controle PNCP, documentos de origem, fonte e processo eletrônico) e os campos principais (como órgão, situação, valor e datas) aparecem primeiro, com peso de fonte normal; o link de **Controle PNCP** abre a página oficial do documento. As abas mostram todos os campos, itens, arquivos, documentos vinculados e o histórico. Abas de listas carregam em segundo plano; com economia de dados ativada, elas só carregam quando selecionadas.

Em editais, a aba **Itens** mostra, para cada item já homologado, o **resultado homologado** separado dos valores estimados: fornecedor, quantidade, valor unitário e total homologados, data do resultado e quanto o valor unitário homologado ficou abaixo ou acima do estimado. Em registro de preços, aparece um resultado por fornecedor classificado. O CPF de fornecedores pessoa física não é exibido. Os resultados são consultados no PNCP quando a aba Itens é aberta.

Se a consulta de uma aba falhar, use **Tentar novamente**. Ao acionar o botão pelo teclado, o foco permanece no painel da aba.

## Compartilhar

O endereço da página guarda o tipo, o texto, os filtros, a ordenação, a página e o documento aberto. Copie o link para compartilhar exatamente a mesma consulta; **Voltar** e **Avançar** do navegador também restauram as consultas anteriores.

## Exportar para CSV

O botão **Exportar** oferece, para planilhas em CSV:

- **Toda a consulta**: refaz a pesquisa no PNCP e coleta todos os resultados, até 10.000 documentos, com progresso e estimativa de tempo. Pode levar cerca de um minuto para consultas grandes e pode ser cancelada.
- **Página atual**: exporta somente os documentos da página exibida.

O arquivo usa UTF-8 com separador vírgula e inclui todas as colunas do tipo, mesmo as ocultas na tabela. Como a exportação consulta a fonte de novo, os dados podem diferir ligeiramente do que estava na tela. Abra-o no Excel, LibreOffice ou Google Planilhas.

## Exportação completa (JSON)

No mesmo menu **Exportar**, a opção **Exportação completa** gera um JSON com tudo o que o painel de detalhes mostra de cada documento e os links dos arquivos, disponível para consultas com até 100 documentos.

A exportação completa consulta, para cada documento da última pesquisa concluída, os detalhes, os itens com os resultados homologados (editais) e todas as listagens das abas do painel: arquivos, atas, contratos, partes envolvidas, empenhos, instrumentos de cobrança, termos e histórico. Faz muitas chamadas ao PNCP e respeita o mesmo limite de requisições simultâneas e por segundo das demais consultas; por isso pode levar alguns minutos. O progresso mostra os documentos concluídos, e a operação pode ser cancelada.

O arquivo `contratos-web-completa-<data>.json` traz os critérios da consulta e a lista `documentos`, uma entrada por documento com os dados da busca, os detalhes, os itens, as listagens, eventuais `erros` de consultas que falharam e a lista `arquivos`, com título, tipo, data de publicação e o link para baixar cada arquivo no PNCP. Os arquivos não são baixados junto, porque o PNCP hoje impede que o navegador leia esses downloads; abra os links para baixá-los.

O resumo distingue arquivos listados de links disponíveis. Se houver avisos, confira o campo `erros` de cada documento. Quando a quantidade de anexos muda durante a coleta, a exportação omite a listagem afetada. Se o histórico de um contrato terminar com menos eventos do que o PNCP informou, o JSON mantém os eventos recebidos e avisa que o histórico pode estar incompleto. Repita a exportação para conferir se a divergência persiste.

Se a exportação atingir o limite de tempo, chamadas ou volume de dados, refine a pesquisa por texto, período, UF ou órgão e tente novamente.

## Quando algo dá errado

Se uma página de resultados deixar de existir, a opção **Ir para a página** leva à última página disponível com os mesmos critérios.

- **PNCP instável**: a tabela mantém o último resultado confirmado; use **Tentar novamente** em alguns instantes.
- **Sem conexão**: um aviso aparece até a rede voltar.
- **Link inválido**: a aplicação explica qual parâmetro está errado e não pesquisa; ajuste os critérios ou limpe os filtros.

A página [`pncp-diagnostic.html`](https://contratos-web.net.br/pncp-diagnostic.html) verifica se o seu navegador consegue acessar o PNCP.
