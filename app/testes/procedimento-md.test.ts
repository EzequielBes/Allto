import { describe, expect, it } from "vitest";
import { escreverMarkdown, lerMarkdown, nomeDeArquivo } from "../src/web/procedimentoMd.js";

const MODELO = `---
bot: jira
confirmar_antes_de_gravar: true
---

# Registrar entregas

## Objetivo
Criar um item por entrega.

## Passos
1. Abrir a lista.
2. Criar item.

## Regras
- Seguir o padrão.

## Mapeamento documento → campos
| Documento | Campo |
| --- | --- |
| Título | Resumo |

## Como conferir
- Link de cada item.

## Observações
Texto que o formulário não conhece.
`;

describe("procedimento Markdown ⇄ formulário", () => {
  it("lê seções conhecidas, frontmatter e extras", () => {
    const f = lerMarkdown(MODELO);
    expect(f.titulo).toBe("Registrar entregas");
    expect(f.secoes.passos).toBe("1. Abrir a lista.\n2. Criar item.");
    expect(f.secoes.mapeamento).toContain("| Título | Resumo |");
    expect(f.secoes.conferir).toBe("- Link de cada item.");
    expect(f.frontmatter).toContain("bot: jira");
    expect(f.extras).toContain("## Observações");
  });

  it("ida e volta não perde conteúdo", () => {
    const volta = lerMarkdown(escreverMarkdown(lerMarkdown(MODELO)));
    expect(volta).toEqual(lerMarkdown(MODELO));
  });

  it("aceita variações de título e texto solto", () => {
    const f = lerMarkdown("# T\nTexto solto\n## Regras de negócio\n- x\n## Verificação\n- y");
    expect(f.secoes.objetivo).toBe("Texto solto");
    expect(f.secoes.regras).toBe("- x");
    expect(f.secoes.conferir).toBe("- y");
  });

  it("gera nome de arquivo seguro", () => {
    expect(nomeDeArquivo("Registrar Cards — Sprint 42 (ação)")).toBe("registrar-cards-sprint-42-acao");
  });
});
