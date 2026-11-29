---
description: Cria a configuração de um novo site no allAuto (sem credenciais)
argument-hint: <nome-da-pasta>
---

Crie `sites/$ARGUMENTS/site.yaml` a partir de `sites/_modelo/site.yaml`.

Pergunte ao usuário, uma coisa por vez: nome do site, URL da tela de login, se há SSO (domínio da tela de login da empresa) e as URLs que os procedimentos vão usar (com um nome curto para cada).

**Nunca** pergunte nem grave usuário, e-mail de login, senha, token ou cookie. Se o usuário oferecer, recuse e explique que o login é sempre feito por ele na janela do navegador.

Mostre o arquivo final e grave só após o ok. Depois, sugira `/novo-procedimento $ARGUMENTS/<nome>`.
