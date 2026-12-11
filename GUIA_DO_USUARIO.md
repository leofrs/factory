# ChangeStack Local — guia de uso

Este guia explica como abrir a aplicação, pedir uma revisão e usar o resultado. Ao final há um roteiro para testar o uso na prática.

O conteúdo descreve o código disponível em 11/12/2026. Se o code review alterar telas ou comportamentos, confira os passos novamente antes de distribuir o guia como versão final.

## 1. Para que serve

O ChangeStack Local ajuda a revisar mudanças no código de um projeto. Ele compara versões, explica o que mudou, aponta possíveis problemas e mostra outras partes que podem ser afetadas.

Pense nele como um assistente de revisão: ele organiza as informações para uma pessoa decidir o que precisa de correção. A recomendação “Aprovar” na tela não publica uma aprovação nem incorpora mudanças ao projeto.

Algumas palavras que aparecem na aplicação:

| Palavra | Significado simples |
| --- | --- |
| Repositório | A pasta do projeto com seu histórico de alterações no Git. |
| Branch | Uma linha de trabalho do projeto, como a versão principal e uma versão com uma mudança em andamento. |
| Commit | Um registro de alterações salvo no histórico do Git. Salvar um arquivo no editor é uma etapa diferente. |
| Base | A referência usada para comparar as mudanças. Geralmente é a branch principal. |
| Alvo | A branch que contém a mudança a ser revisada. |
| HEAD | O último commit da versão atualmente aberta no Git. |
| Diff | A visualização do que foi adicionado e removido. |
| CLI | O programa de IA instalado no computador que a aplicação usa para fazer a revisão. |
| Achado | Um alerta sobre um possível problema no código. |
| Blast Radius | O mapa de outras partes do projeto que podem ser afetadas pela mudança. |

## 2. O que precisa estar preparado

Se você vai apenas utilizar a aplicação, peça à pessoa responsável pela instalação para deixar prontos:

- Node.js, npm e Git, conforme os requisitos do [README](README.md#pré-requisitos).
- A aplicação com suas dependências instaladas.
- Pelo menos um CLI de IA compatível, instalado e autenticado: Claude Code, Codex ou Antigravity.
- Um projeto Git no computador, com a branch base e a branch da mudança disponíveis.
- As dependências do projeto que será analisado, caso também queiram executar verificações e testes dele.

Você precisará saber **a pasta do projeto**, **qual é a base** e **qual branch deve ser revisada**. Se não souber esses nomes, peça essas três informações à equipe.

A interface funciona no computador onde a aplicação foi iniciada. O uso da IA depende da configuração do CLI escolhido e pode envolver internet, envio de trechos de código ao provedor e consumo da conta desse serviço.

## 3. Como abrir

Na primeira instalação, a pessoa responsável deve abrir um terminal na pasta do ChangeStack e executar:

```bash
npm run install:all
```

Para iniciar a aplicação, execute nessa mesma pasta:

```bash
npm run dev
```

Mantenha o terminal aberto e acesse **http://localhost:5173** no navegador. Se o terminal informar outro endereço para a interface, use o endereço exibido.

**Resultado esperado:** aparece a tela “ChangeStack Local”, com **Configurar** e **Analisar Mudanças** no topo. A configuração fica aberta no primeiro acesso; nela estão **Selecionar Pasta** e **Testar CLI**.

Para encerrar, volte ao terminal e pressione **Ctrl+C**. Fechar apenas a aba do navegador não encerra os serviços.

## 4. Como pedir a primeira revisão

### Escolha a pasta e as versões

Abra **Configurar** no topo da tela, se a configuração estiver recolhida.

1. Clique em **Selecionar Pasta** e escolha a pasta do projeto que será revisado. Também é possível colar o caminho completo no campo ao lado.
2. Aguarde a lista de branches carregar.
3. Em **Base**, escolha a referência indicada pela equipe, por exemplo `main`.
4. Em **Alvo**, escolha a branch com a mudança, por exemplo `melhoria-login`. Use `HEAD` quando quiser selecionar o último commit da branch atualmente aberta.

**Resultado esperado:** Base e Alvo mostram as referências escolhidas, sem mensagem de erro sobre o repositório.

Para a primeira experiência, utilize duas branches com mudanças já registradas em commits. As branches remotas listadas são as que o Git local conhece; se faltar alguma, peça à equipe para atualizar o repositório e depois clique no ícone **Atualizar lista de branches**.

**Atenção ao que será comparado:** na versão atual, a aplicação tenta primeiro comparar as branches a partir do ponto em que seus históricos se separaram. Essa comparação usa commits; escolher `HEAD` não inclui automaticamente os arquivos que você acabou de editar. Se a comparação falhar, há uma tentativa de usar alterações locais; se o resultado estiver vazio, há uma tentativa de usar o último commit. Arquivos novos ainda não rastreados pelo Git ficam fora dessas comparações. Não use referências inválidas para tentar escolher um desses comportamentos.

Ao terminar a análise, abra **Exportar Review** e confira o campo **Comparação** no texto do relatório. Para o exemplo acima, deve constar `main...melhoria-login`. Se aparecer “Último commit” ou “Alterações locais”, o conjunto analisado é outro: confirme as referências antes de considerar a revisão válida.

### Confira a conexão com a IA

1. No seletor do CLI, escolha o programa preparado pela equipe.
2. Clique em **Testar CLI**.
3. Aguarde a indicação **OK**.

**Resultado esperado:** o teste confirma que o CLI consegue responder. A indicação de que um programa foi detectado, sozinha, não confirma o login.

Se aparecer **Sem autenticação**, a pessoa responsável deve fazer o login no CLI pelo terminal e repetir o teste. A opção **Custom CLI** exige um comando configurado pela equipe técnica.

### Explique o que a mudança deve entregar

Dentro de **Configurar**, abra **Objetivo / Requisitos** e preencha:

- **Objetivo principal:** uma frase explicando a finalidade da mudança.
- **Referência / Ticket:** o identificador da tarefa, se houver.
- **Critérios de aceite:** os comportamentos esperados, um por linha.

Exemplo para uma mudança de login:

```text
Objetivo principal: Exibir uma mensagem clara quando a senha estiver incorreta.
Referência / Ticket: LOGIN-123

Critérios de aceite:
Mostrar uma mensagem quando a senha estiver incorreta.
Permitir o acesso quando a senha estiver correta.
Não mostrar a senha na mensagem de erro.
```

Esse preenchimento ajuda a aplicação a avaliar se a mudança atende ao pedido. Sem ele, a aplicação pode tentar deduzir a intenção pelas mensagens dos commits. Informar apenas um número de ticket não importa automaticamente o conteúdo da tarefa.

### Escolha as verificações e inicie

- **Checks estáticos:** vêm ativados. Procuram problemas com apoio de ferramentas, como erros de tipos, alertas de segurança e mudanças arriscadas em estruturas de dados. A disponibilidade de cada verificação depende do projeto e das ferramentas instaladas.
- **Executar testes locais:** vem desativado. Ative para executar os testes do projeto quando o ambiente estiver preparado. Isso executa código desse projeto; com `HEAD`, a execução ocorre na pasta atual. Para outros alvos, a aplicação usa uma cópia temporária de trabalho quando aplicável.

Clique em **Analisar Mudanças**. Acompanhe a barra de progresso e aguarde o término: algumas informações aparecem antes de a revisão estar completa. O tempo varia com o tamanho da mudança e com o serviço de IA. Para interromper, clique em **Cancelar**.

**Resultado esperado:** a análise termina e mostra o diff e as sugestões em destaque. A configuração é recolhida. Em telas grandes, as duas barras laterais ficam abertas; em telas menores, use os ícones laterais ou os botões da revisão para expandi-las. Se houver indicação de revisão parcial, registre essa limitação e investigue a causa antes de encerrar a avaliação.

## 5. Como entender o resultado

A tela tem três áreas: **arquivos à esquerda**, **diff e sugestões no centro** e **explicação e correção à direita**. As duas barras laterais podem ficar abertas juntas e são recolhidas de forma independente. Use os ícones no cabeçalho de cada barra, clique novamente no botão da revisão ou pressione **Esc** dentro dela. A faixa lateral continua disponível para expandir a barra novamente. Em telas menores, as barras abrem sobre o código, uma por vez, e a seleção de um arquivo recolhe a lista para mostrar o diff.

| Botão | O que abre |
| --- | --- |
| Arquivos | Barra esquerda com busca, grupos de mudanças, lista de todos os arquivos e progresso da revisão. |
| Explicação e correção | Barra direita com explicação leiga e solução proposta de cada achado do arquivo selecionado. A opção **Prompt de IA** permite copiar ou baixar o prompt para corrigir esse arquivo. |
| Resumo | Resumo em linguagem simples, veredito, comparação e avaliação do objetivo. |
| Verificações | Resultados dos Quality Gates Locais. O botão destaca falhas e erros quando houver. |
| Contexto | Explicações das unidades lógicas do arquivo selecionado. |
| Chat | Conversa com a IA sobre o código e os alertas. |

Abra **Resumo** para ler o **Resumo em Linguagem Simples** e os detalhes da recomendação. A recomendação também aparece junto ao botão Resumo:

| Recomendação | Como usar |
| --- | --- |
| Aprovar | A análise recomenda aprovação. Confira também o escopo analisado e quais verificações foram executadas. |
| Aprovar com comentários | Leia os pontos de atenção e registre como serão tratados. |
| Solicitar alterações | Analise os motivos indicados e trate os problemas antes de encerrar a revisão. |

Os indicadores **Regressão**, **Segurança**, **Performance**, **Objetivo** e **Testes** resumem áreas da avaliação. Eles ajudam a responder: “a mudança pode quebrar algo, criar um risco ou deixar de entregar o pedido?”.

No painel Resumo, abra **Verificação de Intenção** e confira os critérios de aceite: **Atendido**, **Parcial**, **Ausente** ou **Não verificável**. “Não verificável” significa que faltou evidência para confirmar aquele comportamento. Critérios de uso, como conseguir fazer login, também precisam ser testados no sistema alterado.

Abra **Verificações** e, no painel **Quality Gates Locais**, leia o resultado de cada verificação:

| Estado | Significado |
| --- | --- |
| Executando | Ainda não terminou. |
| Passou | A verificação foi executada e passou dentro do seu escopo. |
| Falhou | A verificação foi executada e encontrou falha. |
| Ignorado | A verificação não foi executada; leia o motivo. |
| Erro | Não foi possível concluir a verificação normalmente; leia o motivo. |

Use **Ver saída** para consultar os detalhes. Uma verificação ignorada ou com erro não comprova que aquela parte do projeto está correta.

## 6. Como revisar os arquivos e alertas

Abra a aba **Relatos** para ler todos os problemas reportados em sequência, inclusive os descartados e resolvidos. Cada item segue o modelo **Linguagem leiga**: título numerado, **Arquivo: caminho:linha**, explicação do comportamento e do efeito prático e um parágrafo de **Solução recomendada**. O limite de **1110 caracteres** inclui o relato inteiro, com espaços e quebras de linha; o contador aparece em cada item. Use **Copiar todos os relatos** para copiar o texto no mesmo padrão ou **Ver no código** para abrir a linha correspondente no diff.

Os relatos ficam disponíveis ao final da análise, depois da preparação em linguagem leiga, inclusive para alertas de ferramentas. Se um texto ultrapassar o limite, o sistema pede uma versão mais curta, preservando a recomendação. Revisões anteriores a esse formato precisam ser analisadas novamente.

Na aba **Diff & sugestões**:

1. Abra **Arquivos** para escolher um grupo de mudanças. Os arquivos são agrupados por assunto.
2. Clique em um arquivo: o diff central e as explicações, soluções e prompt da barra direita mudam juntos. Em telas grandes, a lista permanece aberta para facilitar a navegação. Também é possível trocar de arquivo pelo seletor acima do código ou pelas setas de anterior e próximo. Linhas com `+` foram adicionadas; linhas com `-` foram removidas.
3. Leia os alertas, começando pelos **Críticos** e **Altos**. Cada um apresenta o motivo e uma sugestão de correção. Confira também se sua origem é **IA** ou **Ferramenta**.
4. No seletor **Filtrar sugestões**, use **Críticos & Altos** para priorizar. Volte a **Todos** para conferir os demais. **Próxima sugestão** leva diretamente ao próximo alerta visível no arquivo.
5. Depois de ler um arquivo, marque **Revisado** acima do diff ou na lista de Arquivos. O contador de progresso deve aumentar.

Para cada alerta, registre sua avaliação:

| Botão | O que você está registrando |
| --- | --- |
| Aceitar | Você concorda que o problema precisa ser tratado. Isso não aplica a sugestão de código. |
| Descartar | Você avaliou e considera que o alerta não se aplica. |
| Resolvido | Você está registrando que o problema foi tratado. Marcar esse estado, por si só, não altera código nem executa testes. |

Para desfazer uma classificação, clique novamente no botão que estiver selecionado. Use **Ocultar descartados** para concentrar a leitura nos demais alertas.

Para deixar uma observação, clique no número de uma linha, escreva sua nota e clique em **Salvar nota**. Registre também a justificativa quando descartar um alerta relevante.

O veredito pode mudar conforme a classificação dos alertas. Falhas de verificações podem continuar exigindo atenção mesmo depois dessa classificação.

## 7. Como tirar dúvidas e ver o impacto

Clique em **Perguntar ao CLI** dentro de um alerta: o painel de chat abre automaticamente. Você também pode abri-lo pelo botão **Chat**. Você pode perguntar:

- “Explique esse problema em palavras simples.”
- “Em qual situação isso pode causar uma falha?”
- “Como posso testar se a correção funcionou?”

Recolher o painel preserva a conversa e a pergunta ainda não enviada enquanto a revisão permanecer aberta. O chat usa o contexto da análise, do arquivo selecionado e do alerta escolhido. Leia a resposta antes de decidir o próximo passo. Enviar uma pergunta no chat não aplica a correção.

As respostas do chat exibem títulos, listas e blocos de código. Use **Copiar código** em cada bloco. O chat consulta o código preservado no momento da análise, incluindo o trecho do achado e referências relacionadas. O Claude dispõe de leitura e busca; ferramentas de edição não são habilitadas para essa consulta. O Codex utiliza sandbox de leitura; ferramentas adicionais de outros provedores dependem da configuração do CLI. Uma mudança de arquivo ou achado cancela a pergunta ainda em andamento para evitar uma resposta associada ao contexto errado.

### Gerar um prompt para corrigir os achados

Para corrigir **apenas o arquivo selecionado**:

1. Escolha o arquivo na barra esquerda e abra **Explicação e correção** à direita.
2. Leia a **Explicação em linguagem leiga** e a **Solução de correção proposta** de cada achado.
3. Selecione **Prompt de IA**. O texto reúne os achados abertos e aceitos desse arquivo, suas soluções, o contexto disponível e as etapas de verificação, implementação e validação. Ele é montado com a análise já preparada, sem uma nova consulta ao CLI.
4. Use **Copiar prompt** ou **Baixar .md** e envie ao seu agente de IA. Se você resolver ou descartar um achado, ele sai do prompt automaticamente. Arquivos sem achados pendentes exibem uma mensagem própria.

Para um plano consolidado de **toda a revisão**, gerado pela IA:

1. Confira os achados no diff e ajuste a triagem: abertos e aceitos serão incluídos; descartados e resolvidos ficam fora.
2. Clique em **Prompt da revisão** na barra da revisão. O escopo é toda a revisão, mesmo que você esteja vendo um único arquivo.
3. Confira os IDs e a prévia. O prompt contém as etapas **Verificar o comportamento atual**, **Implementar a solução** e **Validar a implementação**, com comandos e critérios de sucesso, localização das alterações, instruções de implementação e orientações para divergências.
4. Use **Copiar prompt** ou **Baixar .md** e envie o texto ao agente executor da CLI, no repositório indicado. Gerar o prompt não altera seus arquivos.
5. Após a execução das correções, analise novamente para atualizar os achados e validar os resultados.

A geração usa a triagem registrada no servidor. Se ela mudar durante o processamento, o prompt será invalidado; aguarde a sincronização e tente novamente. Se não houver achados pendentes, a interface informa isso sem consultar o modelo. Se a revisão for antiga e não possuir contexto preservado, faça uma nova análise.


### Explorar o impacto

Abra **Blast Radius** para explorar o mapa de impacto. Ele mostra relações entre arquivos, incluindo arquivos que podem ser afetados sem terem sido alterados. Você pode buscar um caminho, clicar nos elementos, arrastar o mapa e usar o zoom. Quando um alerta oferecer **Ver no Blast Radius**, esse botão destaca o caminho relacionado a ele.

O mapa aponta relações identificadas pela análise; confirme o comportamento afetado com testes do projeto. Um arquivo sem indicação de impacto não é uma garantia de ausência de risco.

## 8. Como corrigir um problema

Quando houver **Código sugerido**, você pode copiá-lo e pedir à pessoa responsável pelo código para avaliar e aplicar a mudança.

Se aparecer **Aplicar correção**, o uso é opcional e altera um arquivo do projeto no computador:

1. Clique no botão.
2. Confira o arquivo que será alterado.
3. Confira o **Trecho original esperado** e o **Novo trecho substituto**. O trecho original deve identificar sem ambiguidade a parte que você quer trocar.
4. Depois de conferir o conteúdo, clique em **Confirmar e aplicar no arquivo**.
5. Confira a alteração e execute novamente as verificações e os testes relevantes.

Essa opção depende de haver código sugerido e de a análise permitir alteração na pasta atual. Se o trecho esperado não estiver mais no arquivo, a aplicação informa um conflito. Confira a versão atual antes de tentar novamente.

**Ao revisar novamente após uma correção:** se estiver usando uma comparação entre branches, registre a correção em um commit na branch Alvo para que ela entre nessa comparação. Apenas salvar o arquivo e clicar em **Analisar Mudanças** pode reapresentar a análise anterior.

## 9. Como salvar e compartilhar

Clique em **Exportar Review**. Confira a comparação, os motivos do veredito, as verificações, os alertas e as notas. Depois use:

- **Copiar Markdown**, para copiar o relatório como texto formatado.
- **Baixar .md**, para salvar um arquivo que pode ser aberto em um editor de texto ou de Markdown.

Os alertas descartados ficam fora da lista de achados exportada. Alertas abertos, aceitos e resolvidos podem constar com seu estado registrado.

A publicação no GitHub é opcional e depende de GitHub CLI (`gh`) instalado, autenticado e de um pedido de revisão aberto, chamado PR. Na tela de exportação:

1. Confira o número e o título do PR identificado. Ele é encontrado a partir da branch atualmente aberta no repositório, que pode ser diferente do Alvo analisado.
2. Confira o relatório e escolha entre comentar, aprovar ou solicitar alterações.
3. Marque a confirmação de que revisou o texto.
4. Clique em **Publicar no PR** apenas quando quiser enviar de fato esse resultado ao GitHub.

### Como retomar uma revisão

A aplicação guarda análises e registros da revisão no armazenamento local, em `.changestack-cache/`. Para retomar, selecione o mesmo projeto, Base, Alvo, CLI, objetivo e opções de verificações e peça a análise novamente. Se ela recuperar a mesma análise, deve carregar também os arquivos marcados, as classificações e as notas salvas.

O indicador **Cache** informa que um resultado anterior foi reutilizado. Isso não significa uma nova execução da IA ou dos testes. Alterar a mudança ou outras entradas da análise pode gerar outra revisão, com registros separados. O histórico do chat não faz parte desse registro persistente.

## 10. Roteiro de teste prático

Peça à equipe um repositório de teste com duas branches diferentes, mudanças registradas em commits e uma lista dos arquivos que devem aparecer. Para testar a classificação dos alertas, prepare um cenário que gere um achado verificável. A redação e a quantidade dos alertas de IA podem variar.

Faça os passos abaixo e registre **Passou**, **Falhou** ou **Não testado**, junto de evidências quando necessário.

| Etapa | Ação | Resultado a conferir |
| --- | --- | --- |
| 1 | Iniciar a aplicação e acessar o endereço indicado. | A tela abre com Configurar e Analisar Mudanças; a configuração inicial está aberta. |
| 2 | Selecionar a pasta do repositório de teste. | As branches são carregadas sem erro de repositório. |
| 3 | Escolher Base e Alvo e clicar em Testar CLI. | As referências ficam selecionadas e o teste retorna OK. |
| 4 | Preencher um objetivo e critérios de aceite; analisar. | A análise termina com o diff em destaque, a configuração recolhida e os painéis auxiliares fechados. |
| 5 | Abrir Exportar Review e conferir Comparação. | Constam as branches planejadas e os arquivos esperados estão na revisão. |
| 6 | Abrir Verificações e conferir Quality Gates Locais. | A barra direita mostra as verificações; a barra de arquivos mantém seu estado. Cada verificação tem resultado e motivo; anotar as ignoradas e com erro. |
| 7 | Abrir Arquivos, escolher um arquivo, usar as setas e marcar Revisado. | A escolha atualiza o diff e os detalhes à direita, preservando a lista aberta em telas grandes. As setas trocam o arquivo e o contador de revisados aumenta. |
| 8 | Usar Próxima sugestão, adicionar uma nota em uma linha e classificar um alerta disponível. | O alerta fica visível; a nota e a classificação aparecem na interface. |
| 9 | Usar Perguntar ao CLI; recolher e reabrir o chat. | O painel abre automaticamente, responde sobre o problema e preserva a conversa ao ser recolhido. |
| 10 | Abrir Blast Radius e inspecionar uma relação existente no cenário. | O mapa permite navegar e consultar a relação. |
| 11 | Exportar usando Baixar .md e abrir o arquivo. | O relatório contém a comparação, o resultado e a nota; achados descartados ficam fora da lista. |
| 12 | Recarregar a página, repetir as mesmas entradas e analisar novamente. | Se a mesma análise for recuperada, a nota, a classificação e a marca de Revisado reaparecem. |

Teste **Aplicar correção** separadamente, em um repositório de teste, quando o recurso estiver disponível. Confira o arquivo modificado e execute os testes após a alteração. A publicação no GitHub também deve ser um teste separado, em um PR preparado para receber essa publicação.

Uma revisão utilizável precisa mostrar o conjunto certo de mudanças, permitir investigar os resultados e gerar um relatório coerente. Além disso, a equipe deve testar os critérios de aceite no projeto que foi alterado. Esses são testes diferentes: um valida o uso do ChangeStack e o outro valida a mudança revisada.

## 11. Se algo não funcionar

| Situação | Próximo passo |
| --- | --- |
| O navegador não abre a aplicação. | Confira se o terminal continua aberto e se informou erro ou outro endereço. |
| “Este diretório não é um repositório Git.” | Escolha a pasta correta do projeto, com histórico Git disponível. |
| A branch não aparece. | Peça à equipe para atualizar as referências Git e atualize a lista na tela. |
| CLI “Não encontrado”. | Confira a instalação e o acesso ao programa no terminal usado para iniciar a aplicação; depois use o ícone de redetecção de CLIs. |
| “Sem autenticação”. | Faça o login no CLI pelo terminal e repita Testar CLI. |
| “Timeout” ou análise interrompida. | Leia a mensagem e a dica exibidas; confira a conexão e tente novamente, eventualmente com uma mudança menor. |
| O arquivo editado não aparece. | Confira o Alvo e se a mudança foi registrada em commit. Arquivos não rastreados pelo Git não entram na comparação. |
| A comparação mostra “Último commit” inesperadamente. | Confira se Base e Alvo realmente têm mudanças entre si e confirme o escopo com a equipe. |
| Uma verificação aparece como Ignorado ou Erro. | Leia o motivo e Ver saída; peça à equipe para preparar a ferramenta ou dependência ausente. |
| A correção informa conflito. | Confira o arquivo atual e o trecho que será substituído antes de repetir. |
| O resultado reaparece com Cache. | Confira se as mudanças estão nos commits comparados. Se precisar repetir ferramentas sem mudar a análise, peça apoio técnico; a interface atual não oferece um botão para forçar isso. |
| A sessão anterior não reaparece. | Confira as mesmas entradas e se o armazenamento local foi preservado. |
| O PR exibido é diferente do esperado. | Confira a branch atualmente aberta no repositório antes de publicar. |

## 12. O que foi verificado ao preparar este guia

- Os nomes dos controles e os fluxos descritos foram conferidos no código da interface e dos serviços.
- `npm run build` concluiu com sucesso para backend e frontend após a remodelagem visual. Os testes existentes do frontend também passaram.
- Um teste com repositório Git temporário confirmou que a comparação entre branches usa commits, que uma comparação vazia pode recorrer ao último commit mesmo com edições locais e que o fallback local não inclui arquivos não rastreados.
- A remodelagem também foi exercitada em uma simulação de DOM com respostas controladas da API: configuração, análise em streaming, painéis fechados por padrão e abertos um por vez, foco e Esc, troca de arquivos, navegação de sugestões, chat e rascunho preservados, triagem, marcação de revisado, notas, formulário de correção e exportação.
- O ambiente bloqueou a inicialização dos serviços e a execução do Chrome ao criar canais locais. Portanto, a aparência em navegador real, a revisão com CLI autenticado, a alteração real de arquivos e a publicação no GitHub ainda precisam de validação prática usando o roteiro acima. Este registro não atesta a conclusão do code review.
