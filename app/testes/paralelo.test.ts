import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";
import { cerebroRoteirizado, refDe } from "./cerebro-roteirizado.js";

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let pasta: string;

const { cerebro } = cerebroRoteirizado(async (c, ex) => {
  await c("ler_pagina");
  const r = await c("propor_plano", { resumo: "1 item", itens: [{ titulo: ex.bot.id, campos: { Resumo: `[ENTREGA] ${ex.bot.id}`, Descrição: "x" } }] });
  const [item] = JSON.parse(r.texto.slice(r.texto.indexOf("[")));
  let p = await c("navegar", { destino: "criar" });
  p = await c("digitar", { ref: refDe(p.texto, 'textbox "Resumo"'), texto: item.campos.Resumo, descricao: "Resumo" });
  p = await c("clicar", { ref: refDe(p.texto, 'button "Criar"'), descricao: "Criar", intencao: "gravar" });
  await c("concluir", { sucesso: true, resumo: "ok" });
});

beforeAll(async () => {
  jira = await iniciarMiniJira();
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-par-"));
  for (const id of ["bot-a", "bot-b"]) {
    await mkdir(path.join(pasta, id, "procedimentos"), { recursive: true });
    await writeFile(path.join(pasta, id, "bot.yaml"), `nome: ${id}\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
    await writeFile(path.join(pasta, id, "procedimentos", "criar.md"), "# Criar\n");
  }
  srv = await criarServidor({ porta: 0, pastaBots: pasta, cerebros: { claude: cerebro } });
});
afterAll(async () => {
  await srv?.fechar();
  await jira?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

const esperar = async (cond: () => boolean, ms = 25_000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("timeout");
};

describe("vários bots ao mesmo tempo", () => {
  it("rodam em paralelo com sessões isoladas (login de um não vale para o outro)", async () => {
    const [bots, ] = [await import("../src/servidor/bots/registro.js").then((m) => m.listarBots(pasta))];
    const proc = { nome: "criar", texto: "# Criar\n" };
    const a = await srv.execucoes.iniciar(bots.find((b) => b.id === "bot-a")!, proc);
    const b = await srv.execucoes.iniciar(bots.find((b) => b.id === "bot-b")!, proc);
    // os dois pedem login: sessões separadas
    await esperar(() => a.pendencia?.tipo === "login" && b.pendencia?.tipo === "login");

    // o usuário loga só no bot A
    const pa = srv.pool.sessao("bot-a")!.pagina;
    await pa.fill("input[name=email]", USUARIO);
    await pa.fill("input[name=senha]", SENHA);
    await pa.click("button[type=submit]");
    await pa.fill("input[name=codigo]", CODIGO);
    await pa.click("button[type=submit]");
    await esperar(() => a.pendencia?.tipo === "aprovacao");
    expect(b.pendencia?.tipo).toBe("login"); // B continua esperando o próprio login

    const pb = srv.pool.sessao("bot-b")!.pagina;
    await pb.fill("input[name=email]", USUARIO);
    await pb.fill("input[name=senha]", SENHA);
    await pb.click("button[type=submit]");
    await pb.fill("input[name=codigo]", CODIGO);
    await pb.click("button[type=submit]");
    await esperar(() => b.pendencia?.tipo === "aprovacao");

    // aprova os dois ao mesmo tempo
    a.responder({ aprovado: true, plano: a.pendencia!.plano });
    b.responder({ aprovado: true, plano: b.pendencia!.plano });
    await esperar(() => a.finalizada && b.finalizada);
    expect([a.estado, b.estado]).toEqual(["concluida", "concluida"]);
    expect(jira.itens.map((i) => i.resumo)).toEqual(expect.arrayContaining(["[ENTREGA] bot-a", "[ENTREGA] bot-b"]));
    expect(srv.execucoes.lista().length).toBe(2);
  });
});
