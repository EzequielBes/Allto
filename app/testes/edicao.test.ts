import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { docx } from "./fixtures-documentos.js";

let srv: ServidorAllAuto;
let pasta: string;
let base: string;
let cookie: string;

beforeAll(async () => {
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-edicao-"));
  srv = await criarServidor({ porta: 0, pastaBots: pasta, token: "e".repeat(48) });
  base = srv.url.replace(/\/entrar.*$/, "");
  cookie = `allauto_t=${srv.token}`;
});
afterAll(async () => {
  await srv?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

const api = async (rota: string, metodo = "GET", corpo?: unknown) => {
  const r = await fetch(base + rota, {
    method: metodo,
    headers: { cookie, origin: base, ...(corpo !== undefined ? { "content-type": "application/json" } : {}) },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  return { status: r.status, dados: await r.json().catch(() => null) };
};

const CONFIG = {
  nome: "Azure DevOps",
  cerebro: "claude",
  supervisao: "plano",
  sessao_horas: 6,
  padroes_login: ["login\\.microsoftonline\\.com"],
  dominios: ["dev.azure.com"],
  urls: { inicio: "https://dev.azure.com/minha-org", quadro: "https://dev.azure.com/minha-org/proj/_boards" },
};

describe("bots pela tela", () => {
  it("cria, lê e atualiza um bot", async () => {
    expect((await api("/api/bots", "POST", { id: "azure", config: CONFIG })).status).toBe(200);
    const lido = await api("/api/bots/azure/config");
    expect(lido.dados.urls.quadro).toBe(CONFIG.urls.quadro);
    const yaml = await readFile(path.join(pasta, "azure", "bot.yaml"), "utf8");
    expect(yaml).toContain("Nunca contém credenciais");
    expect(existsSync(path.join(pasta, "azure", "procedimentos"))).toBe(true);
    expect((await api("/api/bots/azure", "PUT", { config: { ...CONFIG, nome: "Azure (novo)" } })).status).toBe(200);
    const bots = (await api("/api/bots")).dados;
    expect(bots.find((b: { id: string }) => b.id === "azure").nome).toBe("Azure (novo)");
  });

  it("recusa credenciais, dados inválidos, duplicado e nomes de pasta perigosos", async () => {
    const comSenha = await api("/api/bots", "POST", { id: "x1", config: { ...CONFIG, senha: "123" } });
    expect(comSenha.status).toBe(400);
    expect(comSenha.dados.erro).toMatch(/credenciais/);
    const aninhada = await api("/api/bots", "POST", { id: "x2", config: { ...CONFIG, login: { token: "abc" } } });
    expect(aninhada.status).toBe(400);
    const semInicio = await api("/api/bots", "POST", { id: "x3", config: { ...CONFIG, urls: { outra: "https://a.com" } } });
    expect(semInicio.status).toBe(400);
    expect(semInicio.dados.erro).toMatch(/inicio/);
    expect((await api("/api/bots", "POST", { id: "azure", config: CONFIG })).dados.erro).toMatch(/Já existe/);
    for (const id of ["../fora", "..", "Maiusculo", "a/b", "_lixeira", "con:x"]) {
      const r = await api("/api/bots", "POST", { id, config: CONFIG });
      expect(r.status, id).toBe(400);
    }
    expect(await readdir(pasta)).toEqual(["azure"]);
  });
});

describe("procedimentos pela tela", () => {
  it("cria, lista, lê, atualiza e remove para a lixeira", async () => {
    const texto = "# Registrar cards\n\n## Objetivo\nCriar cards.\n";
    expect((await api("/api/bots/azure/procedimentos/registrar-cards", "PUT", { texto })).status).toBe(200);
    expect((await api("/api/bots/azure/procedimentos")).dados).toEqual([{ nome: "registrar-cards", titulo: "Registrar cards", roteiro: null }]);
    expect((await api("/api/bots/azure/procedimentos/registrar-cards")).dados.texto).toBe(texto);
    expect((await api("/api/bots/azure/procedimentos/registrar-cards", "DELETE")).status).toBe(200);
    expect((await api("/api/bots/azure/procedimentos")).dados).toEqual([]);
    const lixo = await readdir(path.join(pasta, "_lixeira"));
    expect(lixo.some((n) => n.endsWith("azure-registrar-cards.md"))).toBe(true);
  });

  it("recusa procedimento com senha escrita, vazio ou nome perigoso", async () => {
    const r = await api("/api/bots/azure/procedimentos/p1", "PUT", { texto: "# P\nLogar com senha: abc123" });
    expect(r.status).toBe(400);
    expect(r.dados.erro).toMatch(/credencial/);
    expect((await api("/api/bots/azure/procedimentos/p1", "PUT", { texto: "  " })).status).toBe(400);
    expect((await api("/api/bots/azure/procedimentos/..%2F..%2Fx", "PUT", { texto: "# x" })).status).toBe(400);
  });
});

describe("documentos", () => {
  it("extrai texto de um .docx enviado pela tela", async () => {
    const base64 = (await docx(["Ata da reunião", "Card: Ajustar relatório"])).toString("base64");
    const r = await api("/api/documentos/extrair", "POST", { nome: "ata.docx", base64 });
    expect(r.status).toBe(200);
    expect(r.dados.tipo).toBe("word");
    expect(r.dados.texto).toContain("Card: Ajustar relatório");
  });
  it("erro claro para tipo não suportado", async () => {
    const r = await api("/api/documentos/extrair", "POST", { nome: "x.exe", base64: "TVo=" });
    expect(r.status).toBe(400);
    expect(r.dados.erro).toMatch(/não suportado/);
  });
});

describe("remoção de bot", () => {
  it("vai para a lixeira e some da lista", async () => {
    expect((await api("/api/bots/azure", "DELETE")).status).toBe(200);
    expect((await api("/api/bots")).dados).toEqual([]);
    const lixo = await readdir(path.join(pasta, "_lixeira"));
    expect(lixo.some((n) => n.endsWith("-azure"))).toBe(true);
  });
});
