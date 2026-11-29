import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";
import { cerebroRoteirizado, refDe } from "./cerebro-roteirizado.js";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let pasta: string;
let usuario: Browser;
let tela: Page;

const { cerebro } = cerebroRoteirizado(async (c) => {
  let p = await c("ler_pagina");
  await c("narrar", { texto: "Vi a lista de projetos." });
  const r = await c("propor_plano", {
    resumo: "Criar 1 item de entrega",
    itens: [{ titulo: "Módulo E", campos: { Resumo: "[ENTREGA] Módulo E — v3.0", Descrição: "Exportação" } }],
  });
  const plano = JSON.parse(r.texto.slice(r.texto.indexOf("[")));
  p = await c("navegar", { destino: "criar" });
  p = await c("digitar", { ref: refDe(p.texto, 'textbox "Resumo"'), texto: plano[0].campos.Resumo, descricao: "Resumo" });
  p = await c("digitar", { ref: refDe(p.texto, 'textbox "Descrição"'), texto: plano[0].campos["Descrição"], descricao: "Descrição" });
  p = await c("clicar", { ref: refDe(p.texto, 'button "Criar"'), descricao: "Criar item", intencao: "gravar" });
  await c("concluir", { sucesso: true, resumo: "1 item criado", links: [`${jira.url}/item/3`] });
});

beforeAll(async () => {
  jira = await iniciarMiniJira();
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-uiex-"));
  await mkdir(path.join(pasta, "mini", "procedimentos"), { recursive: true });
  await writeFile(path.join(pasta, "mini", "bot.yaml"), `nome: Mini Jira\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
  await writeFile(path.join(pasta, "mini", "procedimentos", "criar-itens.md"), "# Criar itens de entrega\n\nCriar um item por entrega.\n");
  srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaWeb: DIST, cerebros: { claude: cerebro } });
  usuario = await chromium.launch();
  tela = await usuario.newPage({ viewport: { width: 1500, height: 1000 } });
  tela.on("pageerror", (e) => console.log("ERRO NA PÁGINA:", e.stack));
});

afterAll(async () => {
  await usuario?.close();
  await srv?.fechar();
  await jira?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

describe("execução pela interface", () => {
  it("inicia tarefa colando texto, faz login, edita e aprova o plano, acompanha e vê o resultado", async () => {
    await tela.goto(srv.url);
    await tela.getByRole("button", { name: "Iniciar tarefa" }).waitFor();
    await tela.getByPlaceholder("Conteúdo que o robô deve registrar").fill("Entrega do módulo E, v3.0 — exportação");
    await tela.getByRole("button", { name: "Iniciar tarefa" }).click();

    // login pedido: o usuário resolve (direto na página, como já testado pela tela ao vivo)
    await tela.getByText("Sua vez: login / 2FA").waitFor();
    const robo = srv.pool.sessao("mini")!.pagina;
    await robo.fill("input[name=email]", USUARIO);
    await robo.fill("input[name=senha]", SENHA);
    await robo.click("button[type=submit]");
    await robo.fill("input[name=codigo]", CODIGO);
    await robo.click("button[type=submit]");

    // plano aparece para aprovação; o usuário edita o resumo e aprova
    await tela.getByRole("heading", { name: "Aprovar plano" }).waitFor({ timeout: 20_000 }).catch(async () => {
      const ex = srv.execucoes.lista()[0];
      throw new Error(`sem plano na tela. servidor: estado=${ex?.estado} pendencia=${ex?.pendencia?.tipo} erro=${ex?.erro} | tela: ${(await tela.locator("main").textContent())?.slice(0, 800)}`);
    });
    await expect.poll(() => tela.locator(".linha-do-tempo").textContent()).toContain("Vi a lista de projetos.");
    const campo = tela.locator(".item-plano input").first();
    await campo.fill("[ENTREGA] Módulo E — v3.0.1");
    await tela.getByRole("button", { name: /Aprovar e executar/ }).click();

    await tela.locator(".selo.concluida").waitFor({ timeout: 20_000 });
    await expect.poll(() => tela.locator(".ok-caixa").textContent()).toContain("1 item criado");
    expect(jira.itens.at(-1)?.resumo).toBe("[ENTREGA] Módulo E — v3.0.1");
    const linha = (await tela.locator(".linha-do-tempo").textContent()) ?? "";
    expect(linha).toContain("Plano aprovado.");
    expect(linha).toContain("Clicou em Criar item");
    for (const s of [SENHA, USUARIO, CODIGO]) expect(linha).not.toContain(s);
    // histórico lateral mostra a tarefa
    await expect.poll(() => tela.locator(".historico").textContent()).toContain("criar-itens");

    // roteiro proposto no fim: o usuário salva pela tela
    await tela.getByRole("button", { name: "Salvar roteiro" }).click();
    await tela.getByText("Roteiro salvo.", { exact: false }).waitFor();
    await tela.getByRole("button", { name: "Procedimentos" }).click();
    await tela.getByText(/Roteiro gravado: 4 passos por item/).waitFor();
  });
});
