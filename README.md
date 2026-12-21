# Contratos Web

Aplicação para pesquisar editais e avisos de contratações, atas de registro de preços, contratos públicos, intenções de registro de preços (IRP) e planos de contratações anuais (PCA) no Portal Nacional de Contratações Públicas (PNCP). Executa inteiramente no navegador e consulta diretamente as APIs do PNCP.

Use o [site publicado](https://contratos-web.net.br/) ou baixe [contratos-web.html](https://github.com/victorgmbraga/contratos-web/releases/latest/download/contratos-web.html) e abra o arquivo no navegador. As consultas ao PNCP exigem internet.

## Funcionalidades

- Busca por texto, filtros e ordenações compatíveis com cada tipo de documento.
- [Intenções de Registro de Preços com prazo aberto](https://contratos-web.net.br/?tipos_documento=irp&status=vigente), com prazo de manifestação, itens, arquivos e histórico.
- [Planos de Contratações Anuais](https://contratos-web.net.br/?tipos_documento=pcaorgao) por órgão e exercício, com valores por categoria, unidades e itens planejados.
- Consulta de detalhes com todos os campos do registro, itens, arquivos, registros vinculados e histórico dos documentos.
- Resultados paginados, tabela com colunas personalizáveis (visibilidade, ordem e largura persistidas por tipo) e cartões para dispositivos móveis.
- Exportação dos resultados completos ou somente da página atual em CSV pelo menu **Exportar**, com progresso e estimativa de tempo.
- **Exportação completa** em JSON para consultas de até 100 documentos: detalhes, itens, resultados e listagens de cada documento, com os links de download dos arquivos.
- Excel com abas de documentos, itens, resultados, arquivos, detalhes, listagens e avisos. Para PCA e IRP, é possível baixar apenas os itens.
- Favoritos, avisos de vencimento em sete dias e histórico das mudanças observadas na primeira página das buscas salvas neste navegador.
- Navegação pelo ciclo da contratação a partir dos identificadores publicados pelo PNCP.
- Links compartilháveis para buscas e detalhes de documentos.
- Filtros organizados com o grupo **Principais**, busca pelo nome do filtro e contador de critérios ativos.
- Detalhes com os campos principais de cada tipo em destaque, no início da lista.
- Interface responsiva com temas claro e escuro, alternância cartões/tabela no mobile e atalhos `/` e `Ctrl+K` para a busca.

## Desenvolvimento local

Requisitos: **Node.js 24 (LTS) ou superior** e **npm**.

```sh
git clone https://github.com/victorgmbraga/contratos-web.git
cd contratos-web
npm ci
npm run dev
```

Abra [http://127.0.0.1:8000](http://127.0.0.1:8000) (ou `http://localhost:8000`). As consultas exigem acesso à internet ao PNCP.

| Comando | Finalidade |
| --- | --- |
| `npm run lint` | Verificar o código com ESLint |
| `npm run typecheck` | Verificar os tipos com TypeScript (`checkJs`) |
| `npm test` | Executar os testes automatizados |
| `npm run test:coverage` | Executar os testes e conferir a cobertura mínima |
| `npm run build` | Gerar a distribuição estática em `dist-browser/` |
| `npm run build:html` | Gerar o arquivo único `dist-html/contratos-web.html` |
| `npm run build:qa` | Gerar a distribuição estática, o build de teste e o HTML único |
| `npm run preview` | Servir o build localmente |
| `npm run test:budget` | Conferir os limites de tamanho do build (requer `npm run build`) |
| `npm run format` | Formatar o código com Prettier |
| `npm run format:check` | Conferir a formatação (executado no CI) |

Para os testes de navegador, instale o Chromium com `npx playwright install chromium` e execute `npm run test:browser`. Mais opções estão no [guia de validação](docs/validacao.md).

A configuração pública fica em [`public/browser-config.json`](public/browser-config.json). O conteúdo de `dist-browser/` pode ser publicado em uma hospedagem estática.

## Documentação

- [Guia de uso](docs/guia-de-uso.md)
- [Como contribuir](CONTRIBUTING.md) e [histórico de mudanças](CHANGELOG.md)

### Técnica

- [Arquitetura, decisões e organização do código](docs/arquitetura.md)
- [Comportamento da interface](docs/interface.md)
- [Configuração](docs/configuracao.md)
- [Filtros e consultas ao PNCP](docs/consultas-pncp.md)
- [Testes e validação](docs/validacao.md)
- [Hospedagem e publicação](docs/hospedagem-estatica.md)

## Licenças

O código próprio deste repositório é distribuído sob a [licença MIT](LICENSE), com o aviso de copyright preservado nas cópias.

Os ícones Lucide e Feather usam as licenças ISC e MIT, conforme os avisos em [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

As ferramentas de desenvolvimento Vite e Playwright usam, respectivamente, MIT e Apache-2.0.

A licença do código não se estende aos dados consultados no PNCP, que seguem as condições do portal.
