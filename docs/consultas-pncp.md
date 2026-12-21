# Serviço do navegador e consultas ao PNCP

Este guia descreve `service.call(method, payload, {signal, onProgress})`, usado pela interface para comunicar-se com o Web Worker. A hospedagem entrega arquivos estáticos. Os formatos de critérios e dados usam `api_version: "2.0"`, com `edital`, `ata`, `contrato`, `irp` e `pcaorgao`.

O Worker consulta `https://pncp.gov.br/api/search` para pesquisa, filtros e sugestões, `https://pncp.gov.br/api/consulta/v1` para os campos documentais de editais e `https://pncp.gov.br/api/pncp/v1` para os demais detalhes, listagens e catálogos. A [arquitetura](arquitetura.md) descreve a ponte e o [guia de configuração](configuracao.md) informa os limites públicos.

| Método | Payload | Resultado |
| --- | --- | --- |
| `schema` | `{}` | Colunas, filtros, status, ordenações e limites |
| `execute` | `{query}` | Uma página de documentos e metadados |
| `domains` | `{type, normatives?, field?, priority?}` | Opções normalizadas e avisos; `normatives`, `field` e `priority` podem ser omitidos |
| `suggest` | `{type, field, q, size}` | Sugestões de IDs e rótulos |
| `details` | `{document, page, size}` | Quantidade e página de itens de contratação |
| `itemResults` | `{document, item}` | Resultados homologados de um item de contratação |
| `related` | `{document, resource, page, size}` | Listagem vinculada a uma contratação |
| `documentDetails` | `{document}` | Campos documentais de edital, ata, contrato, IRP ou PCA |
| `documentRelated` | `{document, resource, page, size, pagination_mode?}` | Listagem dos detalhes de qualquer tipo documental |
| `contractChild` | `{document, resource, sequence}` | Detalhes do registro filho de contrato |
| `export` | `{query, scope?}` | Buffers CSV (`ArrayBuffer[]`), nome, MIME e metadados compactos |
| `fullExport` | `{query, format?}` | Buffers (`ArrayBuffer[]`) do JSON ou XLSX, nome, MIME e metadados |

Esses métodos são locais, não URLs HTTP. Campos e métodos desconhecidos são rejeitados antes da consulta à fonte. Cancelamento rejeita a chamada com `AbortError`; erros do Worker preservam `code`, `message`, `status`, `details` e `retryable`.

## Pesquisa

`service.call("execute", {query})` recebe os critérios abaixo. Campos desconhecidos são rejeitados.

| Campo | Padrão | Valores aceitos |
| --- | --- | --- |
| `api_version` | `"2.0"` | `"2.0"` |
| `document_type` | `"edital"` | `"edital"`, `"ata"`, `"contrato"`, `"irp"` ou `"pcaorgao"` |
| `q` | `""` | Texto de até 1.000 caracteres |
| `status` | `"todos"` | Em edital: `"todos"`, `"recebendo_proposta"`, `"propostas_encerradas"` (em julgamento), `"encerradas"`; em ata, contrato e IRP: `"todos"`, `"vigente"`, `"nao_vigente"`. No PCA, apenas `"todos"` |
| `pncp_filters` | `{}` | Objeto de filtros habilitados |
| `order` | `"-data"` | Critério nativo compatível com o tipo documental, conforme a tabela abaixo |
| `page` | `1` | Inteiro positivo; `page × size` não pode superar 10.000 |
| `size` | `PNCP_PAGE_SIZE`, inicialmente `50` | `10`, `25`, `50` ou `100` |

Os campos de `query` podem ser omitidos para usar os padrões; envie `query: {}` para a consulta padrão. A interface envia explicitamente `size: 100`.

O cliente serializa os controles como `tipos_documento`, `q`, `status`, `ordenacao`, `pagina` e `tam_pagina`. As listas de filtros são unidas por `|` e codificadas uma vez. Cada página faz uma chamada de busca, além de eventuais consultas de domínios e novas tentativas em caso de falha transitória.

A pesquisa usa `/api/search` sem barra final. [Comunicado técnico nº 11/26 do PNCP](https://www.gov.br/pncp/pt-br/central-de-conteudo/comunicados/2026/no-11-26-atualizacao-tecnica-plataformas-adaptem-as-urls-usadas-para-acessar-as-apis-do-pncp).

### Intenções de registro de preços

A pesquisa `irp` aceita `anos`, `orgaos`, `unidades`, `esferas`, `poderes`, `ufs`, `municipios`, `modalidades`, `tipos`, `situacoes`, `exigencia_conteudo_nacional`, `permite_adesao`, `data_publicacao_inicio/fim` e `data_fim_vigencia_inicio/fim`. O último par delimita o prazo de manifestação. Os status `vigente` e `nao_vigente` correspondem a prazo aberto e encerrado. O campo `municipios` usa o ID retornado pelo PNCP para IRPs.

A identidade usa o controle `{cnpj}-3-{sequencial}/{ano}`. A rota da IRP tem as listagens `/itens`, `/arquivos` e `/historico`, com `pagina`, `tamanhoPagina` e contagem em `/quantidade`. O histórico é consultado ao abrir a aba ou exportar o JSON completo. A contagem e a página de histórico são solicitadas em paralelo.

A exportação completa inclui `listagens.itens`, `listagens.arquivos` e `listagens.historico`. Os itens têm `sequencial` e `fields`. O valor unitário estimado é omitido quando `indicadorValorSigiloso` é verdadeiro. Os links de arquivos usam `urlDownload` do PNCP.

### Planos de contratações anuais

A pesquisa `pcaorgao` aceita `anos`, `orgaos`, `esferas` e `poderes`. A identidade do plano é `{type: "pcaorgao", cnpj, ano}`. A unidade acrescenta `sequencial` com o valor de `sequencialPca`. Esse número difere do código da unidade.

As rotas abaixo são relativas a `/api/pncp/v1/orgaos/{cnpj}/pca/{ano}`.

| Dados | Rota | Paginação |
| --- | --- | --- |
| Consolidado do órgão | `/consolidado` | Registro único |
| Categorias | `/valorescategoriaitem` | Lista paginada localmente |
| Unidades | `/consolidado/unidades` | `pagina` e `tamanhoPagina`, total em `/quantidade` |
| Consolidado da unidade | `/{sequencial}/consolidado` | Registro único |
| Itens | `/{sequencial}/itens` | `pagina` e `tamanhoPagina`, total em `/{sequencial}/itens/quantidade` |

O CSV preserva `valor_global` do índice. O JSON completo registra também `valorTotal` nos detalhes consolidados, as categorias em `listagens.categorias` e os dados de cada unidade em `listagens.unidades[].detalhes` e `listagens.unidades[].itens`. Uma falha na coleta de itens é registrada em `erros` com o sequencial da unidade.

### Ordenações por tipo de documento

O seletor usa as opções oferecidas pelo portal oficial em [editais](https://pncp.gov.br/app/editais), [atas](https://pncp.gov.br/app/atas) e [contratos](https://pncp.gov.br/app/contratos). A interface, a validação de consultas e os parâmetros da URL usam o mesmo catálogo.

| Tipo | Ordenações disponíveis |
| --- | --- |
| Todos | `-data` (mais recentes), `data` (mais antigas), `relevancia` (relevância, com ou sem texto de busca). `data` e `-data` seguem a data de atualização do registro no PNCP, não a de publicação; por isso a ordenação pelo título da tabela fica na coluna Atualização |
| Edital | `numero_controle_pncp` (controle PNCP), `-valor_total_estimado` (valor total estimado) |
| IRP | `numero_controle_pncp` (controle PNCP) |
| PCA | Apenas as ordenações comuns |
| Ata | Apenas as ordenações comuns (`-data`, `data`, `relevancia`), seguindo o portal oficial |
| Contrato | `numero_contratacao` (número da contratação), `numero_controle_pncp` (controle PNCP), `data_inicio_vigencia` (início da vigência), `valor_global` (valor global) |

Os códigos são enviados exatamente como no PNCP. A aplicação preserva a ordem retornada pela fonte. Selecionar uma ordenação reinicia na página 1; trocar o tipo documental restaura `-data`. Links com uma ordenação incompatível exibem um erro antes de consultar o PNCP.

### URL compartilhável da interface

Os parâmetros GET da página são lidos pela interface estática. Os critérios de busca compõem o payload de `execute`; `detalhe` e `aba` controlam o painel de detalhes:

| Parâmetro | Padrão | Formato |
| --- | --- | --- |
| `tipos_documento` | `edital` | Um tipo: `edital`, `ata`, `contrato`, `irp` ou `pcaorgao` |
| `q` | Vazio | Texto de até 1.000 caracteres, codificado pela URL |
| `status` | `todos` | Status temporal compatível com o tipo documental |
| `ordenacao` | `-data` | Código da tabela de ordenações, compatível com `tipos_documento` |
| `pagina` | `1` | Inteiro de 1 a 100; a interface usa 100 registros por página |
| Nome de filtro habilitado | Ausente | Tipo e compatibilidade publicados no catálogo |
| `detalhe` | Ausente, painel fechado | `edital/{cnpj}/{ano}/{sequencial}`, `contrato/{cnpj}/{ano}/{sequencial}`, `ata/{cnpj}/{anoCompra}/{sequencialCompra}/{sequencialAta}`, `irp/{cnpj}/{ano}/{sequencial}`, `pcaorgao/{cnpj}/{ano}` ou `pcaorgao/{cnpj}/{ano}/{sequencialPca}` |
| `aba` | `detalhes`, quando há `detalhe` | Identificador de aba compatível com o documento selecionado |

Listas aceitam `ufs=SP%7CDF` ou parâmetros repetidos como `ufs=SP&ufs=DF`; a URL gerada usa uma única lista separada por pipe e codificada uma vez. Booleanos exigem `true` ou `false`, inclusive quando o valor é Não. Inteiros preservam zero; decimais são strings com ponto, sem perda de precisão; IDs e código IBGE preservam zeros à esquerda. Datas usam `AAAA-MM-DD`. Controles e filtros de valor único não aceitam parâmetros repetidos. Filtros sem valor, tipos incompatíveis, datas inválidas e intervalos invertidos produzem aviso e impedem a pesquisa inicial. `q` aceita texto vazio.

A inicialização e o recarregamento consultam diretamente a página indicada. Aplicar texto/filtros, trocar ordenação ou tipo começa na página 1 e fecha os detalhes; paginação atualiza `pagina`. A URL muda ao iniciar a consulta, inclusive quando ela falha ou é cancelada. Atualizar usa a página da última consulta concluída; repetir uma falha usa a página solicitada. Consultas idênticas não criam entradas duplicadas. Voltar/Avançar leem a URL e restauram controles/colunas e o painel sem inserir outra entrada no histórico. A pesquisa só se repete quando seus critérios ou página mudam; respostas tardias não alteram a URL nem os resultados atuais.

`tipos_documento`, `ordenacao` e `pagina` ficam explícitos na URL; texto vazio, status `todos` e filtros ausentes são omitidos. O caminho da hospedagem, o fragmento e parâmetros externos são preservados; somente os controles e filtros reconhecidos tornam-se critérios do PNCP. A validação de pertencimento aos domínios continua no Worker. A URL compartilha critérios e página, sem garantir uma fotografia dos resultados da fonte.

Abrir um documento escreve `detalhe` e `aba`; clicar em outra aba ou selecioná-la pelo teclado atualiza `aba`. Fechar o painel remove ambos os parâmetros. Um link direto carrega o documento e todas as primeiras páginas das listagens em segundo plano, independentemente dos resultados da busca. Se `tipos_documento` estiver ausente, a busca assume o tipo de `detalhe`; quando explícito, o tipo da busca é preservado. Um link sem `aba` abre **Detalhes**. Trocar de aba pelo histórico do navegador não repete consultas do documento já aberto.

| Tipo selecionado em `detalhe` | Valores de `aba` |
| --- | --- |
| `irp` | `detalhes`, `itens`, `arquivos`, `historico` |
| `pcaorgao` sem sequencial | `detalhes`, `unidades`, `categorias` |
| `pcaorgao` com sequencial | `detalhes`, `itens` |
| `edital` | `detalhes`, `itens`, `arquivos`, `atas`, `contratos`, `historico` |
| `ata` | `detalhes`, `partesenvolvidas`, `contratos`, `arquivos`, `historico` |
| `contrato` | `detalhes`, `empenhos`, `instrumentocobranca`, `termos`, `arquivos`, `historico` |

O CNPJ usa 12 caracteres de A–Z ou 0–9 seguidos de dois dígitos verificadores, o ano exige quatro dígitos e sequenciais são inteiros positivos de até 256 dígitos. Esses identificadores permanecem strings, sem arredondamento; CNPJ mantém zeros à esquerda e sequenciais são normalizados. Barras em `detalhe` são codificadas como `%2F` na URL gerada. Repetições de `detalhe`/`aba`, identificação incompleta, aba incompatível ou `aba` sem `detalhe` invalidam o link antes das consultas. O título usa a linha da busca quando disponível; em links sem essa linha, usa os dados nativos do documento.

### Filtros disponíveis

| Campos | Formato |
| --- | --- |
| `ufs` | Lista de siglas, por exemplo `["DF", "GO"]` |
| `orgaos`, `unidades`, `municipios` | Listas de IDs numéricos como strings, obtidos dos domínios ou sugestões; `municipios` usa o ID do PNCP em IRP e o código IBGE da relação local nos demais tipos |
| `codigo_ibge` | String com exatamente sete dígitos, por exemplo `"5300108"`; não é o ID de `municipios` |
| `srp` | Booleano `true` ou `false`; omitir o filtro não restringe por SRP |
| `indicador_orcamento_sigiloso`, `exigencia_conteudo_nacional` | Booleanos `true` ou `false` da contratação. IRP também aceita `exigencia_conteudo_nacional` |
| `possui_emenda_parlamentar` | Booleano `true` ou `false` de vínculo com emenda parlamentar |
| `tem_ata_registro_preco`, `tem_contrato_empenho`, `tem_nfe_contrato` | Booleanos de vínculo da contratação com ata, contrato ou empenho e nota fiscal do contrato, respectivamente |
| `fontes` | Lista de IDs dos sistemas de origem obtidos por sugestões do PNCP; corresponde a `usuario_id`, não à fonte orçamentária |
| `modos_disputa` | Lista de IDs de modos de disputa conferidos no domínio do PNCP |
| `tipos` | Lista de IDs de instrumentos convocatórios conferidos no domínio do PNCP |
| `fontes_orcamentarias` | Lista de IDs conferidos no domínio do PNCP |
| `normativos_base`, `amparos_legais` | Listas de IDs; os amparos são conferidos no domínio condicionado pelos normativos selecionados |
| `esferas` | Lista com `F`, `E`, `M`, `D` ou `N` |
| `poderes` | Lista com `E`, `L`, `J` ou `N` |
| `modalidades`, `situacoes` | Listas de IDs como strings, conferidos no domínio do PNCP |
| `situacoes_item` | Lista de IDs como strings, conferidos em `item_situacoes` |
| `tipos_item` | String única: `"S"` (serviço) ou `"M"` (material) |
| `criterios_julgamento` | Lista de IDs conferidos no domínio de mesmo nome |
| `categorias_leilao` | Lista de IDs conferidos em `item_categorias_leilao`; não restringe implicitamente a modalidade |
| `beneficios` | Lista de IDs conferidos em `item_beneficios`; condição aplicável ao item, distinta de benefício aplicado no resultado |
| `incentivo_produtivo_basico` | Booleano `true` ou `false` |
| `aplicabilidade_margem_preferencia_normal`, `aplicabilidade_margem_preferencia_adicional` | Booleanos `true` ou `false` de aplicabilidade no item; não indicam que a preferência foi aplicada ao resultado |
| `anos` | Lista de valores fornecidos no domínio de anos do PNCP, como `["2026", "20", "20260"]`, preservados como strings; opções exibidas em ordem numérica crescente |
| `data_publicacao_inicio`, `data_publicacao_fim` | Datas reais no formato `AAAA-MM-DD` |
| `valor_total_estimado_min`, `valor_total_estimado_max` | Decimais não negativos como strings com ponto, por exemplo `"1000.50"`. Com orçamento sigiloso, o PNCP indexa o valor como zero: esses editais entram em tetos baixos e na ordenação por valor, mas a aplicação mostra e exporta o valor vazio, como os valores estimados dos itens sigilosos |
| `valor_total_homologado_min`, `valor_total_homologado_max` | Mesmo formato decimal |

Os demais filtros estão abaixo. A notação `min/max` e `inicio/fim` representa parâmetros separados.

| Filtros | Formato e domínio |
| --- | --- |
| `orgaos_subrogados`, `unidades_subrogadas`, `fornecedores` | Listas de IDs numéricos em strings, obtidos por opções parciais ou sugestões; edital e contrato |
| `permite_adesao` | Booleano em ata e IRP |
| `tipos_margens_preferencia` | ID único em string, conferido no domínio; apenas edital, pois o portal não oferece esse filtro para contratos |
| `unidades_medida` | Lista de textos em `item_unidades_medida`, preservando caixa e espaços |
| `item_quantidade_min/max`, `item_valor_unitario_estimado_min/max`, `item_valor_total_estimado_min/max` | Decimais não negativos em strings |
| `situacoes_resultado` | Lista de IDs conferidos em `resultado_item_situacoes` |
| `reservas_remanescentes` | Lista de IDs: `"1"` Não se aplica, `"2"` Remanescente, `"3"` Cadastro de reserva |
| `ordem_classificacao_min/max` | Inteiros JSON não negativos e seguros; zero é preservado |
| `indicador_subcontratacao`, `indicador_aplicacao_margem_preferencia`, `indicador_aplicacao_beneficio_me_epp`, `indicador_aplicacao_criterio_desempate` | Booleanos do resultado, distintos das condições de aplicabilidade do item |
| `data_homologacao_inicio/fim` | Datas reais `AAAA-MM-DD`, referentes ao resultado |
| `resultado_quantidade_homologado_min/max`, `resultado_valor_unitario_homologado_min/max`, `resultado_valor_total_homologado_min/max` | Decimais não negativos em strings |
| `resultado_percentual_desconto_min/max` | Decimais em strings entre `"0"` e `"100"`, sem `%` |
| `municipios_fornecedor` | Lista de códigos IBGE em strings; a interface os obtém da relação local de municípios |
| `paises_fornecedor` | Lista de IDs alfabéticos de três letras do catálogo, como `"BRA"`; não enviar códigos BCB |
| `portes_fornecedor`, `naturezas_juridicas` | Listas de IDs numéricos em strings, conferidas nos catálogos; zeros à esquerda são preservados |
| `tipos_contrato` | Lista de IDs conferidos no domínio de contratos; exclusivo de contrato |
| `possui_nfe` | Booleano exclusivo de contrato |
| `fornecedores_subcontratados` | Lista de IDs numéricos em strings obtidos por opções parciais ou sugestões; exclusivo de contrato |
| `data_assinatura_inicio/fim` | Datas reais `AAAA-MM-DD`; ata e contrato |
| `data_inicio_vigencia_inicio/fim` | Datas reais `AAAA-MM-DD`; restringem a data de início da vigência em atas e contratos e, em editais, o início do recebimento de propostas (o PNCP indexa esse período como vigência). A capacidade informa o rótulo de edital em `labels_by_document` |
| `data_fim_vigencia_inicio/fim` | Datas reais `AAAA-MM-DD` que limitam o fim da vigência do contrato ou da ata ou o prazo de manifestação da IRP |
| `situacao_ata` | Exclusivo de atas. `true` para canceladas e `false` para não canceladas. Pode ser combinado com o `status` de vigência |
| `partes_envolvidas` | Exclusivo de atas. Lista de IDs retornados nas sugestões do PNCP, com a pontuação preservada |
| `valor_global_min/max` | Decimais não negativos em strings; exclusivo de contrato |

Filtros de itens, resultados e características de fornecedores nessa tabela são exclusivos de edital, exceto onde indicado. Confira `documents` no esquema para a compatibilidade dos demais campos. Intervalos invertidos são rejeitados antes da rede; decimais são comparados sem conversão para ponto flutuante.

As listas devem conter de 1 a 100 strings; não envie nomes de órgãos no lugar dos IDs nem caracteres `|` dentro dos valores. Os intervalos devem ter início ou mínimo menor ou igual ao fim ou máximo. `status` representa o período de recebimento de propostas em editais e a vigência em atas/contratos; `situacoes` é um filtro separado de situação da contratação.

Booleanos exigem valores JSON, sem aspas: `false` é enviado ao PNCP como `false`. Omitir o argumento não restringe por aquela condição. Ausência de informação não é convertida em `false`; registros com `null` ficam fora tanto de Sim quanto de Não. `tem_nfe_contrato` é um vínculo da contratação; `possui_nfe` é exclusivo de contratos. Os critérios de modo de disputa e modalidade são enviados juntos à fonte.

```json
{"api_version":"2.0","document_type":"edital","q":"firewall","pncp_filters":{"fontes":["3","5"],"modos_disputa":["1","3"],"indicador_orcamento_sigiloso":false,"tem_contrato_empenho":true},"page":1,"size":10}
```

Filtros de itens selecionam **contratações** na busca nativa. Tabela e CSV continuam contendo uma linha por contratação. Os detalhes exibem todos os itens, inclusive os que não satisfazem os critérios. Uma condição verdadeira na busca pode coexistir com itens que a informam como falsa nos detalhes. Não há garantia de que condições diferentes incidam sobre o mesmo item; a aplicação não aplica um refinamento local para impor essa correlação. Os nomes enviados à busca continuam sendo `categorias_leilao` e `beneficios`, embora os domínios usem aliases.

`service.call("schema", {})` informa `columns`, `columns_by_document`, `capabilities`, `statuses`, `statuses_by_document`, `orders`, `orders_by_document`, `order_labels` e `limits`. O catálogo em [`src/pncp-arguments.json`](../src/pncp-arguments.json) contém 91 argumentos: sete controles reservados ao adaptador e 84 filtros. São 72 aplicáveis a edital, 24 a ata, 31 a contrato, 16 a IRP e 4 a PCA. `columns`, `statuses` e `orders` usam os padrões de edital; os mapas por documento fornecem os valores próprios de cada tipo, e `order_labels` contém os nomes exibidos no seletor. A compatibilidade de filtros é definida por `documents`.

Atas aceitam `ufs`, `orgaos`, `unidades`, `municipios`, `esferas`, `poderes`, `anos`, `modalidades`, `tipos`, `permite_adesao`, `data_publicacao_inicio/fim`, `data_assinatura_inicio/fim` e `data_inicio_vigencia_inicio/fim`. A atualização da busca de atas inclui `fontes`, `normativos_base`, `amparos_legais`, `modos_disputa`, `partes_envolvidas`, `situacao_ata` e `data_fim_vigencia_inicio/fim`. [Comunicado nº 12/26 do PNCP](https://www.gov.br/pncp/pt-br/central-de-conteudo/comunicados/2026/no-12-26-novidade-no-pncp-paginas-de-busca-serao-atualizadas-na-quarta-feira-25-11).

Cada capacidade também informa `label` (e, quando o mesmo parâmetro tem significado próprio num tipo, `labels_by_document`), `group`, `input_hint`, `help_text`, `cardinality`, `domain_source`, `domain_kind`, `evidence` e `validation_status`. `input_hint` fornece exemplos para o placeholder; `help_text` está vazio. `description` mantém a descrição técnica do argumento. O tipo `enum` é singular: `tipos_item` e `tipos_margens_preferencia` usam uma string escolhida no domínio. Unidades de medida preservam caixa e espaços; `UNIDADE` e `Unidade ` são valores distintos.

`state: enabled` informa disponibilidade. `validation_status` classifica a validação como `sampled_live` (amostragem da fonte), `integration_tested` (cobertura automatizada da aplicação) ou `operator_declared` (declaração via [PNCP_VALIDATED_FILTERS](configuracao.md#metadados-de-validação-dos-filtros)). Essas classificações não garantem todas as combinações de filtros ou a disponibilidade do PNCP. Para conferir a integração em um domínio, use o [diagnóstico do PNCP](validacao.md#diagnóstico-do-pncp).

### Resposta da pesquisa

| Campo | Significado |
| --- | --- |
| `data` | Documentos da página, na ordem retornada pelo PNCP |
| `document_type` | Tipo documental solicitado |
| `page`, `size`, `last_page` | Paginação solicitada e última página acessível |
| `total`, `source_total` | Total informado pela fonte |
| `accessible_total`, `last_row` | Menor valor entre o total e 10.000 |
| `window_limited` | Indica que o total ultrapassa a janela de 10.000 documentos |
| `collection_complete` | `false` na resposta de uma página de pesquisa |
| `snapshot_guaranteed` | `false`: a fonte pode mudar entre chamadas |
| `source` | Fonte utilizada (`pncp`) |
| `request_id`, `api_version` | Identificação da operação e versão do contrato |
| `started_at`, `finished_at`, `elapsed_ms` | Início, término e duração da operação |
| `upstream_requests` | Número de chamadas à fonte, incluindo domínios e tentativas |
| `effective_filters` | Critérios enviados, com os nomes nativos do PNCP |
| `warnings` | Avisos, como janela limitada ou identidade ausente |

Com zero resultados, `data` é vazio e `last_page` é `1`. Uma página além do resultado atual gera `PAGE_OUT_OF_RANGE`.

Os campos documentais são definidos em [`src/schema.js`](../src/schema.js). Cada documento também contém `_identity`, `_document`, `_purchase` e, somente nos editais, `_raw`: identidade de negócio, identificadores originais por tipo, identificadores de itens (somente editais) e registro original normalizado, que alimenta os campos indexados do painel. Atas e contratos carregam os detalhes nativos e não transportam o registro bruto; com a falha dessa consulta, o painel mantém os campos projetados pela busca. Valores monetários projetados são strings decimais, e ausências são `null`. Na projeção, o tipo fica em `tipo_documento`, derivado de `document_type` da fonte; `doc_type` é apenas metadado do índice. Nos dados originais e itens, inteiros seguros podem ser números; decimais e inteiros fora da faixa segura são preservados como strings.

## Domínios e sugestões

`service.call("domains", {type, normatives, field})` aceita `type: "edital"`, `"ata"`, `"contrato"`, `"irp"` ou `"pcaorgao"`, `normatives` como lista de IDs e `field` com o nome de um filtro que possui domínio. Campos desconhecidos ou incompatíveis com o documento são rejeitados. Retorna `filters`, `warnings`, `partial_domains`, `request_id` e `queried_at`. As opções são normalizadas para `{id, label}`. Anos são preservados como fornecidos pelo PNCP, inclusive fora do formato `AAAA`, e podem ser selecionados, compartilhados na URL e usados na pesquisa e no CSV. Os valores são enviados à fonte como strings, sem conversão para número ou preenchimento com zeros.

Sem `field`, ou com um filtro da busca, a origem é `/api/search/filters`. Para os campos abaixo, apenas o catálogo solicitado é consultado:

| `field` | Endpoint PNCP | Identidade preservada |
| --- | --- | --- |
| `paises_fornecedor` | `/api/pncp/v1/paises` | ID textual, como `BRA`; não é convertido para `codigoPaisBcb` |
| `portes_fornecedor` | `/api/pncp/v1/portes-empresa` | ID como string |
| `naturezas_juridicas` | `/api/pncp/v1/naturezas-juridicas` | ID com zeros à esquerda, como `0000` |
| `situacoes_resultado` | `/api/pncp/v1/situacoes-compra-item-resultado` | ID como string, normalizado em `resultado_item_situacoes` |

Opções desses catálogos podem incluir `active: false`; a interface identifica opções inativas e permite consultar registros associados a elas. O aplicativo valida e envia os IDs do catálogo de países, sem conversão BCB.

Domínios fechados são conferidos pelo Worker antes da pesquisa e da exportação. Reservas/remanescentes usam a enumeração fixa do portal, com `domain_source: reference` e sem requisição externa para obter essas opções. Entre os domínios parciais com sugestões estão sistemas de origem, partes envolvidas, sub-rogação, fornecedores, municípios de fornecedores e unidades de medida. O `/api/search/suggest` exige ao menos três caracteres em `q` e responde 400 a termos menores. A interface usa a relação local do IBGE para os municípios (exceto em IRPs) e mostra as opções usadas recentemente nos demais campos.

As opções de IRP e PCA são carregadas sob demanda. Na inicialização, a interface pré-carrega em segundo plano as opções de `edital`, `ata` e `contrato`, os quatro catálogos compartilhados e a referência fixa. São oito operações locais `domains`, sete delas com consulta externa quando não há cache válido. As listas normalizadas ficam no `localStorage` por 4 horas desde o carregamento, sem renovar a validade em leituras. Abrir o modal preenche todos os filtros compatíveis usando essas listas; entradas vencidas são descartadas e obtidas novamente na inicialização ou no próximo uso. Falhas de uma lista não bloqueiam os demais campos; o campo afetado mostra o erro e permite tentar novamente. Quando o armazenamento local falha, a interface tenta IndexedDB e recorre à memória se ambos falharem. Na mesma aba, a validação de domínios reutiliza as respostas já obtidas pelo Worker, inclusive requisições em andamento. Se a operação que iniciou a requisição for interrompida por cancelamento, prazo ou limite próprio, quem ainda aguarda pode consultar o domínio novamente dentro do seu prazo. Ao recarregar, o Worker inicia seu próprio cache vazio.

Ao alterar normativos, a interface obtém os amparos do cache específico do tipo e conjunto de normativos ou faz uma consulta ao PNCP. Atualiza as opções, preserva os amparos válidos e remove os incompatíveis com aviso. Essas listas dependentes são carregadas sob demanda e têm a mesma validade de 4 horas; as demais opções reutilizam o domínio inicial. Enquanto essa conferência está em andamento, **Aplicar e pesquisar** e a seleção de amparos ficam desabilitados. Se houver amparos selecionados e a conferência falhar, a aplicação dos critérios permanece bloqueada; use o X do campo para remover o filtro de amparo ou tente novamente.

`service.call("suggest", payload)` recebe:

| Parâmetro | Regra |
| --- | --- |
| `type` | Obrigatório: `edital`, `ata`, `contrato`, `irp` ou `pcaorgao` |
| `field` | Obrigatório: filtro compatível com o tipo documental e com `domain_kind: suggest` |
| `q` | Texto entre 3 e 128 caracteres |
| `size` | Obrigatório: inteiro de 1 a 20; a interface envia `20` |

A resposta contém `items` com pares `{id, label}`, `request_id` e `queried_at`. Listas de domínios podem ser parciais; o retorno de sugestões depende da fonte. Campos com sugestões, como Sistema de origem (`campo=fontes`, em editais, atas e contratos), permanecem disponíveis mesmo quando não constam das opções iniciais de `/filters`, inclusive nas listas em cache. Ao digitar ao menos três caracteres, a interface consulta `/api/search/suggest` com `tipos_documento`, `campo`, `q` e `tam_pagina`. Fora da pesquisa de IRPs, Município e Município do fornecedor usam o catálogo local do IBGE, mesmo quando a lista inicial do PNCP falha. Se o catálogo local estiver indisponível, esses campos recorrem às sugestões remotas. Essas sugestões por texto não são armazenadas no cache de listas com validade de 4 horas. Seleções usam os IDs retornados pela fonte; a pesquisa e o CSV não exigem que esses IDs pertençam à lista inicial parcial.

## Itens de uma contratação

`service.call("details", {document, page, size})` exige `document: {type: "edital", cnpj, ano, sequencial}`, com CNPJ de 14 caracteres sem máscara, ano de quatro dígitos e sequencial numérico positivo, todos como strings. `page` deve ser um inteiro positivo e `size` aceita 10, 25, 50 ou 100.

Cada requisição consulta a quantidade de itens e, quando o total é positivo, a página pedida. O serviço verifica se a quantidade de itens recebida corresponde ao total informado. Retorna `data`, `page`, `size`, `total_items`, `total_pages`, `has_more`, `complete`, `source`, `api_version`, `request_id`, `queried_at`, `upstream_requests`, `pagination_note` e `snapshot_guaranteed: false`. `complete` indica que a página atual é a última; não significa que todas as páginas foram baixadas.

A interface consulta os itens em páginas de 10 registros ao abrir os detalhes e ao navegar entre suas páginas. Quando faltam identificadores originais válidos, informa a ausência e não faz uma chamada de itens.

### Resultado homologado dos itens

`service.call("itemResults", {document, item})` usa a mesma identidade de edital e o número do item (`numeroItem`, inteiro positivo). Consulta `/orgaos/{cnpj}/compras/{ano}/{sequencial}/itens/{item}/resultados`, que devolve a lista completa, sem paginação, e `204` para item sem resultado (tratado como lista vazia). Retorna `data`, `total`, `item`, `source`, `api_version`, `request_id`, `queried_at` e `upstream_requests`. Cada resultado traz `fornecedor`, `fornecedor_ni`, `tipo_pessoa`, `porte`, `situacao`, `ordem_classificacao_srp`, `quantidade_homologada`, `valor_unitario_homologado`, `valor_total_homologado`, `percentual_desconto`, `moeda_estrangeira`, `valor_nominal_moeda_estrangeira`, `data_resultado`, `data_cancelamento` e `motivo_cancelamento`; quantidades e valores são textos decimais exatos, como no restante do serviço. Respostas que não sejam uma lista de objetos, com campos de tipo incompatível ou com mais de 500 resultados são rejeitadas com `INVALID_UPSTREAM`.

Na aba **Itens**, cada item com `temResultado` mostra o resultado homologado em bloco próprio, abaixo dos valores estimados: fornecedor, situação, porte, classificação (quando há mais de um resultado), quantidade, valores unitário e total homologados, data e a comparação do unitário homologado com o unitário estimado (percentual com uma casa, calculado sobre os decimais exatos). Os valores estimados e homologados nunca são somados nem combinados numa média. O CNPJ aparece só para pessoa jurídica; de pessoa física, o painel indica "Pessoa física" sem exibir o CPF. As consultas são feitas, uma por item da página, somente com a aba Itens visível (e não em segundo plano), para não atrasar as demais abas; uma falha mostra a mensagem e um botão para repetir apenas aquele item.

## Listagens nos detalhes de uma contratação

`service.call("documentRelated", {document, resource, page, size})` usa os mesmos identificadores de contratação e os parâmetros `page` e `size` dos itens. Ao abrir os detalhes, a interface inicia as primeiras páginas dessas listagens e dos itens em segundo plano, com até duas requisições simultâneas. Pede dez registros por página em todas as listagens dos painéis de editais, atas e contratos, incluindo os itens. Cada aba preserva seu próprio estado e permite repetir uma consulta que falhou. Trocar de aba não faz nova consulta; mudar sua página consulta novamente a fonte. Fechar os detalhes, abrir outra contratação ou trocar o tipo documental cancela chamadas ativas e pendentes.

O painel usa o título da linha selecionada e começa na aba **Detalhes**, ou na aba indicada pelo link. Em uma contratação, Detalhes mostra todos os campos não vazios do registro da busca, incluindo identificação, órgão, unidade, datas, valores, condições e amparo legal, mas omite **Título** (exibido no cabeçalho), **Objeto** (exibido em destaque), **Site** (usado apenas para compor o link do PNCP), os campos de **Número**, **Ano** e **Sequencial** da contratação (não exibidos no detalhamento do PNCP), **Índice**, **Tipo de registro**, **Tipo de documento**, `createdAt` (metadado do registro da busca, sem significado documentado pela fonte), `criterio_julgamento_id` (identificador numérico omitido quando o PNCP não informa o nome) e os links **Link PNCP** e **Link do sistema de origem**; seu contador indica os campos exibidos. Identificadores ou códigos acompanhados do nome ou da descrição correspondente são omitidos; quando não há esse campo ou ele está vazio, inclusive em listas como `[null]`, o identificador permanece. O início e o fim do recebimento de propostas aparecem sem segundos e com a indicação **(horário de Brasília)**, na tabela e no painel. Valores com fuso explícito preservam o horário e mostram o offset ou UTC. Valores só com data aparecem sem horário. O campo **Controle PNCP** é um link validado para o portal em editais, atas e contratos. O campo **Fonte** aparece imediatamente após ele e, quando disponível, aponta para o sistema de origem. Em atas e contratos, **Contratação de origem** abre a contratação correspondente; em contratos, **Ata de origem** abre a ata — sempre no próprio painel, sem sair do Contratos Web. CNPJ e CPF exibidos na tabela e nos painéis usam a máscara brasileira; o CSV mantém os valores originais, sem máscara. Em seguida, **Processo eletrônico** exibe o texto **Link** quando há um endereço válido. Os contadores das outras cinco abas indicam o total de registros informado pela fonte, independentemente da página atual. Um spinner indica carregamento; `—` indica falha ou identificação insuficiente. Zero é mostrado somente quando confirmado pela fonte. No desktop, cabeçalho, descrição e abas permanecem visíveis enquanto apenas o conteúdo abaixo das abas rola; as abas aceitam setas, Home e End. Descrições extensas usam um resumo de até três linhas no desktop e um botão para ler o texto completo em um modal; no mobile, permanecem integrais na área rolável. No mobile, um seletor de seções substitui as abas e conserva contagens e estado de carregamento. A contagem da página aparece ao final da listagem, à esquerda da paginação no desktop e acima dela no mobile.

| Recurso | Campos em `data` | Serviço externo, relativo a `PNCP_DETAIL_BASE_URL` |
| --- | --- | --- |
| `arquivos` | `titulo`, `tipo`, `data_publicacao`, `url` | `/orgaos/{cnpj}/compras/{ano}/{sequencial}/arquivos` e `/arquivos/quantidade` |
| `atas` | `numero`, `numero_controle_pncp`, `data_assinatura`, `vigencia_inicio`, `vigencia_fim`, `data_cancelamento`, `orgao_cnpj`, `orgao_nome`, `unidade_codigo`, `unidade_nome`, `url` | `/orgaos/{cnpj}/compras/{ano}/{sequencial}/atas` |
| `contratos` | `numero`, `numero_controle_pncp`, `data_assinatura`, `vigencia_inicio`, `vigencia_fim`, `fornecedor_nome`, `valor_global`, `orgao_cnpj`, `orgao_nome`, `unidade_codigo`, `unidade_nome`, `url` | `/orgaos/{cnpj}/contratos/contratacao/{ano}/{sequencial}` |
| `historico` | `evento`, `nome`, `data_evento`, `justificativa` | `/orgaos/{cnpj}/compras/{ano}/{sequencial}/historico` e `/historico/quantidade` |

Todos os serviços de página recebem `pagina` e `tamanhoPagina`. Arquivos e histórico retornam listas; atas e contratos retornam um objeto com `data` e `totalRegistros`. HTTP 204 na listagem é tratado como uma página vazia, que ainda precisa ser compatível com a contagem quando ela existe. Na listagem de **Contratos/Empenhos**, HTTP 404 do serviço PNCP também significa ausência de registros: a aplicação retorna uma lista vazia com total zero e a aba exibe `Contratos/Empenhos (0)`. Quantidade ausente, outros HTTP de erro, formato inesperado ou divergência entre página e total são reportados como erros. Um corpo JSON `null` com HTTP 200 é um formato inválido e gera `INVALID_UPSTREAM`. HTTP 404 nas demais listagens continua sendo erro, salvo nas listas de empenhos e instrumentos de cobrança de um contrato, descritas abaixo.

A resposta de `documentRelated` contém `api_version`, `request_id`, `document_type`, `source`, `resource`, `data`, `page`, `size`, `total`, `total_pages`, `has_more`, `complete`, `snapshot_guaranteed: false`, `queried_at` e `upstream_requests`. O método `related`, restrito a contratações, usa o mesmo formato sem `document_type`. `complete` identifica a última página. `valor_global` preserva os decimais como string. `url` é `null` quando o link de download é inválido ou os identificadores do registro não permitem gerar um link de acesso. O link de ata usa o ano da compra, conferido contra o número de controle PNCP. Esse ano pode diferir de `anoAta`. Nos detalhes de uma ata, o controle da contratação de origem é exibido como texto quando diverge da compra identificada pelo controle da ata.

O histórico apresenta o evento, o nome do documento quando fornecido, a data/hora e a justificativa. Quando a fonte fornece identificadores do documento pai, o serviço os confere e rejeita divergências com `INVALID_UPSTREAM`. Uma justificativa ausente ou vazia é apresentada como `Exigência Legal`, seguindo o portal oficial. Textos são exibidos como texto; downloads aceitam apenas HTTP/HTTPS sem credenciais, e os links de atas e contratos apontam para o PNCP. Listagens não são consultadas durante a pesquisa ou a exportação CSV (na exportação completa em JSON, elas são coletadas sob demanda). Quando faltam identificadores originais válidos, as seções mostram essa informação e não fazem requisições.

Links de download cujo domínio é exatamente `pncp.gov.br` têm portas não padrão removidas na projeção dos arquivos: o PNCP pode expor uma porta interna, como `:52210`, embora o arquivo esteja disponível na porta pública padrão. O tratamento cobre arquivos de editais, atas, contratos e termos de contrato; preserva protocolo, caminho, parâmetros e fragmento. Links já sem porta continuam válidos, e portas de outros domínios e links genéricos não são modificados. A validação de HTTP/HTTPS sem credenciais continua obrigatória.

A suíte de navegador usa dados sintéticos próprios (`test/demo-fixtures.js`), incluindo arquivos, atas, contratos/empenhos e eventos, listas vazias, cancelamento, mais de uma página e valores monetários exatos. Os links desses registros são ilustrativos e não correspondem a documentos reais do PNCP.

## Detalhes completos de editais, atas e contratos

`service.call("documentDetails", {document})` consulta os dados completos. Os identificadores são strings:

| Tipo | `document` | Base | Rota relativa |
| --- | --- | --- | --- |
| Edital | `{type: "edital", cnpj, ano, sequencial}` | `PNCP_CONSULTATION_BASE_URL` | `/orgaos/{cnpj}/compras/{ano}/{sequencial}` |
| Ata | `{type: "ata", cnpj, ano, sequencial_compra, sequencial}` | `PNCP_DETAIL_BASE_URL` | `/orgaos/{cnpj}/compras/{anoCompra}/{sequencialCompra}/atas/{sequencialAta}` |
| IRP | `{type: "irp", cnpj, ano, sequencial}` | `PNCP_DETAIL_BASE_URL` | `/orgaos/{cnpj}/irp/{ano}/{sequencial}` |
| PCA do órgão | `{type: "pcaorgao", cnpj, ano}` | `PNCP_DETAIL_BASE_URL` | `/orgaos/{cnpj}/pca/{ano}/consolidado` |
| PCA da unidade | `{type: "pcaorgao", cnpj, ano, sequencial}` | `PNCP_DETAIL_BASE_URL` | `/orgaos/{cnpj}/pca/{ano}/{sequencial}/consolidado` |
| Contrato | `{type: "contrato", cnpj, ano, sequencial}` | `PNCP_DETAIL_BASE_URL` | `/orgaos/{cnpj}/contratos/{ano}/{sequencial}` |

A pesquisa fornece `_document` com os identificadores originais e o tipo. Em atas, `numero_sequencial_compra_ata` identifica a compra e `numero_sequencial` identifica a ata; o ano da rota é o da compra. Quando a URL original de detalhamento é fornecida, seu ano tem precedência sobre `ano` da busca, após conferir CNPJ e os dois sequenciais. Uma URL conflitante torna a identidade indisponível. O ano da ata pode ser diferente. Em contratos, o sequencial é do contrato. `_purchase` é exclusivo de editais e não permite consultar itens com um sequencial de ata ou contrato.

As respostas completas contêm `api_version`, `document_type`, `fields`, `objeto`, `titulo`, `link_sistema_origem`, `queried_at` e `upstream_requests`. Cada entrada de `fields` tem `field`, `title`, `type` e `value`; vínculos têm também `url`. Valores monetários são strings exatas, IDs preservam zeros e booleanos mantêm ausência distinta de `false`. Campos opcionais ausentes são omitidos. O controle PNCP precisa corresponder ao documento solicitado.

Como no portal PNCP, órgão e unidade aparecem em um único campo: **Órgão** usa `<CNPJ> - <razão social>` e **Unidade** usa `<código> - <nome>`. Os campos separados de CNPJ do órgão e código da unidade não são repetidos; o mesmo critério vale para os vínculos sub-rogados, para o órgão participante e para as partes envolvidas. Quando só um dos valores existe, o campo disponível é mantido.

Editais exibem todos os campos não vazios do registro da busca, exceto **Título** (já exibido no cabeçalho), **Objeto** (já exibido em destaque), **Site** (usado apenas para compor o link do PNCP), os campos de **Número**, **Ano** e **Sequencial** da contratação (não exibidos no detalhamento do PNCP), **Índice**, **Tipo de registro**, **Tipo de documento**, `createdAt` (metadado do registro da busca, sem significado documentado pela fonte) e os links **Link PNCP** e **Link do sistema de origem**. O campo **Fonte** aparece logo após **Controle PNCP** e, quando disponível, aponta para o sistema de origem. Em seguida, **Processo eletrônico** exibe o texto **Link** quando há um endereço válido. A consulta nativa de edital é necessária ao abrir um link direto sem a linha disponível na busca; abrir uma linha da tabela aproveita seus campos, sem essa chamada adicional. Links diretos consultam os detalhes nativos mesmo quando a linha está disponível e, se a fonte não os retornar, exibem os dados da busca, inclusive por uma consulta exata pelo controle PNCP quando o documento não está nos resultados atuais, mantendo a opção de tentar novamente. A resposta nativa também acrescenta os campos documentais e os campos adicionais presentes no retorno, sem descartar dados extras. Os campos de edital usam diretamente a API de consulta; itens, arquivos e demais listagens continuam usando a API PNCP. Sem a linha, `titulo` combina instrumento/tipo documental, número e ano informados pela fonte, com o controle PNCP como alternativa. Uma falha conserva a identificação do link e oferece nova tentativa.

Nos detalhes de contratos, `emendaParlamentar` é booleano: `false` exibe **Não** e `true` exibe **Sim** no campo **Emenda parlamentar**. Ausência ou `null` omite o campo opcional, sem assumir **Não**.

Atas mostram identificação, órgão/unidade, modalidade, assinatura, vigência, cancelamento, adesão, contratação de origem e informações complementares. Contratos mostram identificação, órgão/unidade e sub-rogação, processo/categoria, fornecedor e subcontratado, assinatura, vigência, valores inicial/global/acumulado e parcelas, adesão, remanejamento, vínculos com contratação/ata, CIPI e informações complementares, conforme disponibilidade da fonte. Esses campos são consultados novamente ao abrir o painel. Uma falha mantém os campos disponíveis na busca, informa o erro e oferece nova tentativa.

`documentRelated` recebe os identificadores originais, `resource`, `page` e `size`. A interface pede página 1 e dez registros; os tamanhos permitidos são 10, 25, 50 e 100. O formato de paginação é o mesmo das listagens de contratações, com a exceção de histórico de contrato com contagem inconsistente descrita abaixo.

| Tipo | Recursos | Dados e formato externo |
| --- | --- | --- |
| Ata | `partesenvolvidas` | `fields`: tipo de parte, órgão (`CNPJ - nome`), unidade (`código - nome`), município/UF e inclusão; envelope paginado |
| Ata | `contratos` | Identificação, órgão, fornecedor, assinatura, vigência, valor e link dos contratos vinculados; envelope paginado |
| IRP | `itens`, `arquivos`, `historico` | Listas paginadas com contagem em `/{recurso}/quantidade`. Os arquivos usam `urlDownload` |
| Ata e contrato | `arquivos`, `historico` | Mesmo formato dos arquivos/histórico de contratações; contagem em `/{recurso}/quantidade` |
| Contrato | `termos` | `fields` e `sequencial`: número, tipo, assinatura, objeto, prazo, vigência, valores, parcelas e observações; lista e contagem separada |
| Contrato | `empenhos` | `fields` e `sequencial`: número, valor total, emenda, emissão, inclusão, situação e credor/fornecedor; envelope paginado |
| Contrato | `instrumentocobranca` | `fields` e `sequencial`: número, tipo, datas, observações, chave NF-e e demais dados disponíveis; lista sem paginação externa |

Os serviços externos usam o mesmo sufixo da rota completa do documento. Instrumentos de cobrança são consultados integralmente uma vez e reutilizados por 30 segundos nas páginas seguintes; o Worker recorta sua apresentação e identifica `pagination_source: local_slice`. Os outros recursos identificam `pagination_source: pncp`. Esse recorte não altera a busca documental nem seus totais.

Nas listagens de atas e contratos, `PNCP_MAX_DETAIL_ITEMS` limita os registros recebidos em uma operação. Um histórico com total superior a esse limite continua disponível por páginas, mantendo a contagem e a navegação informadas pelo PNCP. Listas sem paginação externa são contabilizadas integralmente antes do recorte local.

Se a página do **Histórico** de um contrato divergir da contagem do PNCP, os eventos recuperados são preservados e a resposta usa `total: null`, `total_pages: null` e `pagination_mode: "until_empty"`. A aba exibe **Histórico (?)** e informa **Quantidade desconhecida**. A página é consultada mesmo quando a contagem informa zero ou aponta um número menor de páginas. Quando a contagem foi lida na mesma consulta, a resposta também traz `declared_total` com o valor descartado. As consultas seguintes em `until_empty` não leem a contagem e omitem esse campo.

Nesse modo, a interface envia `pagination_mode: "until_empty"` nas consultas seguintes do mesmo painel, sem consultar novamente a contagem. `has_more` é `true` enquanto a página contém registros, inclusive páginas incompletas; significa que é possível tentar a próxima página, não que ela certamente contém registros. Uma página vazia (lista vazia ou HTTP 204) retorna `has_more: false` e `complete: true`, mostra o fim do histórico e desabilita **Próxima**, mantendo **Anterior** disponível quando aplicável. O total continua desconhecido. O indicador mostra somente **Página N**, sem inventar um número de páginas. Abrir outro documento reinicia esse estado.

`pagination_mode` é opcional e aceita somente `"until_empty"`, exclusivamente para `historico` de `contrato`. Contagens coerentes conservam a paginação normal. Quando a última página informada pelo PNCP estiver cheia, **Próxima** permite conferir se há mais eventos. Se a sondagem vier vazia, o painel mantém os eventos e a contagem da última página. Uma falha mantém a página atual disponível para nova tentativa. Formatos ou registros inválidos, respostas maiores que a página solicitada, falhas HTTP/de transporte e contagens ilegíveis continuam sendo erros; a exceção não se aplica ao histórico de atas/contratações, às demais listas, à busca ou ao CSV.

Nas listas `empenhos` e `instrumentocobranca` de contratos, HTTP 404 retorna `data: []`, `total: 0`, `total_pages: 1`, `has_more: false` e `complete: true` na página 1. As abas exibem **Empenhos (0)** e **Instrumentos de cobrança (0)**, com mensagem de lista vazia e sem botão de nova tentativa. Páginas além da primeira são recusadas como `PAGE_OUT_OF_RANGE`. Outros erros HTTP, falhas de transporte e respostas inválidas continuam sendo erros; HTTP 404 em `contractChild` também continua sendo erro.

O painel começa em **Detalhes**, ou na aba indicada pelo link, e carrega os dados completos e as primeiras páginas em segundo plano, com até duas requisições simultâneas. Em conexões com `saveData` ou lentas, as abas não ativas são carregadas somente ao serem selecionadas. Atas têm abas **Detalhes**, **Partes envolvidas**, **Contratos**, **Arquivos** e **Histórico**; contratos têm **Detalhes**, **Empenhos**, **Instrumentos de cobrança**, **Termos**, **Arquivos** e **Histórico**. O contador de Detalhes corresponde aos campos exibidos; os demais correspondem aos totais das listagens. Cancelamento, teclado, paginação, erros e nova tentativa seguem o comportamento de contratações.

Em contratos, `service.call("contractChild", {document, resource, sequence})` consulta o filho escolhido, com `sequence` como string numérica positiva: `empenhos` e `instrumentocobranca` retornam `fields`; `termos` consulta o sufixo externo `/termos/{sequencialRegistro}/arquivos` e retorna `files`, no formato dos arquivos. Esses dados carregam ao abrir **Ver detalhes** ou **Arquivos do termo** na lista. Não há exposição de JSON bruto no painel.

## Exportação

`service.call("export", {query, scope}, {signal, onProgress})` coleta novamente os critérios da última pesquisa concluída. `scope: "all"` (padrão) percorre desde a primeira página com `PNCP_EXPORT_PAGE_SIZE` (100 por padrão); `scope: "page"` exporta somente a página informada em `query`. `onProgress` recebe `{pages, rows, total, bytes}`.

```js
const query = {
  api_version: '2.0', document_type: 'edital', q: 'firewall',
  status: 'todos', pncp_filters: {ufs: ['DF']}, order: '-data', page: 1, size: 100,
};
const page = await service.call('execute', {query});
const csv = await service.call('export', {query}, {signal, onProgress});
const blob = new Blob(csv.chunks, {type: csv.mime});
```

No escopo `page`, o serviço preserva `query.page` e `query.size`. Assim, uma página de 100 documentos exporta o mesmo intervalo mesmo com `PNCP_EXPORT_PAGE_SIZE` configurado como 10, 25 ou 50; a configuração de coleta vale somente para `scope: "all"`.

O resultado contém `chunks` como `ArrayBuffer[]`, `mime`, `filename` e `metadata`. Os metadados incluem `exported_rows`, `export_scope`, totais, critérios, tempos, chamadas e `collection_complete` (`true` para a coleta completa e `false` no recorte de página), sem `data` com a coleção de documentos. O CSV contém BOM UTF-8, cabeçalho, CRLF e valores entre aspas; aspas internas são duplicadas e decimais mantêm sua representação exata, sem formatação monetária. Campos textuais iniciados por `=`, `+`, `-` ou `@`, inclusive após espaços ou quebras de linha, recebem um apóstrofo no início para serem tratados como texto por planilhas. Valores monetários decimais negativos não recebem esse prefixo.

Total acima do limite, mudança de total, duplicação, identidade ausente, página incompleta, cancelamento e limites de bytes interrompem a operação. Buffers são transferidos somente após conclusão; não há download parcial. A interface revoga a URL do Blob após o download. `snapshot_guaranteed` é `false`.

### Exportação completa

O método `fullExport` recebe `{query, format}`. O formato padrão é `json`. Use `xlsx` para a pasta de trabalho completa ou `items` para os itens de PCA e IRP. Os três usam a mesma verificação de identidade, paginação e limites de coleta. O modo de itens ignora o histórico, os arquivos, os detalhes e as categorias. As falhas parciais entram na aba Avisos, com seção e código.

`service.call("fullExport", {query}, {signal, onProgress})` ([`src/full-export.js`](../src/full-export.js)) refaz a busca com os critérios da última pesquisa. Total acima de 100 documentos gera `EXPORT_TOO_BROAD` e identidades duplicadas geram `SOURCE_CHANGED` antes de qualquer detalhe. Para cada edital, a exportação valida a quantidade de registros de cada página e exige números de item válidos e únicos na coleta inteira. Quando há várias páginas ou a única página está cheia, reconfere o total no fim. Se houver item duplicado ou sem número válido, registra `SOURCE_CHANGED` na seção de itens. Quando presente e não nulo, `temResultado` deve ser booleano. Outros tipos geram `INVALID_UPSTREAM` na consulta de itens e na respectiva seção do JSON. Após a validação, a exportação consulta `itemResults` para os itens com `temResultado` igual a `true`. Para todos os tipos, coleta `documentDetails` e as páginas de `documentRelated` de cada aba. As listagens usam páginas de 50 porque o PNCP recusa 100 em contratos de uma contratação. O histórico de contratos segue `until_empty` quando necessário. Nos contratos, a coleta também chama `contractChild` para cada termo, empenho e instrumento de cobrança.

As chamadas passam pelo cliente compartilhado do Worker e respeitam `PNCP_MAX_CONCURRENT_REQUESTS` e `PNCP_REQUESTS_PER_SECOND`. Se o total conhecido mudar entre páginas, o documento registra `SOURCE_CHANGED` em `erros` e omite a listagem afetada.

Quando a última página está cheia, inclusive em uma listagem de página única, a exportação reconfere o total em `/quantidade` para arquivos e históricos de editais e atas e para arquivos e termos de contratos. A nova leitura usa o mesmo orçamento de chamadas, prazo e cancelamento. Uma divergência gera `SOURCE_CHANGED` antes da coleta de registros filhos. A recontagem não detecta substituições que mantêm o total. Listagens com total no envelope e instrumentos de cobrança não precisam dessa segunda leitura.

O histórico de contratos usa uma sondagem própria. Ao atingir o total declarado numa página cheia, a exportação consulta a página seguinte. Se essa sondagem falhar, os eventos já recebidos permanecem e a seção registra que não foi possível confirmar se o histórico está completo. Quando o total se torna desconhecido, a coleta segue até a primeira página vazia, inclusive se a divergência surgir na primeira página.

Se a coleta terminar abaixo da última contagem lida, o JSON preserva os eventos e registra `HISTORY_COUNT_MISMATCH` na seção `historico`, com `total_informado` e `registros_coletados`. O aviso entra na soma de `resumo.erros`. A contagem da origem pode estar incorreta. Por isso, a divergência por si só não comprova perda de eventos. Atingir ou ultrapassar a contagem não gera aviso.

O cancelamento e os [limites gerais de tempo, chamadas e tamanho](configuracao.md#paginação-e-orçamento) encerram a exportação inteira sem download parcial. O Worker contabiliza os bytes das respostas durante a leitura e cancela as requisições em andamento ao ultrapassar o teto. O limite do JSON final é conferido separadamente. O Worker codifica cada documento em um bloco de bytes e mantém a ordem da busca no arquivo.

Os arquivos não são baixados: cada documento traz em `arquivos` a origem (`arquivos` ou `termos/<sequencial>`), o título, o tipo, a data de publicação e o link público de download no PNCP. O PNCP envia `Access-Control-Allow-Origin` duplicado nos downloads de arquivos, o que faz o navegador recusar a leitura; a aplicação não contorna essa restrição.

`onProgress` recebe `{documents, total}`. O resultado é um único arquivo JSON (`mime: "application/json"`) com `formato: "contratos-web/exportacao-completa"`, `versao: 1`, critérios, resumo e `documentos`. O resumo distingue `arquivos` listados de `links_disponiveis` de download. Registros sem URL válida mantêm `url: null`. Os metadados incluem `files_total`, `files_with_url`, `errors`, o total de chamadas e `export_scope: "full"`.

## Erros e diagnóstico

A ponte rejeita a promessa com um erro tipado. `status` é um código da aplicação; `details.upstream_status` só existe quando houve uma resposta HTTP legível do PNCP. CORS, TLS e offline podem produzir `PNCP_TRANSPORT_ERROR` sem um HTTP conhecido.

| Código | Ação |
| --- | --- |
| `UNKNOWN_FIELD`, `INVALID_TYPE`, `INVALID_DATE`, `INVALID_DECIMAL`, `INVERTED_RANGE`, `INVALID_DOMAIN`, `INVALID_SIZE`, `INVALID_ORDER`, `INVALID_STATUS` | Corrigir os critérios |
| `INVALID_URL_PARAMETERS`, `INVALID_DOCUMENT_IDENTITY`, `INVALID_PAGINATION` | Conferir o link, os identificadores e a paginação |
| `DOCUMENT_FILTER_UNAVAILABLE`, `DOMAIN_UNAVAILABLE` | Conferir tipo documental e disponibilidade do domínio |
| `SOURCE_CHANGED` | Repetir a coleta; a fonte mudou entre chamadas |
| `PAGE_OUT_OF_RANGE`, `EXPORT_TOO_BROAD`, limites de recursos | Ajustar página, limites ou escopo da pesquisa |
| `FULL_EXPORT_REQUEST_LIMIT`, `FULL_EXPORT_RESPONSE_BYTES_LIMIT`, `FULL_EXPORT_BYTES_LIMIT` | Refinar a pesquisa para reduzir o volume da exportação completa |
| `CONCURRENCY_LIMIT` | A fila de operações do Worker está cheia; aguardar as operações em andamento e repetir |
| `INVALID_UPSTREAM`, `PNCP_HTTP_ERROR` | Conferir a resposta legível da fonte |
| `PNCP_UNAVAILABLE`, `PNCP_TRANSPORT_ERROR`, `PNCP_TIMEOUT`, `OPERATION_TIMEOUT` | Verificar conectividade e prazo; repetir conforme o erro |
| `INCOMPATIBLE_VERSION`, `WORKER_UNAVAILABLE`, `WORKER_TIMEOUT` | Reabrir a página e conferir a publicação dos arquivos |

O Worker usa IDs para associar chamadas, progresso, resultados e cancelamento. `pncp-diagnostic.html` verifica a integração real na origem publicada e permite salvar a evidência. Consulte [Testes e validação](validacao.md) para alcance e procedimentos.
