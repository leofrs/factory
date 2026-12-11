# Plano de execução: prompt de correção e chat contextual

## Objetivo e escopo

Acrescentar à revisão um prompt pronto para o agente da CLI investigar, planejar, implementar e validar as correções. Preservar o diff, os achados inline, as explicações e as sugestões existentes. Corrigir a consulta pelo botão **Perguntar ao CLI**, incluindo o acesso ao contexto necessário e a apresentação de código na resposta.

Este documento registra o plano usado na implementação. As funcionalidades foram implementadas; resultados de validação e limitações estão em [VALIDACAO_PROMPT_E_CHAT.md](VALIDACAO_PROMPT_E_CHAT.md).

### Comportamento proposto

- A barra da revisão ganha a ação **Gerar prompt de correção**. Ela abre uma prévia com **Copiar prompt**, **Baixar .md** e a relação dos achados incluídos.
- O escopo inicial é toda a revisão: achados abertos e aceitos, de IA e de ferramentas. Descartados e resolvidos ficam excluídos. A prévia mostra quantidades e IDs; o filtro visual de um arquivo não restringe silenciosamente o escopo.
- O texto segue as três seções e os campos do modelo fornecido. Os passos de implementação são ordenados por dependência; a severidade orienta a prioridade quando não há dependência.
- Gerar, copiar ou baixar o prompt não aplica correções. O desenvolvedor o envia ao agente executor na CLI.
- O chat continua servindo para investigar um achado ou arquivo, com acesso de leitura e respostas com Markdown e blocos de código legíveis e copiáveis.

## 1. Verificar o comportamento atual

### Evidências no código

| Ponto | Local | Constatação e implicação |
| --- | --- | --- |
| Ferramentas do Claude | `backend/src/services/cli/adapters.ts`, `buildCliInvocationPlan` | Os modos de análise e chat usam `--tools ''` e `--permission-prompts none`. O próprio aplicativo desativa ferramentas também no chat. Isso explica a indisponibilidade de busca, mas não comprova sozinho a origem exata da mensagem da captura. |
| Contexto enviado | `backend/src/services/chatContextService.ts` | Já inclui diff, achado, unidades lógicas, resumo, chamadores e até seis mensagens. Não envia automaticamente o arquivo completo, os manifests nem os helpers existentes. |
| Corte do diff | `formatFileDiffForChat` no mesmo serviço | Mantém somente os primeiros 12.000 caracteres. Um achado no final pode perder o código correspondente. |
| Cache e identidade | `backend/src/server.ts`, rota `/api/chat`; `cacheService.ts` | A rota pode continuar sem análise recuperada. Não confere a correspondência entre `repoPath`, análise, arquivo e achado. O contexto auxiliar guarda caminho, indicador de working tree e chamadores, sem revisões imutáveis ou snapshot completo. |
| Apresentação da resposta | `frontend/src/components/ContextAndChat.tsx` | A resposta é um `span` com `whitespace-pre-wrap`. Títulos, crases e cercas de código aparecem literalmente, como na imagem. |
| Prompt de execução | Contratos `CodeFinding`, interface e exportação | Há explicação, sugestão e código opcional, mas não um plano consolidado com reprodução, implementação e validação. |

### Reprodução a preparar

Criar um pequeno repositório Git de teste com branches base/alvo, import de `big.js` chamado `Decimal`, função que o utiliza, um helper decimal já existente fora do diff e comandos de teste/lint no manifest. Incluir uma versão com arquivo grande, com o achado depois de 12.000 caracteres.

1. Analisar esse repositório e selecionar o achado do import.
2. Perguntar: “Mostre as duas abordagens, uma por vez: renomear para Big e reutilizar o helper existente”.
3. Registrar o prompt efetivamente enviado, argumentos do processo, diretório, contexto recuperado e resposta, sem credenciais.
4. Repetir com a branch alvo diferente do checkout e com alterações locais posteriores à análise.

**Resultado atual a confirmar:** indisponibilidade de ferramentas no Claude, helper ausente do contexto inicial, perda possível do trecho final e Markdown exibido literalmente. A captura real deve ser reproduzida antes de atribuir toda a resposta apenas às permissões.

### Referência de testes já obtida

- Frontend: 20 testes existentes passaram com `node --test --test-isolation=none tests/*.test.mjs`, executado em `frontend/`.
- Backend: os dois testes de contexto e quatro testes de adaptadores passaram. Dos oito testes do runner, três passaram e cinco falharam; houve mensagens `Failed to create stream fd: Operation not permitted` e saídas de subprocessos vazias. É necessário repetir o runner em ambiente com pipes funcionais antes de concluir se existe falha adicional no código.
- A resposta real da CLI não foi reproduzida nesta etapa. Consultou-se somente versão e ajuda do Claude instalado, sem chamada ao modelo.
- Esta cópia do projeto não contém metadados Git utilizáveis na raiz. A validação final de diff deve ocorrer em um checkout Git ou por comparação com uma cópia de referência.

## 2. Implementar a solução

### Etapa A — Garantir identidade e contexto da revisão

**Onde:** `backend/src/services/cacheService.ts`, `gitService.ts`, `server.ts`, contratos em `backend/src/types/review.ts` e `frontend/src/types/review.ts`; novo serviço compartilhado de contexto da revisão.

**O que:** disponibilizar evidências confiáveis tanto ao chat quanto ao gerador do prompt.

**Como:**

1. Persistir no contexto auxiliar o caminho canônico do repositório, SHAs resolvidos da base/alvo, modo da comparação e identificação do snapshot. Não usar apenas nomes de branches, que podem avançar.
2. Para alterações locais, preservar o conteúdo analisado e um identificador desse conteúdo. Distinguir revisão de `HEAD` de revisão do working tree: o indicador atual `isWorkingTree` também considera `targetBranch === 'HEAD'`.
3. Preservar ou recuperar, na revisão correta, trechos dos arquivos, imports, helpers relacionados, manifests, scripts, convenções, testes associados e resultados dos checks. Reutilizar o enriquecimento AST e os chamadores existentes.
4. Validar no servidor que análise, repositório, arquivo e IDs dos achados correspondem. Recuperar os achados oficiais da análise; o corpo enviado pelo frontend não será a fonte de verdade.
5. Priorizar no orçamento de contexto o achado e sua função/hunk, inclusive no final de arquivos grandes; depois imports e referências relevantes, testes e contexto adjacente. Informar o que ficou de fora.
6. Versionar o contexto auxiliar e tratar caches antigos ou ausentes com orientação explícita para reanalisar quando não for possível recuperar a revisão original. Não substituir silenciosamente pelo checkout atual.
7. Atualizar tanto `/api/analyze` quanto `/api/analyze/stream`, inclusive os caminhos de leitura de cache.

**Resultado esperado:** ambos os recursos trabalham sobre o código exibido na revisão e conseguem identificar quando esse contexto ficou desatualizado.

### Etapa B — Corrigir a consulta à CLI

**Onde:** `backend/src/services/cli/adapters.ts`, `types.ts`, `transport.ts`, `chatContextService.ts`, rota `/api/chat`; `worktreeManager.ts` se necessário para materializar a revisão.

**O que:** permitir investigação com leitura, mantendo coerência com o snapshot analisado.

**Como:**

1. Separar a configuração do chat da configuração de análise e do teste de conexão. No Claude, disponibilizar e permitir explicitamente apenas ferramentas de leitura/busca compatíveis com a versão instalada. Não habilitar shell, edição ou bypass geral de permissões para resolver a consulta.
2. Entregar o contexto da etapa A já no primeiro prompt. Quando a CLI precisar consultar outros arquivos, direcionar a leitura à revisão correspondente. Materializar um snapshot temporário quando necessário, sem trocar a branch do desenvolvedor; assegurar limpeza em sucesso, erro, timeout e cancelamento.
3. Considerar que o helper atual de worktree não isola quando o alvo é `HEAD`. Não reutilizar esse caminho sem adequá-lo caso existam arquivos locais diferentes da revisão analisada.
4. Definir capacidades por provedor. Verificar a leitura no sandbox do Codex e o comportamento do Antigravity/custom, sem presumir que os argumentos do Claude se aplicam a eles. Quando ferramentas não estiverem disponíveis, fornecer o contexto coletado pelo backend e declarar objetivamente os limites.
5. Instruir o chat a usar primeiro as evidências fornecidas, citar caminhos/símbolos encontrados, distinguir hipótese de confirmação e não inventar helpers ou comandos. Pedido para mostrar alternativas deve produzir exemplos concretos quando os arquivos estiverem disponíveis.
6. Diferenciar falhas de contexto, permissões, autenticação, timeout e cancelamento. Preservar diagnóstico estruturado quando o provedor o disponibilizar; texto livre do modelo, isoladamente, não comprova uma falha de permissão.

**Resultado esperado:** a pergunta da captura recebe uma resposta apoiada no import, nos usos reais e no helper existente, sem tentar executar a correção.

### Etapa C — Apresentar corretamente as respostas

**Onde:** `frontend/src/components/ContextAndChat.tsx`, novo componente compartilhado para Markdown, `frontend/src/index.css` e dependências do frontend se necessário.

**O que:** renderizar títulos, listas, código inline e blocos de código/diff.

**Como:** escolher um renderizador React com HTML bruto desativado, blocos `pre/code` com rolagem horizontal e botão de copiar. Preservar o texto original para cópia, mensagens de erro, histórico, rascunho e recolhimento do painel. Impedir que uma resposta atrasada seja anexada a outra análise após troca de revisão.

**Resultado esperado:** os exemplos ficam legíveis, copiáveis e utilizáveis na largura do painel, inclusive nos temas claro e escuro.

### Etapa D — Gerar o prompt consolidado

**Onde:** novo `backend/src/services/remediationPromptService.ts` e testes; `backend/src/services/cli/prompts.ts`, `adapters.ts`, `jsonParser.ts`; nova rota `POST /api/reviews/:id/remediation-plan`; contratos espelhados e cliente em `frontend/src/services/api.ts`.

**O que:** produzir um plano verificável e um Markdown pronto para o agente executor.

**Como:**

1. Receber a identidade da revisão e calcular os achados elegíveis a partir da análise e da sessão oficiais. Registrar IDs e estado da triagem usados na geração. Se nenhum achado estiver pendente, exibir esse estado e não chamar o modelo.
2. Reunir evidências da etapa A, convenções, checks executados, erros preexistentes e scripts realmente disponíveis. Não fixar `npm test` para repositórios de outras tecnologias ou inventar comandos de testes.
3. Acrescentar uma fase específica de geração sob demanda ao adaptador de análise estruturada. Manter as três fases atuais de revisão e os campos dos achados existentes. A resposta estruturada descreve verificações iniciais, alterações, dependências, validações, achados cobertos e lacunas.
4. Validar o resultado com schema e regras de domínio: IDs conhecidos, cobertura de todos os elegíveis, referências existentes, campos obrigatórios, dependências sem ciclos e nenhum achado descartado/resolvido. Permitir reparo limitado de resposta inválida; não apresentar uma saída incompleta como pronta.
5. Renderizar o Markdown no servidor por template fixo. O modelo preenche o conteúdo, mas não decide os títulos nem a presença dos campos exigidos.
6. Para fatos ainda não confirmados, incluir procedimentos concretos de descoberta e critérios para decidir a correção. Não afirmar que um teste já falhou ou passou sem execução. Achados de baixa confiança precisam ser confirmados antes de alterar código; eventual falso positivo deve ser documentado pelo executor.
7. Resolver sugestões alternativas em uma sequência de decisão clara. Não instruir o executor a aplicar simultaneamente duas soluções incompatíveis ou a editar o mesmo trecho duas vezes por achados duplicados.
8. Versionar o template. Associar cache do plano a análise/snapshot, conjunto e estados dos achados, comandos/regras e configuração do provedor. Mudanças de triagem ou contexto invalidam a prévia e exigem nova geração.
9. Transportar prompts grandes por stdin ou arquivo, como no harness atual. Se necessário, dividir a geração em lotes e reconciliar cobertura e dependências; nunca omitir achados silenciosamente para caber em um limite.

**Resultado esperado:** um único prompt cobre todas as correções elegíveis, com rastreabilidade entre cada alteração e seus achados.

#### Template obrigatório do prompt entregue

Antes das três seções, incluir identificação do repositório e revisão, IDs incluídos, resumo dos problemas, motivos e convenções relevantes. Os colchetes abaixo representam campos do template; a saída deve preenchê-los com evidências ou instruções concretas de descoberta, sem placeholders genéricos.

```markdown
## 1. Verificar o comportamento atual

- Identificar e reproduzir o problema descrito.
- Executar os comandos, testes ou procedimentos necessários para confirmar o comportamento.
- Registrar o resultado atual e estabelecer uma referência para comparação após a implementação.

### [Achado ou grupo de achados relacionados]

**Comando:** [comando aplicável, incluindo diretório quando necessário]

**Resultado esperado:** [comportamento atual que deve ser confirmado]

## 2. Implementar a solução

### [Alteração e IDs dos achados cobertos]

- **Onde:** [caminho do arquivo, linha/lado do diff e/ou função]
- **O que:** [alteração necessária]
- **Como:** [instrução objetiva de implementação]
- **Resultado esperado:** [comportamento após a alteração]

[Repetir por alteração, respeitando a ordem de dependência.]

## 3. Validar a implementação

- Conferir o diff para garantir que somente as alterações previstas foram realizadas.
- Reexecutar os procedimentos utilizados na verificação inicial.
- Executar os testes específicos relacionados à implementação.
- Executar os testes de regressão e demais verificações exigidas pelo projeto, quando aplicáveis.

### [Validação relacionada às alterações]

- **Comando:** [comando aplicável]
- **Resultado esperado:** [critério objetivo de sucesso]
- **Em caso de divergência:** [orientação para investigação]

Prosseguir somente quando todos os critérios de aceitação forem atendidos.
```

### Etapa E — Disponibilizar o prompt na revisão

**Onde:** `frontend/src/components/ReviewToolbar.tsx`, novo `RemediationPromptModal.tsx`, `frontend/src/App.tsx` e `frontend/src/services/api.ts`.

**O que:** acrescentar geração, prévia, cópia e download do prompt.

**Como:** usar o componente Markdown da etapa C; mostrar escopo, IDs, estado de geração, falha com nova tentativa e confirmação de cópia. Preservar os cards, textos, navegação e apresentação do diff. Invalidar respostas antigas ao trocar análise, repositório ou triagem, inclusive se a requisição anterior ainda estiver em andamento. Não confundir essa ação com **Aplicar correção**, exportar review ou enviar mensagem ao chat.

**Resultado esperado:** o desenvolvedor entende o achado no diff e consegue obter o prompt consolidado sem montar instruções manualmente.

## 3. Validar a implementação

### Validações automatizadas

| Comando/procedimento | Resultado esperado | Em caso de divergência |
| --- | --- | --- |
| `npm --prefix backend test` | Suítes existentes e novas passam em ambiente com subprocessos funcionais. Cobrir seleção de contexto, snapshot, permissões por provedor, schema, cobertura de achados, cache e erros da API. | Separar falhas de pipes do ambiente de regressões; inspecionar argumentos, stdin, stdout e contexto. |
| `npm --prefix frontend test` | Preservar os 20 testes atuais e acrescentar testes de comportamento do novo fluxo: escopo/triagem, cópia/download, invalidação e respostas atrasadas. | Conferir estados e identidades da revisão, sem testes que apenas repitam a implementação. |
| Teste de componente/DOM para chat e prévia | Markdown, código, rolagem e cópia funcionam; HTML bruto não é executado; trocar revisão não recebe resposta antiga. Acrescentar infraestrutura mínima se a suíte atual de utilitários não atender. | Inspecionar renderização e ciclo da requisição; verificar tema, teclado e conteúdo copiado. |
| `npm run build` | Backend e frontend compilam, contratos permanecem compatíveis e o bundle é produzido. | Corrigir contratos e integração antes da validação manual. |
| `git diff --check` e revisão do diff da implementação | Sem erros de whitespace nem mudanças fora do escopo; cards e explicações originais preservados. | Rever arquivos alterados e comparar com a referência. Executar em checkout Git. |

### Roteiro de aceitação funcional

1. **Caso da captura:** perguntar pelas duas abordagens. A resposta identifica import e usos reais; só afirma existir um helper se o encontrou e cita seu caminho. Código aparece formatado e pode ser copiado.
2. **Arquivo grande:** selecionar um achado depois de 12.000 caracteres. A consulta e o plano incluem o trecho correto, mesmo que o restante do arquivo precise ser resumido.
3. **Revisão e checkout diferentes:** a resposta usa a branch/revisão analisada, mesmo com checkout diferente ou mudanças locais posteriores. Divergência é explicitada; nenhuma branch do desenvolvedor é trocada.
4. **Todos os achados:** gerar o prompt com achados de IA e ferramentas em vários arquivos. Todos os abertos/aceitos aparecem, com explicação e passos correspondentes; descartados/resolvidos ficam fora.
5. **Ordem e critérios:** dependências determinam a sequência; não há correções incompatíveis; cada alteração tem Onde/O que/Como/Resultado esperado; cada validação tem Comando/Resultado esperado/Em caso de divergência.
6. **Comandos desconhecidos:** o prompt orienta a descobrir e confirmar os procedimentos do projeto, sem comandos inventados nem afirmações de execução prévia.
7. **Estados e concorrência:** revisão sem achados, cache antigo/ausente, CLI indisponível, permissão negada, timeout, troca de análise durante consulta e mudança de triagem durante geração têm estados claros e não reutilizam respostas indevidas.
8. **Entrega ao executor:** colar o prompt gerado no agente CLI, no repositório de teste. O agente consegue estabelecer a referência, elaborar/executar a correção e validar os critérios sem reconstruir o contexto manualmente. Consultar o chat e gerar o prompt não alteram os arquivos do projeto revisado.

### Sequência de entrega

1. Reproduzir e registrar os problemas; estabilizar a referência de testes.
2. Implementar contexto e identidade da revisão (A).
3. Corrigir consulta e apresentação do chat (B e C).
4. Implementar geração estruturada e template (D).
5. Integrar prévia, cópia e download (E).
6. Executar a matriz de aceitação e atualizar `GUIA_DO_USUARIO.md` e `README.md`.

Concluir somente quando o caso da captura estiver resolvido, o prompt respeitar o modelo e a revisão atual continuar exibindo os mesmos diffs, explicações e sugestões.
