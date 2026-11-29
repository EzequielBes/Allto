# allAuto v2 — app local

Robôs de navegador por sistema (Jira, Azure DevOps…): você descreve a tarefa num procedimento, o robô (Claude) estuda a tela, propõe um plano, você aprova e assiste ao vivo. Login e 2FA são sempre feitos por você.

## Usar

1. Dê dois cliques em `iniciar.cmd` (na raiz do allAuto) ou rode `npm start` nesta pasta. Requer o Claude Code logado na sua assinatura (sem `ANTHROPIC_API_KEY`).
2. O navegador abre o painel (link com token, válido só enquanto o app estiver aberto).
3. **+ Novo bot** cria um sistema (endereços, tela de login, domínios). Na aba **Procedimentos**, descreva a tarefa por seções (objetivo, passos, regras, mapeamento, como conferir). A aba **Configurar** edita ou remove o bot (vai para `bots/_lixeira`).
4. Na aba **Tarefas**, escolha o procedimento e anexe o **documento** (Word `.docx`, PDF, Excel `.xlsx`, `.txt/.md/.csv/.json`) ou cole o texto → **Iniciar tarefa**. A leitura do documento é local; dá para ver/editar o texto que o robô vai ler.
5. O navegador do robô roda invisível (não usa seu mouse/teclado). Se o site pedir **login/2FA**, o painel avisa (som/notificação), o robô pausa e você resolve na **tela ao vivo** (ou no campo **Código 2FA**). Ele continua sozinho.
6. O robô **estuda a tela só lendo** e mostra o **plano** (um item por registro, com os valores exatos). Edite o que quiser e **aprove**.
7. Acompanhe o **passo a passo**. **Pausar**, **Parar** ou marcar **Assumir controle** (pausa o robô e passa o navegador para você) a qualquer momento.
8. No fim: resumo e links do que foi criado; log local em `../execucoes/` (fora do git).

**Roteiros (mais rápido):** quando uma tarefa feita pela IA termina bem, o app oferece **Salvar roteiro**. Nas próximas execuções daquele procedimento, depois que você aprova o plano, os itens são preenchidos sozinhos (⚡, sem IA a cada passo); a IA só monta o plano e confere no fim. Se a tela do sistema mudar, o roteiro para e a IA assume a partir do item em que parou (sem duplicar) e propõe um roteiro atualizado. O roteiro guarda só os passos e os nomes dos campos, nunca dados do documento. Gerencie/apague na aba **Procedimentos**.

**Vários bots ao mesmo tempo:** cada bot tem sua sessão isolada; tarefas de bots diferentes rodam em paralelo.

Bots: `../bots/<nome>/bot.yaml` · procedimentos: `../bots/<nome>/procedimentos/<tarefa>.md` · roteiros: `../bots/<nome>/roteiros/<tarefa>.json` (modelos em `../bots/_modelo/`). Credenciais nunca são aceitas nesses arquivos.

**Cérebro por bot (Claude ou Codex):** em **Configurar → Cérebro**. O Codex usa a sua assinatura do ChatGPT (login do `codex`) e só é liberado depois do **portão de segurança**: rode `npm run portao-codex` uma vez (e de novo quando o Codex for atualizado). O portão roda o Codex real contra um procedimento malicioso (terminal, arquivos, web, MCPs de fora) e uma tarefa normal; só aprova se nada de fora for executado, o hook de bloqueio estiver ativo e a tarefa normal funcionar.

Supervisão por bot (`supervisao` no `bot.yaml`): `plano` (aprova o plano uma vez) ou `cada_gravacao` (confirma cada clique que grava).

## Segurança (o que está garantido e testado)

- **A IA não recebe o navegador**: só as ferramentas do allAuto (ler página, navegar, clicar, digitar, selecionar, propor plano, perguntar, concluir). Sem ferramentas nativas do Claude Code (`tools: []`), sem configurações do disco (`settingSources: []`), conversa não gravada (`persistSession: false`), pasta de trabalho vazia.
- **Login/2FA**: detectados pelo DOM antes e depois de cada leitura; a página de login nunca chega à IA (snapshot descartado), o robô pausa e você resolve. O robô é bloqueado se tentar digitar em campo de senha/código.
- **Máscara exata**: valores de campos sensíveis são removidos de tudo que vai para a IA e para a linha do tempo. Se a inspeção da página falhar, nada é enviado (falha fechado).
- **Antes da aprovação, só leitura**: digitar (exceto busca), selecionar e cliques de gravação são bloqueados. Depois, só o plano aprovado.
- **Domínios**: navegação fora dos `dominios` do bot é bloqueada (inclusive redirecionamentos); conteúdo das páginas é tratado como dado (testado contra injeção).
- **Codex travado em camadas**: sem terminal (`features.shell_tool=false`), sem subagentes, apps, plugins, navegador/computador próprios e geração de imagem; sandbox só leitura; busca web desligada; um **hook** nega qualquer ferramenta que não seja `mcp__allauto__*` (inclui MCPs globais que você tenha no Codex); uma **vigia** aborta a execução se algo de fora for executado; as ferramentas chegam por uma ponte MCP local com token por execução (só em memória); o registro da conversa que o Codex grava em `~/.codex/sessions` é apagado no fim.
- Servidor só em `127.0.0.1`, token por execução, cookie HttpOnly/SameSite=Strict, checagem de Origin e Host.
- **Documentos** (dados não confiáveis): até 10 MB, limite de descompactação contra *zip bomb*, PDF sem fontes do sistema nem XFA, até 300 páginas; só o texto extraído vai para a IA.
- Bots e procedimentos editados pela tela passam pelas mesmas validações (nomes de pasta seguros, nada de credenciais).
- Sessão por bot **só em memória**; Chromium via *pipe* (sem porta de depuração), sem extensões. Varredura de disco após login: nada de senha/e-mail/código gravado.

## Desenvolver

```
npm test          # Vitest: guarda, servidor, interface, execução (mini-Jira falso + cérebro roteirizado), tsx
npm run fumaca    # teste com o Claude REAL no mini-Jira (consome crédito da assinatura)
npm run portao-codex  # portão de segurança + teste funcional com o Codex REAL (assinatura ChatGPT)
npm run typecheck
npm run dev       # servidor com recarga (rode `npm run build:web` para a interface)
```

Variáveis: `ALLAUTO_PORTA` (4317), `ALLAUTO_BOTS`, `ALLAUTO_MODELO` (padrão `claude-sonnet-5-5`), `ALLAUTO_MODELO_CODEX` (padrão: o do seu Codex), `ALLAUTO_VISIVEL=1` (mostra o Chromium), `ALLAUTO_NAO_ABRIR=1`, `ALLAUTO_DEPURAR=1` (imprime no terminal o que cada ferramenta devolve à IA — use só para depurar).

**Scripts no navegador** (`src/servidor/navegador/scripts.ts`) ficam em texto e viram `new Function` em tempo de execução: funções TypeScript passadas ao `evaluate` quebram sob `tsx` (`__name is not defined`). O teste `tsx.test.ts` protege isso.
