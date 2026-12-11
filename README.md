# ChangeStack Local — MVP

Uma aplicação web 100% em **TypeScript** (React + Tailwind CSS + Lucide Icons no front-end, Express no back-end) inspirada no conceito de revisão semântica e *Blast Radius* do CodeRabbit ChangeStack — porém rodando **100% localmente** usando o harness de CLI de IA instalado na máquina do desenvolvedor (**Claude Code CLI**, **Codex CLI**, **Antigravity CLI** ou qualquer CLI customizado).

---

## O que este MVP entrega

1. **Resumo em Linguagem Simples & Camadas Semânticas:** agrupa arquivos alterados por assunto e dependência arquitetural (não por ordem alfabética).
2. **Visualizador de Diff com Alertas Inline:** exibe linhas alteradas, explicações do problema, gravidade (*Crítico, Alto, Médio, Baixo*) e sugestões de código corrigido copiáveis.
3. **Painel de Contexto:** divide arquivos extensos em unidades lógicas com indicador de complexidade.
4. **Blast Radius Interativo (Mapa de Impacto):**
   - Analisa `import`/`require` do repositório local para descobrir arquivos **não alterados** que podem ser impactados indiretamente.
   - Permite clicar em uma falha de segurança (ex: `F1`) para **iluminar o caminho de exploração (*exploit path*)** atravessando os componentes do sistema.
   - Organiza os arquivos pelas dependências, com setas da origem para o arquivo utilizado. Clique em uma aresta para conferir os caminhos completos e a relação.
   - Permite arrastar arquivos e o canvas, usar zoom no cursor, buscar por caminho, navegar pelo minimapa e reorganizar o layout. Os controles também oferecem enquadramento automático.
   - Oferece navegação por teclado: `+`/`-` para zoom, `0` para enquadrar, `Enter` para inspecionar e setas para mover o arquivo em foco.
5. **Chat Contextual:** consulta um snapshot preservado da revisão, prioriza o trecho do achado e referências/helpers relacionados e apresenta Markdown e código copiável. Claude usa somente ferramentas de leitura/busca; Codex mantém sandbox de leitura.
6. **Prompt de correção para a CLI:** gera um prompt consolidado dos achados abertos/aceitos, com verificação inicial, implementação em ordem de dependência e validações. A prévia permite copiar ou baixar Markdown, preservando os diffs e explicações atuais.
7. **Cache Local:** armazena análises em `.changestack-cache/` por hash do diff para evitar reprocessamento desnecessário.
8. **Relatos em linguagem leiga:** a aba **Relatos** reúne todos os achados em ordem, inclusive descartados e resolvidos, com título, arquivo/linha, explicação simples e **Solução recomendada**. Cada relato completo tem no máximo **1110 caracteres**, incluindo espaços e quebras de linha. O CLI prepara também os achados de ferramentas; o servidor valida a cobertura e o tamanho e pede nova redação se necessário, sem truncar a solução. A preparação acrescenta uma etapa à análise e os relatos podem ser copiados em conjunto.

---

## Pré-requisitos

- **Node.js 18+** e **npm**
- **Git** instalado no `PATH`
- Pelo menos um CLI de IA instalado:
  - `claude` (Claude Code CLI)
  - `codex` (OpenAI Codex CLI)
  - `antigravity` (Antigravity CLI)

---

## Como rodar o projeto

1. Extraia o `.zip` e entre na pasta do projeto:
   ```bash
   cd changestack-local-mvp
   ```

2. Instale todas as dependências (raiz, backend e frontend):
   ```bash
   npm run install:all
   ```

3. Inicie o backend (porta `3001`) e o frontend (porta `5173`) juntos:
   ```bash
   npm run dev
   ```

4. Acesse no navegador:
   **http://localhost:5173**

---

## Como usar

Para instruções em linguagem simples, interpretação dos resultados e um roteiro de teste prático, consulte o **[Guia do usuário](GUIA_DO_USUARIO.md)**.

1. Abra **Configurar** e clique em **Selecionar Pasta** para escolher o seu repositório Git local pelo seletor de diretórios (ou informe o caminho diretamente).
2. As *branches* locais e remotas serão reconhecidas automaticamente — escolha a *branch* **Base** e a *branch* **Alvo** (por padrão `HEAD`) nas caixas de seleção.
3. Selecione o **CLI Local** detectado na sua máquina (ou escolha **Custom CLI** para informar o comando exato do seu harness).
4. Clique em **Analisar Mudanças**.
5. A revisão abre em **Diff & sugestões**, com duas barras laterais independentes e recolhíveis. À esquerda, busque e selecione os arquivos; o diff central e os detalhes à direita acompanham a seleção. À direita, **Explicação e correção** mostra os relatos em linguagem leiga, as soluções propostas e a opção **Prompt de IA**, para copiar ou baixar um prompt do arquivo selecionado. **Resumo**, **Verificações**, **Contexto** e **Chat** também ficam na barra direita. Use os ícones laterais, os botões da revisão ou **Esc** dentro de uma barra para recolhê-la. Em telas menores, elas abrem sobre o código, uma por vez. O seletor de arquivo, as setas e **Próxima sugestão** continuam disponíveis no diff.

### Escolher o motor de code review

Em **Configurar → Code review**, escolha **Review da plataforma** (as etapas e
prompts atuais, com qualquer CLI) ou **Claude Code (/code-review)**. A escolha é
preservada no navegador. O modo nativo usa o Claude Code instalado e autenticado,
com o comando `/code-review` disponível; o seletor de assistente fica em Claude.

O modo nativo monta dois commits em um repositório temporário com os conteúdos
base/alvo preservados e executa `/code-review HEAD~1..HEAD` em modo não interativo.
Isso mantém a comparação selecionada mesmo quando o alvo não é o checkout atual.
O primeiro bloco recebe o relatório original do `/code-review`, em texto,
Markdown, array JSON (inclusive em bloco de código) ou objeto com uma lista de
achados. Um segundo
bloco instrui o Claude a converter todos os pontos, incluindo **Important** e
**Nits**, nos campos da plataforma, com saída JSON estruturada. Cada ponto recebe
um ID original preservado. Objetos como `{file, line, summary, failure_scenario,
severity}` mantêm o arquivo e a linha originais independentemente da redação e da
formatação do JSON. Caminhos abreviados e faixas de linhas são resolvidos
contra o snapshot. Achados distintos na mesma linha continuam separados, e o
relatório não confirmado mantém confiança baixa. Arquivos citados que não estão
no diff aparecem como referências, sem contar como arquivos alterados. Linhas
citadas fora do contexto padrão do diff são exibidas com contexto adicional.
Conteúdos omitidos do snapshot por tamanho ou formato
continuam sendo uma limitação da revisão e são indicados no resumo.

Diff, Blast Radius, relatos, triagem, checks, chat, prompts de correção por arquivo
e consolidados, aplicação de sugestões e exportação continuam disponíveis.
**Arquivos da revisão** permite visualizar, copiar e baixar o relatório original,
o comando executado, o diff, os itens originais, o prompt de adaptação, o resultado
JSON e o diagnóstico de cada tentativa de conversão. Se a conversão continuar
incompleta após uma tentativa de reparo, os achados válidos e o relatório completo
continuam disponíveis, com aviso na tela e no veredito. Uma conversão incompleta
não recebe aprovação limpa, e uma nova análise não reutiliza esse cache. O prompt
interno do `/code-review` pertence ao Claude Code; não é um arquivo gerado pela
plataforma. Os caches dos dois motores são separados. Erros de autenticação,
permissões, comando indisponível ou adaptação inválida são informados sem trocar
automaticamente de motor. O timeout nativo é de dez minutos e pode ser ajustado
com `CLAUDE_REVIEW_TIMEOUT_MS`.

---

## Estrutura do Projeto

```text
changestack-local-mvp/
├── backend/
│   ├── src/
│   │   ├── server.ts                # API Express (health, analyze, chat)
│   │   ├── types/review.ts          # Contratos TypeScript da analise e Blast Radius
│   │   └── services/
│   │       ├── fsService.ts         # Navegacao local de diretorios e deteccao de repositorios Git
│   │       ├── gitService.ts        # Coleta de git diff, branches e arquivos alterados
│   │       ├── blastRadius.ts       # Analisador estatico de imports e impacto indireto
│   │       ├── cliHarness.ts        # Adaptadores (Claude, Codex, Antigravity, Custom)
│   │       └── cacheService.ts      # Cache em disco por hash do diff
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── App.tsx                  # Layout principal e orquestracao de estado
│   │   ├── types/review.ts          # Tipos espelhados do backend
│   │   ├── services/api.ts          # Cliente HTTP para o backend local
│   │   └── components/
│   │       ├── TopBar.tsx           # Configuracao de repo, selecao de branches, CLI e abas
│   │       ├── DirectoryPickerModal.tsx # Seletor visual de diretorios locais
│   │       ├── ReviewPanel.tsx      # Barras laterais expansíveis e recolhíveis
│   │       ├── FileSidebar.tsx      # Busca, seleção e progresso por arquivo
│   │       ├── FileExplanation.tsx  # Explicações, soluções e prompt por arquivo
│   │       ├── SemanticSidebar.tsx  # Resumo e informações da revisão
│   │       ├── DiffViewer.tsx       # Visualizador de diff + alertas inline + sugestoes
│   │       ├── ContextAndChat.tsx   # Resumo logico do arquivo + Chat com o CLI
│   │       └── BlastRadiusView.tsx  # Grafo interativo + rastreamento de Exploit Path
│   ├── index.html
│   ├── tailwind.config.js
│   ├── vite.config.ts
│   ├── package.json
│   └── tsconfig.json
└── package.json
```

## Pipeline AST (`v2-ast`)

O backend usa `web-tree-sitter` e gramáticas WASM de TypeScript/TSX,
JavaScript/JSX e Python, sem compilação C++. Outros formatos continuam no diff e
na triagem sem unidades AST inventadas. As versões estão fixadas no lockfile.

A análise tem duas fases: o manifesto de todos os arquivos orienta o resumo e as
camadas; depois cada camada recebe revisão em lotes de até 18.000 caracteres de
diff, com dois CLIs em paralelo. Lockfiles, arquivos gerados e binários entram
no manifesto com estatísticas, sem enviar seu conteúdo bruto. Nenhuma parte do
diff revisável é descartada, inclusive em arquivos maiores que um lote.

As coordenadas e identidades das unidades são calculadas pela AST da revisão
Git comparada. A IA apenas descreve as unidades e avalia sua complexidade. Unidades
removidas usam `revision: "old"`; as demais usam `"new"`. Findings usam linhas
existentes no diff. Um lote com JSON inválido recebe uma tentativa de reparo;
se continuar inválido, o resumo informa revisão parcial e preserva os outros
lotes. Falhas de autenticação, execução e cancelamento continuam sendo erros.

O Blast Radius resolve imports relativos, extensões omitidas, arquivos `index`,
reexportações, imports Python e aliases `paths`/`baseUrl` de tsconfig/jsconfig.
Percorre consumidores transitivos e conta todos eles; a visualização mostra
até 12 nós priorizados por achados e acoplamento. Imports dinâmicos calculados,
aliases exclusivos do bundler e resolução de pacotes externos não são inferidos.

Claude, Codex e Antigravity recebem o prompt por stdin. Para um CLI customizado,
use um comando que leia stdin ou `meu-cli --prompt-file {{prompt_file}}`;
o temporário é limpo ao terminar. `{{prompt}}` permanece disponível apenas para
prompts curtos e recebe erro explícito quando excede o limite seguro.

### Testar em um repositório real

1. Execute `npm run install:all`, `npm run build`, `npm --prefix backend test` e `npm --prefix frontend test`.
2. Autentique o CLI local e execute `npm run dev`.
3. Selecione um repositório com branches base/alvo diferentes e teste o CLI.
   Inclua funções TS/TSX/Python alteradas, um lockfile e um consumidor não alterado
   que importe um símbolo modificado. Teste também uma branch alvo diferente da
   branch atualmente em checkout.
4. Analise as mudanças: todos os arquivos devem aparecer exatamente uma vez nas
   camadas; confira as linhas das unidades no código e os nomes de símbolos nas
   arestas. O consumidor deve contar como impacto indireto.
5. Para verificar os lotes, use um diff de código acima de 28 mil caracteres e
   confira também os achados/unidades do final. A segunda análise usa cache;
   a versão `v2-ast` invalida automaticamente resultados do pipeline antigo.

A suíte cobre limites AST nas cinco extensões, comentários/strings, aliases,
reexportações, colisões de nomes, exclusões, manifesto de rotas, reconciliação,
particionamento sem perda, concorrência e recuperação de JSON por lote. Os testes
do runner precisam de um ambiente que permita pipes de processos locais.

## Prompt de correção e contexto da revisão

Para corrigir apenas o arquivo selecionado, abra **Explicação e correção → Prompt de IA** na barra direita. O texto é montado com os relatos preparados, as soluções propostas, o contexto do arquivo e os comandos de validação disponíveis, sem uma nova chamada à IA. A triagem atualiza o conteúdo automaticamente; achados descartados e resolvidos ficam fora. Use **Copiar prompt** ou **Baixar .md**.

Para um plano consolidado gerado pela IA, clique em **Prompt da revisão** na barra superior. O escopo cobre a revisão inteira: achados abertos e aceitos de IA e ferramentas; descartados e resolvidos ficam fora. O servidor valida os IDs e a triagem e produz o texto nas três etapas: **Verificar o comportamento atual**, **Implementar a solução** e **Validar a implementação**. Use **Copiar prompt** ou **Baixar .md** e envie ao agente executor no seu terminal. A geração não aplica alterações.

O contexto auxiliar guarda conteúdos e SHAs da revisão. Chat e gerador consultam esse snapshot, incluindo código de branches diferentes do checkout e alterações locais preservadas. Se o código tiver mudado depois, a conversa continua baseada na revisão original; reanalise para atualizar. Revisões antigas sem snapshot pedem nova análise. Fontes alteradas permanecem disponíveis; referências não alteradas acima de 1 MB e formatos binários podem ser omitidos, com indicação no contexto. O snapshot temporário é removido ao encerrar a consulta.

O plano gerado usa comandos conhecidos dos manifests, convenções e checks executados, com seus diretórios. Se o projeto não informa um procedimento verificável, orienta descoberta em vez de inventar um comando. Resultados de execução precisam ser confirmados pelo agente executor.
