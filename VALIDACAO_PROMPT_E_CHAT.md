# Validação: prompt de correção e chat contextual

Implementação concluída em 11/12/2026, seguindo o [plano de execução](PLANO_PROMPT_E_CHAT.md).

## Comportamento entregue

- **Gerar prompt de correção** abre uma prévia da revisão inteira, com IDs dos achados abertos/aceitos, **Copiar prompt** e **Baixar .md**. Descartados/resolvidos são excluídos pelo servidor. O Markdown usa as três seções e todos os campos do modelo solicitado.
- O gerador valida cobertura de achados, comandos conhecidos, arquivos, coordenadas/lado do diff, dependências e ausência de ciclos/placeholders genéricos. Respostas inválidas têm uma tentativa de reparo. Lotes recebem reconciliação global de dependências e conflitos antes da entrega.
- Chat e gerador usam um snapshot versionado da revisão, com conteúdos, SHAs e identidade do repositório. O trecho do achado tem prioridade em arquivos grandes; imports, helpers, manifests e convenções são fornecidos como evidências. As consultas não usam silenciosamente outro checkout ou um cache antigo sem contexto.
- Claude chat dispõe de `Read`, `Grep` e `Glob`, com permissão explícita para essas ferramentas. Recusas reais do envelope JSON são diferenciadas de texto livre do modelo. Codex mantém sandbox de leitura e aceita o snapshot temporário sem metadados Git. Outros provedores recebem as evidências coletadas; suas ferramentas adicionais dependem do CLI configurado.
- Respostas e prévia exibem Markdown seguro, com blocos de código copiáveis. Requisições são canceladas/invalidadas ao trocar o contexto; respostas atrasadas não entram em outra revisão ou achado.
- Nenhuma dependência foi acrescentada. `DiffViewer.tsx` permanece idêntico à cópia anterior, inclusive hash SHA-256; os cards, explicações e sugestões existentes não foram remodelados.

## Verificações executadas

| Verificação | Resultado |
| --- | --- |
| `npm run build`, na raiz | Backend TypeScript e frontend TypeScript/Vite compilam com sucesso. |
| `node --test --test-isolation=none tests/*.test.mjs`, em `frontend/` | **24 testes passaram**: 20 existentes e 4 novos, incluindo renderização React por SSR, escape de HTML/links, preservação de código, escopo/triagem e contrato da API. |
| `node --import tsx --test --test-isolation=none src/services/*.test.ts src/services/cli/__tests__/*.test.ts`, em `backend/` | **147 testes: 141 passaram e 6 falharam**. As seis falhas foram reproduzidas também na cópia original, sem as alterações desta entrega. |
| Comparação de whitespace com `git diff --no-index --check`, arquivo a arquivo | Nenhum problema nos 23 arquivos de código/testes alterados ou acrescentados. A raiz desta cópia não contém `.git`; a referência usada foi `/tmp/changestack-original`. |
| `node /tmp/changestack-assistance-dom-check.mjs` | Harness DOM independente passou: prévia/escopo, títulos/código, cópia exata do prompt e código, download `.md` exato, invalidação por provedor/triagem, escopo vazio sem CLI, cancelamento por achado/análise e descarte de respostas atrasadas. |

Os testes novos do backend cobrem identidade estável do snapshot, mudança em helpers, contexto ausente/antigo ou incompatível, arquivos/achados estrangeiros, pergunta da captura com helper real nas evidências, limpeza do temporário em erro, seleção de achado após 12.000 caracteres nos dois lados do diff, capacidades dos adaptadores, comandos Python sem pressupor npm, validação/reparo do plano, cache, triagem concorrente e reconciliação entre lotes.

### Falhas preexistentes do ambiente

As seis falhas são um teste que executa `tsc` real como subprocesso e cinco testes do runner que dependem de entrada/saída de processos Node filhos. O ambiente retorna `Failed to create stream fd: Operation not permitted`, `EPERM` e saídas vazias nesses casos.

A supervisão executou o mesmo teste de `tsc` e a suíte do runner na cópia original: **9 testes, 3 passaram e as mesmas 6 falharam**. Um reproducer mínimo com `spawnSync(process.execPath, ...)` também encontrou a restrição fora da aplicação. O runner não foi modificado para contornar esse comportamento.

Logs desta sessão:

- `/tmp/changestack-backend-final-tests.log`: regressão completa da implementação.
- `/tmp/changestack-original-tests.log`: comparação dos casos com falha na cópia original.
- `/tmp/changestack-assistance-dom-check.mjs`: harness de interação com happy-dom já disponível em `/tmp`.

## Alcance e limites da validação

A integração do gerador foi exercitada com runner de CLI injetado, que captura o prompt, lê arquivos do snapshot e devolve planos controlados, inclusive resposta inválida e dependências entre lotes. A pergunta da captura foi verificada com evidências e helper de fixture; não houve uma consulta real ao modelo Claude/Codex/Antigravity nem execução real do prompt por um agente externo.

O harness de interação usa React e happy-dom; não é uma sessão em navegador real. A validação visual nos temas claro/escuro e a execução autenticada dos provedores permanecem como verificações manuais. As seis verificações de subprocessos devem ser repetidas em ambiente com pipes funcionais.

Snapshots antigos pedem nova análise. Tanto a análise direta quanto a análise em streaming só reutilizam cache quando o contexto auxiliar correspondente está presente, na versão correta e com a identidade do snapshot/repositório esperada; caso contrário, a análise é refeita e recria o contexto. Fontes alteradas são preservadas mesmo acima de 1 MB; referências não alteradas maiores que esse limite e conteúdos binários podem ser omitidos, com indicação no contexto. O cache dos prompts gerados é limitado e mantido em memória; a revisão e seu snapshot continuam persistidos em disco.
