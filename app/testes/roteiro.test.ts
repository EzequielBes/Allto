import { describe, expect, it } from "vitest";
import { compativel, extrairRoteiro, padraoDeUrl, type AcaoGravada } from "../src/servidor/execucao/roteiro.js";

const PLANO = [
  { titulo: "F", campos: { Resumo: "[ENTREGA] Módulo F — v4.0", Descrição: "Cadastro", Tipo: "Entrega" } },
  { titulo: "G", campos: { Resumo: "[ENTREGA] Módulo G — v4.1", Descrição: "Relatórios", Tipo: "Entrega" } },
];

const acoesDoisItens = (): Array<AcaoGravada & { urlDepois?: string }> => [
  { acao: "navegar", destino: "criar" },
  { acao: "digitar", papel: "textbox", nome: "Resumo", texto: "[ENTREGA] Módulo F — v4.0", enviar: false },
  { acao: "digitar", papel: "textbox", nome: "Descrição", texto: "Cadastro", enviar: false },
  { acao: "selecionar", papel: "combobox", nome: "Tipo", valores: ["Entrega"] },
  { acao: "clicar", papel: "button", nome: "Criar", intencao: "gravar", urlDepois: "http://x/item/3" },
  { acao: "navegar", destino: "criar" },
  { acao: "digitar", papel: "textbox", nome: "Resumo", texto: "[ENTREGA] Módulo G — v4.1", enviar: false },
  { acao: "digitar", papel: "textbox", nome: "Descrição", texto: "Relatórios", enviar: false },
  { acao: "clicar", papel: "button", nome: "Criar", intencao: "gravar", urlDepois: "http://x/item/4" },
];

describe("roteiro a partir da gravação", () => {
  it("pega só o 1º item e liga valores aos campos", () => {
    const { roteiro, motivo } = extrairRoteiro("registrar", acoesDoisItens(), PLANO);
    expect(motivo).toBeUndefined();
    expect(roteiro!.passos).toEqual([
      { acao: "navegar", destino: "criar" },
      { acao: "digitar", papel: "textbox", nome: "Resumo", valor: { campo: "Resumo" }, enviar: false },
      { acao: "digitar", papel: "textbox", nome: "Descrição", valor: { campo: "Descrição" }, enviar: false },
      // "Entrega" é igual nos dois itens → ainda assim ligado ao campo Tipo (não vira constante)
      { acao: "selecionar", papel: "combobox", nome: "Tipo", valores: [{ campo: "Tipo" }] },
      { acao: "clicar", papel: "button", nome: { literal: "Criar" }, intencao: "gravar" },
    ]);
    expect(roteiro!.campos.sort()).toEqual(["Descrição", "Resumo", "Tipo"]);
    expect(roteiro!.urlEsperada).toBe("^/item/\\d+/?$");
    // nenhum dado do documento fica no roteiro
    expect(JSON.stringify(roteiro)).not.toContain("Módulo F");
  });

  it("recusa quando o texto digitado não vem do plano (dado que ficaria fixo)", () => {
    const acoes = acoesDoisItens();
    acoes[1] = { acao: "digitar", papel: "textbox", nome: "Resumo", texto: "texto inventado", enviar: false };
    expect(extrairRoteiro("registrar", acoes, PLANO).motivo).toMatch(/não corresponde/);
  });

  it("formulário aberto no estudo: usa o caminho do 2º item como início", () => {
    const acoes = acoesDoisItens().slice(1); // sem o 1º "navegar criar" (aconteceu antes da aprovação)
    const { roteiro } = extrairRoteiro("registrar", acoes, PLANO);
    expect(roteiro!.passos[0]).toEqual({ acao: "navegar", destino: "criar" });
    expect(roteiro!.passos).toHaveLength(5);
  });

  it("um só item e formulário já aberto: usa a página da aprovação", () => {
    const acoes = acoesDoisItens().slice(1, 5);
    const { roteiro } = extrairRoteiro("registrar", acoes, PLANO.slice(0, 1), "criar");
    expect(roteiro!.passos[0]).toEqual({ acao: "navegar", destino: "criar" });
    expect(extrairRoteiro("registrar", acoes, PLANO.slice(0, 1)).motivo).toMatch(/chegar ao formulário/);
  });

  it("recusa sem clique de gravação", () => {
    expect(extrairRoteiro("r", acoesDoisItens().slice(0, 3), PLANO).motivo).toMatch(/gravação/);
  });

  it("compatibilidade exige os mesmos campos", () => {
    const { roteiro } = extrairRoteiro("registrar", acoesDoisItens(), PLANO);
    expect(compativel(roteiro!, PLANO).ok).toBe(true);
    const r = compativel(roteiro!, [{ titulo: "x", campos: { Resumo: "a", Descrição: "b" } }]);
    expect(r.ok).toBe(false);
    expect(r.faltando).toMatch(/Tipo/);
  });

  it("padrão de URL troca números e chaves tipo ABC-123", () => {
    expect(padraoDeUrl("https://a.atlassian.net/browse/ABC-123")).toBe("^/browse/[A-Z][A-Z0-9]+-\\d+/?$");
    expect(new RegExp(padraoDeUrl("https://a/x/12/edit")!).test("/x/99/edit")).toBe(true);
  });
});
