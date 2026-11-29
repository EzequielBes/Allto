---
description: Cria a configuração de um novo bot no allAuto (sem credenciais)
argument-hint: <nome-da-pasta>
---

Crie `bots/$ARGUMENTS/bot.yaml` a partir de `bots/_modelo/bot.yaml` (o app também faz isso pela tela, na aba de bots).

Pergunte ao usuário, uma coisa por vez: nome do sistema, URL da tela de login, se há SSO (domínio da tela de login da empresa), domínios permitidos e as URLs que os procedimentos vão usar (com um nome curto para cada).

**Nunca** pergunte nem grave usuário, e-mail de login, senha, token ou cookie. Se o usuário oferecer, recuse e explique que o login é sempre feito por ele na janela do navegador.

Mostre o arquivo final e grave só após o ok. Depois, sugira `/novo-procedimento $ARGUMENTS/<nome>`.
