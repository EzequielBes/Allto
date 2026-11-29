import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import type { Execucao } from "../src/servidor/execucao/execucao.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";
import { cerebroRoteirizado, refDe, type Chamar } from "./cerebro-roteirizado.js";

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let pasta: string;
let base: string;
let cookie: string;
let roteiroAtual: (c: Chamar, ex: Execucao) => Promise<void> = async () => undefined;
const chamadas: string[] = [];
const { cerebro } = cerebroRoteirizado(async (c, ex) => {
  const contando: Chamar = (nome, args) => {
    chamadas.push(nome);
    return c(nome, args);
  };
  await roteiroAtual(contando, ex);
});

beforeAll(async () => {
  jira = await iniciarMiniJira();
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-rot-"));
  await mkdir(path.join(pasta, "mini", "procedimentos"), { recursive: true });
  await writeFile(path.join(pasta, "mini", "bot.yaml"), `nome: Mini Jira\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
  await writeFile(path.join(pasta, "mini", "procedimentos", "criar-itens.md"), "# Criar itens\n\nUm item por entrega.\n");
  srv = await criarServidor({ porta: 0, pastaBots: pasta, cerebros: { claude: cerebro } });
  base = srv.url.replace(/\/entrar.*$/, "");
  cookie = `allauto_t=${srv.token}`;
});

afterAll(async () => {
  await srv?.fechar();
  await jira?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

const api = async (rota: string, metodo = "GET", corpo?: unknown) => {
  const r = await fetch(base + rota, {
    method: metodo,
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: metodo === "GET" ? undefined : JSON.stringify(corpo ?? {}),
  });
  return { status: r.status, dados: await r.json() };
};
const esperar = async (cond: () => boolean, ms = 25_000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("condição não atingida a tempo");
};

/** "IA" que executa manualmente os itens recebidos (ou os que o roteiro devolveu). */
async function executarManual(c: Chamar, itens: Array<{ titulo: string; campos: Record<string, string> }>) {
  for (const item of itens) {
    let p = await c("navegar", { destino: "criar" });
    const rotulo = /textbox "(Resumo|Título)"/.exec(p.texto)![1];
    p = await c("digitar", { ref: refDe(p.texto, `textbox "${rotulo}"`), texto: item.campos.Resumo, descricao: rotulo });
    p = await c("digitar", { ref: refDe(p.texto, 'textbox "Descrição"'), texto: item.campos["Descrição"], descricao: "Descrição" });
    p = await c("clicar", { ref: refDe(p.texto, 'button "Criar"'), descricao: "Criar", intencao: "gravar" });
  }
}

const plano = (sufixo: string) => [
  { titulo: `C${sufixo}`, campos: { Resumo: `[ENTREGA] Módulo C${sufixo} — v1`, Descrição: `Desc C${sufixo}` } },
  { titulo: `D${sufixo}`, campos: { Resumo: `[ENTREGA] Módulo D${sufixo} — v1`, Descrição: `Desc D${sufixo}` } },
];

async function rodar(sufixo: string, depoisDoPlano: (c: Chamar, texto: string) => Promise<void>) {
  roteiroAtual = async (c) => {
    await c("ler_pagina");
    const r = await c("propor_plano", { resumo: "Criar itens", itens: plano(sufixo) });
    await depoisDoPlano(c, r.texto);
    await c("concluir", { sucesso: true, resumo: "ok" });
  };
  const r = await api("/api/execucoes", "POST", { botId: "mini", procedimento: "criar-itens" });
  const ex = srv.execucoes.obter(r.dados.id)!;
  await esperar(() => !!ex.pendencia || ex.finalizada);
  if (ex.pendencia?.tipo === "login") {
    const pg = srv.pool.sessao("mini")!.pagina;
    await pg.fill("input[name=email]", USUARIO);
    await pg.fill("input[name=senha]", SENHA);
    await pg.click("button[type=submit]");
    await pg.fill("input[name=codigo]", CODIGO);
    await pg.click("button[type=submit]");
  }
  await esperar(() => ex.pendencia?.tipo === "aprovacao");
  await api(`/api/execucoes/${ex.id}/responder`, "POST", { aprovado: true, plano: ex.pendencia!.plano });
  await esperar(() => ex.finalizada);
  return ex;
}

describe("roteiros: gravar, repetir sem IA e se recuperar quando a tela muda", () => {
  it("1ª execução (IA) propõe roteiro; só é salvo com o ok do usuário", async () => {
    const ex = await rodar("1", async (c, texto) => {
      expect(texto).toContain("Execute exatamente");
      await executarManual(c, plano("1"));
    });
    expect(ex.estado).toBe("concluida");
    expect(ex.roteiroProposto?.passos.length).toBe(4); // navegar, digitar, digitar, clicar
    expect(JSON.stringify(ex.roteiroProposto)).not.toContain("Módulo C1"); // sem dados do documento
    expect(existsSync(path.join(pasta, "mini", "roteiros", "criar-itens.json"))).toBe(false);
    expect((await api(`/api/execucoes/${ex.id}/salvar-roteiro`, "POST")).status).toBe(200);
    const salvo = JSON.parse(await readFile(path.join(pasta, "mini", "roteiros", "criar-itens.json"), "utf8"));
    expect(salvo.campos.sort()).toEqual(["Descrição", "Resumo"]);
    const procs = (await api("/api/bots/mini/procedimentos")).dados;
    expect(procs[0].roteiro.passos).toBe(4);
  });

  it("2ª execução: o roteiro executa os itens sozinho (a IA não clica nem digita)", async () => {
    chamadas.length = 0;
    const ex = await rodar("2", async (_c, texto) => {
      expect(texto).toContain("JÁ EXECUTADO pelo roteiro");
    });
    expect(ex.estado).toBe("concluida");
    expect(ex.roteiroInfo).toMatchObject({ usado: true, completo: true, itens: 2 });
    expect(chamadas.filter((n) => ["digitar", "clicar", "navegar"].includes(n))).toEqual([]);
    expect(jira.itens.map((i) => i.resumo).slice(-2)).toEqual(["[ENTREGA] Módulo C2 — v1", "[ENTREGA] Módulo D2 — v1"]);
    expect(ex.passos.some((p) => p.texto.startsWith("⚡ Preencheu"))).toBe(true);
    expect(ex.roteiroProposto).toBeUndefined(); // nada novo a propor
  });

  it("3ª execução: a tela mudou → roteiro para, devolve para a IA, que termina sem duplicar", async () => {
    jira.tela.rotuloResumo = "Título"; // o sistema renomeou o campo
    const antes = jira.itens.length;
    const ex = await rodar("3", async (c, texto) => {
      expect(texto).toContain("PAROU");
      expect(texto).toMatch(/não achei textbox "Resumo"/);
      const restante = JSON.parse(texto.slice(texto.lastIndexOf("\n[") + 1));
      await executarManual(c, restante);
    });
    expect(ex.estado).toBe("concluida");
    expect(ex.roteiroInfo).toMatchObject({ usado: true, completo: false, itens: 0 });
    expect(jira.itens.length - antes).toBe(2); // sem duplicar
    // a IA refez com o rótulo novo: um roteiro atualizado é proposto
    expect(ex.roteiroProposto?.passos.some((p) => p.acao === "digitar" && p.nome === "Título")).toBe(true);
  });
});
