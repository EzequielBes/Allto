---
description: Executa um procedimento do allAuto num site (ex.: /executar jira/documentar-entrega C:\docs\a.docx)
argument-hint: <site>/<procedimento> [arquivos de entrada...]
---

Execute o procedimento `$ARGUMENTS` seguindo **exatamente** a seção "Como executar um procedimento" e as "Regras de segurança" do `AGENTS.md`.

- O primeiro argumento é `<site>/<procedimento>` → `sites/<site>/site.yaml` e `sites/<site>/procedimentos/<procedimento>.md`. Se não existir, liste os procedimentos disponíveis em `sites/*/procedimentos/` e pare.
- Os demais argumentos são os arquivos de entrada.
- Login: nunca digite nada na tela de login. Peça ao usuário para logar na janela e responder **pronto**.
- Prévia em tabela e "ok" explícito antes de gravar.
- Ao terminar: log em `execucoes/` e `browser_close`.
