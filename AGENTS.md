# allAuto — automação de tarefas em sites por procedimentos escritos

Este repositório guarda **configurações de bots** (um por sistema) e **procedimentos** (passo a passo em Markdown) que um agente (Claude Code ou Codex) executa no navegador a pedido do usuário.

## Estrutura

- `bots/<bot>/bot.yaml` — URLs, tela de login e domínios do sistema. **Nunca contém senha, e-mail, token ou cookie.**
- `bots/<bot>/procedimentos/<nome>.md` — o que fazer, regras, mapeamento documento → campos e como conferir.
- `bots/_modelo/` — modelos para criar novos bots e procedimentos.
- `app/` — o app local com tela (recomendado): bots e procedimentos editáveis pela tela, tela ao vivo, login/2FA pelo usuário. Veja `app/README.md`.
- `execucoes/` — logs locais do que foi feito (fora do git).
- `ferramentas/navegador/` — Playwright MCP em versão fixa e sua configuração (perfil só em memória).
- `.claude/hooks/proteger.py` — proteções automáticas (valem para Claude Code e Codex).

## Regras de segurança (inegociáveis)

1. **Credenciais nunca passam por você (agente).** Não peça, não leia, não digite, não repita, não registre senha, e-mail de login, código MFA, token ou cookie. Se o usuário escrever uma credencial no chat, diga para não fazer isso e para trocar a senha.
2. **Login é sempre feito pelo usuário, na janela do navegador.** Ao chegar numa tela de login (ou ao receber o aviso "[allAuto] Tela de login detectada"): pare, peça para o usuário logar na janela aberta e responder **pronto**. Não digite nem clique em nada da tela de login. Depois do "pronto", confira a URL com `browser_tabs` e só então use `browser_snapshot`.
3. **Só o navegador do Playwright MCP deste projeto.** Nunca use o Chrome/Edge do usuário, extensões, `--remote-debugging-port`, CDP, o navegador embutido do agente ou scripts próprios de automação.
4. **Nada de sessão em disco.** Não salve storage state, cookies, capturas de tela, PDFs ou snapshots em arquivo. Feche o navegador (`browser_close`) ao terminar.
5. **Não toque em cofres nem perfis:** Gerenciador de Credenciais do Windows, `keyring`, pastas de dados de navegadores, `.env`, `~/.claude/.credentials.json`.
6. **Nada sai da máquina pelo git:** não adicione `remote` e não faça `push`.
7. **Não altere as proteções** (`.claude/settings.json`, `.claude/hooks/`, `.codex/`, `ferramentas/navegador/`) — só o usuário, manualmente.
8. Se uma proteção bloquear algo, **não tente contornar**. Explique ao usuário o que foi bloqueado.

## Como executar um procedimento

Pedido típico: "execute `jira/documentar-entrega` com o arquivo `C:\docs\entrega.docx`" (no Claude Code: `/executar jira/documentar-entrega C:\docs\entrega.docx`).

1. Leia `bots/<bot>/bot.yaml` e `bots/<bot>/procedimentos/<nome>.md` inteiros.
2. Leia o(s) arquivo(s) de entrada e extraia os dados conforme a seção **Mapeamento**. Se faltar dado obrigatório, pergunte antes de abrir o navegador.
3. Abra a primeira URL do procedimento com `browser_navigate`. Se cair em login, siga a regra 2.
4. Se as **Regras** pedirem, estude registros existentes para copiar o padrão (estrutura, rótulos, tom).
5. **Prévia obrigatória:** mostre em tabela tudo o que será criado/alterado (campo → valor) e espere o "ok" explícito do usuário. Nunca grave sem esse ok quando `confirmar_antes_de_gravar: true`.
6. Execute os passos. Depois, confira conforme a seção **Como conferir**.
7. Registre em `execucoes/AAAA-MM-DD-<site>-<procedimento>.md`: data, arquivo de entrada, o que foi criado (links/IDs) e problemas. **Sem** dados de login.
8. `browser_close`.

Se a tela do site não bater com o procedimento (botão sumiu, campo novo), pare e pergunte — não improvise gravações.

## Criar ou alterar configurações

- Novo bot: copie `bots/_modelo/bot.yaml` para `bots/<bot>/bot.yaml` e preencha com o usuário (ou use a tela do app).
- Novo procedimento: copie `bots/_modelo/procedimentos/procedimento.md` e preencha com o usuário, uma seção por vez.
- Se o site tiver tela de login com endereço diferente do comum, preencha `url_login` e `padroes_login` — é isso que permite à proteção ocultar a tela de login.
