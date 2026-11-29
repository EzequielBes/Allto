# allAuto v2 — app local

Robôs de navegador por sistema (Jira, Azure DevOps…), com tela ao vivo e login/2FA feitos por você.

## Usar

1. Dê dois cliques em `iniciar.cmd` (na raiz do allAuto) ou rode `npm start` nesta pasta.
2. O navegador abre o painel (link com token, válido só enquanto o app estiver aberto).
3. Escolha o bot → **Abrir sessão**. O navegador do robô roda invisível, sem usar seu mouse/teclado.
4. Quando pedir login ou 2FA, o painel avisa (som/notificação) e liga **Assumir controle**: clique e digite direto na tela ao vivo, ou use o campo **Código 2FA**.
5. **Encerrar sessão** (ou fechar o app) apaga a sessão da memória.

Bots ficam em `../bots/<nome>/bot.yaml` (modelo em `../bots/_modelo/`). Credenciais nunca são aceitas nesses arquivos.

## Segurança (o que está garantido e testado)

- Servidor só em `127.0.0.1`, token aleatório por execução, cookie HttpOnly/SameSite=Strict, checagem de Origin e Host (anti DNS rebinding).
- Uma sessão por bot em contexto de navegador **só em memória**; Chromium do Playwright via *pipe* (sem porta de depuração), sem extensões, sem service workers, sem downloads.
- Navegação principal fora dos `dominios` do bot é bloqueada e avisada.
- O que você digita na tela ao vivo vai direto para a página; não é registrado.
- Teste automatizado varre o disco após um login e confirma que senha, e-mail e código não foram gravados.

## Desenvolver

```
npm test          # Vitest: guarda, servidor, interface (mini-Jira falso local)
npm run typecheck
npm run dev       # servidor com recarga (rode `npm run build:web` para a interface)
```

Variáveis: `ALLAUTO_PORTA` (padrão 4317), `ALLAUTO_BOTS`, `ALLAUTO_VISIVEL=1` (mostra o Chromium, para depurar), `ALLAUTO_NAO_ABRIR=1`.
