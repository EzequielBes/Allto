# Registrar entregas (exemplo — ajuste ao seu Jira)

## Objetivo
Criar um item no Jira para cada entrega listada no documento (ata, release notes, planilha).

## Passos
1. Abrir `inicio` e entrar no projeto certo (ajuste: nome do projeto/quadro).
2. Antes de criar, abrir os 3 itens mais recentes do mesmo tipo para ver o padrão.
3. Para cada entrega: clicar em "Criar", escolher o tipo, preencher Resumo e Descrição e confirmar.

## Regras
- Resumo no mesmo padrão dos itens recentes (prefixo, módulo, versão).
- Descrição: uma frase objetiva com o que foi entregue; sem dados pessoais.
- Nunca alterar itens existentes; só criar.

## Mapeamento documento → campos
| No documento | Campo no Jira |
| --- | --- |
| Nome do módulo + versão | Resumo |
| O que foi entregue | Descrição |

## Como conferir
- Cada item criado abre com o resumo correto. Informe a chave (ex.: ABC-123) e o link de cada um.
