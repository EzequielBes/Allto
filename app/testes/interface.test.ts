import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let pasta: string;
let usuario: Browser;
let tela: Page;

beforeAll(async () => {
  jira = await iniciarMiniJira();
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-ui-"));
  await mkdir(path.join(pasta, "mini"));
  await writeFile(path.join(pasta, "mini", "bot.yaml"), `nome: Mini Jira\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
  srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaWeb: DIST });
  usuario = await chromium.launch();
  tela = await usuario.newPage({ viewport: { width: 1400, height: 1000 } });
});

afterAll(async () => {
  await usuario?.close();
  await srv?.fechar();
  await jira?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

/** Clica na tela ao vivo exatamente sobre o elemento `seletor` da página do robô. */
async function clicarSobre(seletor: string) {
  const robo = srv.pool.sessao("mini")!.pagina;
  const caixa = (await robo.locator(seletor).boundingBox())!;
  const vp = robo.viewportSize()!;
  const img = (await tela.locator(".tela img").boundingBox())!;
  await tela.mouse.click(
    img.x + ((caixa.x + caixa.width / 2) / vp.width) * img.width,
    img.y + ((caixa.y + caixa.height / 2) / vp.height) * img.height,
  );
}

describe("interface web", () => {
  it("login pelo clique e teclado na tela ao vivo, com acentos e 2FA pelo campo de código", async () => {
    await tela.goto(srv.url);
    await expect.poll(() => tela.locator(".bots li").first().textContent()).toContain("Mini Jira");
    await tela.getByRole("button", { name: "Abrir sessão" }).click();
    await tela.getByText("Faça o login na tela abaixo").waitFor();
    await expect.poll(async () => (await tela.locator(".tela img").getAttribute("src")) ?? "").toMatch(/^blob:/);
    expect(await tela.getByRole("checkbox").isChecked()).toBe(true); // controle oferecido automaticamente

    const robo = srv.pool.sessao("mini")!.pagina;
    await clicarSobre("input[name=email]");
    await tela.keyboard.type("ação ê");
    await expect.poll(() => robo.inputValue("input[name=email]")).toBe("ação ê");
    await tela.keyboard.press("Control+A");
    await tela.keyboard.press("Backspace");
    await expect.poll(() => robo.inputValue("input[name=email]")).toBe("");
    await tela.keyboard.type(USUARIO);
    await clicarSobre("input[name=senha]");
    await tela.keyboard.type(SENHA);
    await expect.poll(() => robo.inputValue("input[name=email]")).toBe(USUARIO);
    await expect.poll(() => robo.inputValue("input[name=senha]")).toBe(SENHA);
    await tela.keyboard.press("Enter");

    await tela.getByText("Digite o código 2FA").waitFor();
    await clicarSobre("input[name=codigo]");
    await tela.getByPlaceholder("Código 2FA").fill(CODIGO);
    await tela.getByRole("button", { name: "Enviar código" }).click();

    await expect.poll(() => tela.locator(".bots li").first().textContent(), { timeout: 15_000 }).toContain("Logado");
    await expect.poll(() => robo.url()).toBe(`${jira.url}/projetos`);
  });

  it("'Ir para' navega para uma URL nomeada do bot", async () => {
    await tela.locator("select").selectOption("criar");
    await expect.poll(() => srv.pool.sessao("mini")!.pagina.url()).toBe(`${jira.url}/criar`);
  });

  it("nada da senha, do e-mail ou da sessão vai para o disco; Chromium sem porta de depuração", async () => {
    const inicio = Date.now() - 10 * 60_000;
    const alvos = [SENHA, USUARIO, CODIGO].map((s) => Buffer.from(s));
    const achados: string[] = [];
    const varrer = (dir: string, profundidade = 0) => {
      let itens: string[] = [];
      try { itens = readdirSync(dir); } catch { return; }
      for (const nome of itens) {
        const p = path.join(dir, nome);
        let st;
        try { st = statSync(p); } catch { continue; }
        if (st.isDirectory()) { if (profundidade < 6 && nome !== "node_modules") varrer(p, profundidade + 1); continue; }
        if (st.mtimeMs < inicio || st.size > 20_000_000) continue;
        let dados: Buffer;
        try { dados = readFileSync(p); } catch { continue; }
        for (const a of alvos) if (dados.includes(a)) achados.push(p);
      }
    };
    // Perfis temporários do Chromium do Playwright + pasta do app.
    for (const nome of readdirSync(tmpdir())) if (/playwright|chromium/i.test(nome)) varrer(path.join(tmpdir(), nome));
    varrer(path.resolve(DIST, ".."), 0);
    expect(achados.filter((p) => !p.includes(`${path.sep}testes${path.sep}`))).toEqual([]);

    if (process.platform === "win32") {
      const linhas = execFileSync("powershell", ["-NoProfile", "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name like '%chrom%' or Name like '%headless%'\" | Select-Object -ExpandProperty CommandLine"], { encoding: "utf8" });
      const portas = linhas.split(String.fromCharCode(10)).filter((l) => /remote-debugging-port/.test(l) && /ms-playwright/.test(l));
      expect(portas).toEqual([]);
      expect(linhas).toMatch(/remote-debugging-pipe/);
    }
  });
});
