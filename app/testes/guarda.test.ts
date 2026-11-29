import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { detectar, hostCasa, mascarar, urlEhLogin, urlPermitida, urlSegura, valoresSensiveis } from "../src/servidor/navegador/guarda.js";
import { lerBot, type Bot } from "../src/servidor/bots/registro.js";

const bot: Bot = lerBot("teste", `
nome: Teste
url_login: https://empresa.exemplo.com/acesso/entrar
dominios: ["*.atlassian.net"]
urls:
  inicio: https://empresa.atlassian.net/jira
`);

let nav: Browser;
let page: Page;
beforeAll(async () => {
  nav = await chromium.launch();
  page = await nav.newPage();
});
afterAll(async () => nav.close());

const html = (corpo: string) => page.setContent(`<!doctype html><html><body>${corpo}</body></html>`);

describe("detecção de login e 2FA", () => {
  it("formulário com senha → login", async () => {
    await html(`<label>E-mail <input type=email></label><label>Senha <input type=password></label>`);
    expect((await detectar(page, bot)).estado).toBe("login");
  });
  it("campo one-time-code → 2fa", async () => {
    await html(`<p>Digite o código</p><input autocomplete="one-time-code">`);
    expect((await detectar(page, bot)).estado).toBe("2fa");
  });
  it("campo curto numérico com texto de verificação → 2fa", async () => {
    await html(`<p>Enter code from your authenticator app</p><input inputmode="numeric" maxlength="6" name="x1">`);
    expect((await detectar(page, bot)).estado).toBe("2fa");
  });
  it("aprovação por push (só texto) → 2fa", async () => {
    await html(`<h1>Approve sign in request</h1><p>Open your Authenticator app and enter the number 42</p>`);
    expect((await detectar(page, bot)).estado).toBe("2fa");
  });
  it("senha dentro de iframe → login", async () => {
    await html(`<iframe srcdoc="<input type=password>"></iframe>`);
    await page.waitForTimeout(200);
    expect((await detectar(page, bot)).estado).toBe("login");
  });
  it("página comum → normal", async () => {
    await html(`<h1>ABC-1 Entrega</h1><input name="resumo" value="x">`);
    expect((await detectar(page, bot)).estado).toBe("normal");
  });
  it("campo de senha oculto não conta", async () => {
    await html(`<h1>Painel</h1><input type=password style="display:none">`);
    expect((await detectar(page, bot)).estado).toBe("normal");
  });
});

describe("URLs", () => {
  it("login por provedor, url_login e caminho", () => {
    expect(urlEhLogin("https://login.microsoftonline.com/common/oauth2", bot)).toBe(true);
    expect(urlEhLogin("https://empresa.exemplo.com/acesso/entrar/", bot)).toBe(true);
    expect(urlEhLogin("https://empresa.atlassian.net/login?x=1", bot)).toBe(true);
    expect(urlEhLogin("https://empresa.atlassian.net/browse/ABC-1", bot)).toBe(false);
  });
  it("domínios permitidos com curinga, url do bot e provedores", () => {
    expect(urlPermitida("https://empresa.atlassian.net/x", bot)).toBe(true);
    expect(urlPermitida("https://outra.atlassian.net/x", bot)).toBe(true);
    expect(urlPermitida("https://login.microsoftonline.com/x", bot)).toBe(true);
    expect(urlPermitida("https://atlassian.net.malicioso.com/x", bot)).toBe(false);
    expect(urlPermitida("https://site-x.com/", bot)).toBe(false);
    expect(urlPermitida("file:///C:/Windows/win.ini", bot)).toBe(false);
    expect(urlPermitida("javascript:alert(1)", bot)).toBe(false);
  });
  it("hostCasa não aceita sufixo sem ponto", () => {
    expect(hostCasa("evilatlassian.net", "*.atlassian.net")).toBe(false);
    expect(hostCasa("atlassian.net", "*.atlassian.net")).toBe(true);
  });
  it("urlSegura remove query e fragmento", () => {
    expect(urlSegura("https://a.com/cb?code=SEGREDO#token=X")).toBe("https://a.com/cb");
  });
});

describe("máscara exata", () => {
  it("valores de campos sensíveis somem do texto, mesmo com rótulo estranho", async () => {
    await html(`<label>Palavra-chave <input type=password id=a></label><label>Código <input autocomplete="one-time-code" id=b></label><input id=c name=resumo>`);
    await page.fill("#a", "SENHA-SECRETA-123");
    await page.fill("#b", "987654");
    await page.fill("#c", "Entrega do módulo");
    const snapshot = await page.locator("body").ariaSnapshot();
    expect(snapshot).toContain("SENHA-SECRETA-123"); // prova que o snapshot cru vaza
    const valores = await valoresSensiveis(page);
    const seguro = mascarar(snapshot, valores);
    expect(seguro).not.toContain("SENHA-SECRETA-123");
    expect(seguro).not.toContain("987654");
    expect(seguro).toContain("Entrega do módulo");
  });
});

describe("bot.yaml", () => {
  it("recusa credenciais na configuração", () => {
    expect(() => lerBot("x", `nome: X\nsenha: abc\nurls:\n  inicio: https://a.com`)).toThrow(/credenciais/);
    expect(() => lerBot("x", `nome: X\nlogin:\n  password: abc\nurls:\n  inicio: https://a.com`)).toThrow(/credenciais/);
  });
  it("exige urls.inicio", () => {
    expect(() => lerBot("x", `nome: X\nurls:\n  outra: https://a.com`)).toThrow();
  });
});
