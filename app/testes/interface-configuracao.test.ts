import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { cerebroRoteirizado } from "./cerebro-roteirizado.js";
import { docx } from "./fixtures-documentos.js";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

let srv: ServidorAllAuto;
let pasta: string;
let usuario: Browser;
let tela: Page;
let documentoRecebido = "";

const { cerebro } = cerebroRoteirizado(async (c, ex) => {
  documentoRecebido = ex.documento?.texto ?? "";
  await c("concluir", { sucesso: true, resumo: "ok (teste)" });
});

beforeAll(async () => {
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-uicfg-"));
  srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaWeb: DIST, cerebros: { claude: cerebro } });
  usuario = await chromium.launch();
  tela = await usuario.newPage({ viewport: { width: 1500, height: 1100 } });
  tela.on("pageerror", (e) => console.log("ERRO NA PÁGINA:", e.message));
  tela.on("dialog", (d) => void d.accept());
});

afterAll(async () => {
  await usuario?.close();
  await srv?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

describe("configuração pela tela", () => {
  it("cria bot, cria procedimento por seções e inicia tarefa com .docx", async () => {
    await tela.goto(srv.url);
    await tela.getByRole("button", { name: "+ Novo bot" }).click();
    await tela.getByPlaceholder("Ex.: Jira Suporte").fill("Azure DevOps Time");
    expect(await tela.getByPlaceholder("jira-suporte").inputValue()).toBe("azure-devops-time");
    await tela.locator(".linha-url").first().locator("input").nth(1).fill("https://dev.azure.com/minha-org");
    await tela.getByRole("button", { name: "+ Endereço" }).click();
    await tela.locator(".linha-url").nth(1).locator("input").nth(0).fill("quadro");
    await tela.locator(".linha-url").nth(1).locator("input").nth(1).fill("https://dev.azure.com/minha-org/proj/_boards");
    await tela.getByPlaceholder("*.atlassian.net").fill("*.visualstudio.com");
    await tela.getByRole("button", { name: "Criar bot" }).click();

    // cai na aba de procedimentos do bot novo
    await tela.getByRole("button", { name: "+ Novo procedimento" }).click();
    await tela.getByPlaceholder("Ex.: Registrar entregas da sprint").fill("Registrar cards da reunião");
    await tela.getByPlaceholder(/O que esta tarefa produz/).fill("Criar um card por decisão da ata.");
    await tela.getByPlaceholder(/Onde ir e o que fazer/).fill("1. Abrir o quadro.\n2. Criar o card.");
    await tela.getByRole("button", { name: "Salvar" }).click();
    await tela.getByText("Procedimento salvo.").waitFor();

    const yaml = await readFile(path.join(pasta, "azure-devops-time", "bot.yaml"), "utf8");
    expect(yaml).toContain("quadro: https://dev.azure.com/minha-org/proj/_boards");
    expect(yaml).toContain("*.visualstudio.com");
    const md = await readFile(path.join(pasta, "azure-devops-time", "procedimentos", "registrar-cards-da-reuniao.md"), "utf8");
    expect(md).toContain("# Registrar cards da reunião");
    expect(md).toContain("## Passos\n1. Abrir o quadro.");

    // procedimento com senha escrita é recusado pela tela
    await tela.getByPlaceholder(/Padrões a seguir/).fill("Entrar com senha: 12345");
    await tela.getByRole("button", { name: "Salvar" }).click();
    await tela.getByText(/parece conter uma senha/).waitFor();
    await tela.getByPlaceholder(/Padrões a seguir/).fill("");
    await tela.getByRole("button", { name: "Salvar" }).click();

    // nova tarefa com documento Word
    await tela.getByRole("button", { name: "Tarefas" }).click();
    const arq = path.join(pasta, "ata.docx");
    await writeFile(arq, await docx(["Ata da reunião de 28/11", "Decisão: migrar relatório para o novo servidor"]));
    await tela.locator('input[type="file"]').setInputFiles(arq);
    await tela.getByText(/ata\.docx: \d+ caracteres/).waitFor();
    await tela.getByRole("button", { name: /ver\/editar o que o robô vai ler/ }).click();
    expect(await tela.locator(".doc-lido textarea").inputValue()).toContain("Decisão: migrar relatório");
    await tela.getByRole("button", { name: "Iniciar tarefa" }).click();
    await tela.locator(".selo.concluida").waitFor({ timeout: 20_000 });
    expect(documentoRecebido).toContain("Decisão: migrar relatório para o novo servidor");
  });

  it("edição do bot pela tela salva e atualiza a lista", async () => {
    await tela.getByRole("button", { name: "Configurar" }).click();
    await expect.poll(() => tela.getByPlaceholder("Ex.: Jira Suporte").inputValue()).toBe("Azure DevOps Time"); // configuração carregada
    await tela.getByPlaceholder("Ex.: Jira Suporte").fill("Azure DevOps Time 2");
    await tela.getByRole("button", { name: "Salvar" }).click();
    await tela.getByText(/Salvo\./).waitFor();
    await expect.poll(() => tela.locator(".bots").textContent()).toContain("Azure DevOps Time 2");
  });
});
