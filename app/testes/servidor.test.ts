import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import WebSocket from "ws";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let base: string;
let pasta: string;
let cookie: string;

beforeAll(async () => {
  jira = await iniciarMiniJira();
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-teste-"));
  await mkdir(path.join(pasta, "mini"));
  await writeFile(path.join(pasta, "mini", "bot.yaml"), `
nome: Mini Jira
url_login: ${jira.url}/login
urls:
  inicio: ${jira.url}/projetos
  criar: ${jira.url}/criar
`);
  srv = await criarServidor({ porta: 0, pastaBots: pasta, token: "t".repeat(48) });
  base = srv.url.replace(/\/entrar.*$/, "");
  cookie = `allauto_t=${srv.token}`;
});

afterAll(async () => {
  const etapa = async (n: string, p?: Promise<unknown>) => { const t = setTimeout(() => console.log("PRESO em " + n), 5000); await p; clearTimeout(t); };
  await etapa("pool", srv?.pool.fechar());
  await etapa("app", srv?.app.close());
  await etapa("jira", jira?.fechar());
  await rm(pasta, { recursive: true, force: true });
});

const api = (rota: string, init: RequestInit = {}) =>
  fetch(base + rota, { ...init, headers: { cookie, origin: base, "content-type": "application/json", ...(init.headers ?? {}) } });

function conectar(): Promise<{ ws: WebSocket; msgs: any[]; quadros: Buffer[]; esperar: (f: (m: any) => boolean, ms?: number) => Promise<any> }> {
  return new Promise((ok, falha) => {
    const ws = new WebSocket(base.replace("http", "ws") + "/ws", { headers: { cookie, origin: base } });
    const msgs: any[] = [];
    const quadros: Buffer[] = [];
    const esperando: { f: (m: any) => boolean; ok: (m: any) => void }[] = [];
    ws.on("message", (d, bin) => {
      if (bin) return void quadros.push(d as Buffer);
      const m = JSON.parse(String(d));
      msgs.push(m);
      for (const e of [...esperando]) if (e.f(m)) { esperando.splice(esperando.indexOf(e), 1); e.ok(m); }
    });
    const esperar = (f: (m: any) => boolean, ms = 20_000) =>
      new Promise<any>((res, rej) => {
        const ja = msgs.find(f);
        if (ja) return res(ja);
        const t = setTimeout(() => rej(new Error("timeout esperando mensagem; recebidas: " + JSON.stringify(msgs.slice(-5)))), ms);
        esperando.push({ f, ok: (m) => { clearTimeout(t); res(m); } });
      });
    ws.on("open", () => ok({ ws, msgs, quadros, esperar }));
    ws.on("error", falha);
  });
}

describe("acesso ao servidor", () => {
  it("API sem token → 401", async () => {
    const r = await fetch(base + "/api/bots", { headers: { origin: base } });
    expect(r.status).toBe(401);
  });
  it("token errado no /entrar → 401; certo → cookie HttpOnly", async () => {
    expect((await fetch(base + "/entrar?t=errado", { redirect: "manual" })).status).toBe(401);
    const r = await fetch(srv.url, { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict/);
  });
  it("origem de outro site → 403", async () => {
    const r = await fetch(base + "/api/bots", { headers: { cookie, origin: "https://site-malicioso.com" } });
    expect(r.status).toBe(403);
  });
  it("Host diferente (DNS rebinding) → 421", async () => {
    const porta = new URL(base).port;
    const status = await new Promise<number>((ok, falha) => {
      const req = http.request({ host: "127.0.0.1", port: porta, path: "/api/bots", headers: { cookie, host: "malicioso.com" } }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
      req.on("error", falha);
      req.end();
    });
    expect(status).toBe(421);
  });
  it("WebSocket sem token é recusado", async () => {
    const ws = new WebSocket(base.replace("http", "ws") + "/ws", { headers: { origin: base } });
    const codigo = await new Promise((r) => { ws.on("unexpected-response", (req, res) => { r(res.statusCode); req.destroy(); }); ws.on("open", () => r("aberto")); });
    expect(codigo).toBe(401);
  });
});

describe("sessão do bot com login e 2FA pela tela ao vivo", () => {
  it("abre, transmite quadros, usuário loga pelo WebSocket, passa no 2FA e fica logado", async () => {
    const c = await conectar();
    c.ws.send(JSON.stringify({ t: "assinar", botId: "mini" }));
    const r = await api("/api/bots/mini/abrir", { method: "POST", body: "{}" });
    expect(r.status).toBe(200);

    await c.esperar((m) => m.t === "estado" && m.estado === "login");
    await new Promise((res) => setTimeout(res, 800));
    expect(c.quadros.length).toBeGreaterThan(0);
    expect(c.quadros[0].subarray(0, 2).toString("hex")).toBe("ffd8"); // JPEG

    const entrada = (e: unknown) => c.ws.send(JSON.stringify({ t: "entrada", e }));
    const tecla = (key: string) => { entrada({ t: "tecla", acao: "down", key }); entrada({ t: "tecla", acao: "up", key }); };
    // foca o e-mail clicando no centro aproximado da área: usa Tab, que é determinístico
    tecla("Tab");
    entrada({ t: "texto", texto: USUARIO });
    tecla("Tab");
    for (const ch of SENHA) tecla(ch); // digitação tecla a tecla, como o usuário faria
    tecla("Enter");
    await c.esperar((m) => m.t === "estado" && m.estado === "2fa");

    tecla("Tab");
    entrada({ t: "texto", texto: CODIGO });
    tecla("Enter");
    await c.esperar((m) => m.t === "estado" && m.estado === "logado");

    const bots = await (await api("/api/bots")).json();
    expect(bots[0].sessao.estado).toBe("logado");
    expect(bots[0].sessao.url).toBe(`${jira.url}/projetos`);
    c.ws.close();
  });

  it("navegação para domínio fora do bot é bloqueada e avisada", async () => {
    const c = await conectar();
    c.ws.send(JSON.stringify({ t: "assinar", botId: "mini" }));
    const s = srv.pool.sessao("mini")!;
    await s.pagina.click("text=Link externo").catch(() => undefined);
    const aviso = await c.esperar((m) => m.t === "aviso" && m.tipo === "dominio_bloqueado");
    expect(aviso.url).toBe("https://site-externo.invalid/roubo");
    await expect.poll(() => s.pagina.url(), { timeout: 5000 }).toContain(jira.host);
    c.ws.close();
  });

  it("encerrar apaga a sessão: reabrir pede login de novo", async () => {
    await api("/api/bots/mini/encerrar", { method: "POST", body: "{}" });
    const c = await conectar();
    c.ws.send(JSON.stringify({ t: "assinar", botId: "mini" }));
    await api("/api/bots/mini/abrir", { method: "POST", body: "{}" });
    await c.esperar((m) => m.t === "estado" && m.estado === "login");
    c.ws.close();
  });
});
