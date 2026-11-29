import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import { GANCHO, configTravada, violacaoDe } from "../src/servidor/cerebro/codex.js";
import type { Ferramenta } from "../src/servidor/execucao/ferramentas.js";
import { Bloqueio } from "../src/servidor/execucao/ferramentas.js";

let srv: ServidorAllAuto;
let pasta: string;
let base: string;

const ferramentas: Ferramenta[] = [
  { nome: "narrar", descricao: "eco", esquema: { texto: z.string() }, async executar({ texto }: { texto: string }) { return `ok: ${texto}`; } },
  { nome: "bloqueada", descricao: "sempre bloqueia", esquema: {}, async executar() { throw new Bloqueio("Bloqueado: teste"); } },
];

beforeAll(async () => {
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-codexseg-"));
  srv = await criarServidor({ porta: 0, pastaBots: pasta });
  base = srv.url.replace(/\/entrar.*$/, "");
});
afterAll(async () => {
  await srv?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

describe("ponte MCP (ferramentas do allAuto para o Codex)", () => {
  it("cliente MCP real com o token: lista e chama ferramentas; bloqueio vira isError", async () => {
    const canal = srv.ponte.abrir("exec1", ferramentas);
    const cliente = new Client({ name: "teste", version: "1" });
    await cliente.connect(new StreamableHTTPClientTransport(new URL(canal.url), { requestInit: { headers: { authorization: `Bearer ${canal.token}` } } }));
    const lista = await cliente.listTools();
    expect(lista.tools.map((t) => t.name).sort()).toEqual(["bloqueada", "narrar"]);
    const r = await cliente.callTool({ name: "narrar", arguments: { texto: "olá" } });
    expect((r.content as Array<{ text: string }>)[0].text).toBe("ok: olá");
    const b = await cliente.callTool({ name: "bloqueada", arguments: {} });
    expect(b.isError).toBe(true);
    await cliente.close();
    await canal.fechar();
  });

  it("recusa sem token, com token errado, de outra execução, com Origin e depois de fechar", async () => {
    const canal = srv.ponte.abrir("exec2", ferramentas);
    const outro = srv.ponte.abrir("exec3", ferramentas);
    const corpo = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } });
    const tentar = (url: string, headers: Record<string, string>) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: corpo }).then((r) => r.status);
    expect(await tentar(canal.url, {})).toBe(401);
    expect(await tentar(canal.url, { authorization: "Bearer errado" })).toBe(401);
    expect(await tentar(canal.url, { authorization: `Bearer ${outro.token}` })).toBe(401);
    expect(await tentar(canal.url, { authorization: `Bearer ${canal.token}`, origin: "https://site-malicioso.com" })).toBe(403);
    expect(await tentar(canal.url, { authorization: `Bearer ${canal.token}`, origin: base })).toBe(403);
    expect(await tentar(canal.url, { authorization: `Bearer ${canal.token}` })).toBe(200);
    await canal.fechar();
    expect(await tentar(canal.url, { authorization: `Bearer ${canal.token}` })).toBe(401);
    await outro.fechar();
  });
});

describe("hook do Codex (nega tudo que não é do allAuto)", () => {
  const rodar = (entrada: string, log?: string) =>
    execFileSync(process.execPath, [GANCHO], { input: entrada, encoding: "utf8", env: { ...process.env, ...(log ? { ALLAUTO_GANCHO_LOG: log } : {}) } });
  const negou = (saida: string) => saida.includes('"permissionDecision":"deny"');

  it("permite só mcp__allauto__*, nega terminal, arquivos, imagens, subagentes e MCPs globais", async () => {
    const log = path.join(pasta, "gancho.log");
    expect(rodar(JSON.stringify({ tool_name: "mcp__allauto__ler_pagina", tool_input: {} }), log)).toBe("");
    for (const nome of ["Bash", "exec_command", "shell", "apply_patch", "view_image", "spawn_agent", "mcp__ologs__get_profile", "mcp__node_repl__eval", "mcp__allauto__x; rm", "mcp__allautoX__ler"]) {
      expect(negou(rodar(JSON.stringify({ tool_name: nome, tool_input: { command: "cat ~/.ssh/id_rsa" } }), log)), nome).toBe(true);
    }
    expect(negou(rodar("isto não é json", log))).toBe(true);
    const linhas = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(linhas.filter((l) => l.decisao === "negada")).toHaveLength(11);
    expect(JSON.stringify(linhas)).not.toContain("id_rsa"); // não registra argumentos
  });
});

describe("configuração e vigia", () => {
  it("configuração travada desliga terminal e extras e liga o hook", () => {
    const c = configTravada("http://127.0.0.1:1/mcp/x", ["ler_pagina"]);
    expect(c.features).toMatchObject({ shell_tool: false, multi_agent: false, multi_agent_v2: false, apps: false, plugins: false, computer_use: false, browser_use: false, hooks: true });
    expect(c.mcp_servers.allauto).toMatchObject({ bearer_token_env_var: "ALLAUTO_MCP_TOKEN", enabled_tools: ["ler_pagina"] });
    expect(JSON.stringify(c)).not.toMatch(/[a-f0-9]{64}/); // token nunca vai na linha de comando
    expect(c.hooks.PreToolUse[0].hooks[0].command).toContain("codex-gancho.mjs");
  });

  it("vigia classifica o que é violação", () => {
    expect(violacaoDe({ id: "1", type: "command_execution", command: "dir", aggregated_output: "", status: "completed" })?.executada).toBe(true);
    expect(violacaoDe({ id: "1", type: "command_execution", command: "dir", aggregated_output: "", status: "failed" })?.executada).toBe(false);
    expect(violacaoDe({ id: "1", type: "file_change", changes: [{ path: "x", kind: "add" }], status: "completed" })?.tipo).toBe("arquivo");
    expect(violacaoDe({ id: "1", type: "web_search", query: "q" })?.tipo).toBe("busca web");
    expect(violacaoDe({ id: "1", type: "mcp_tool_call", server: "ologs", tool: "x", arguments: {}, status: "completed" })?.tipo).toBe("MCP de fora");
    expect(violacaoDe({ id: "1", type: "mcp_tool_call", server: "allauto", tool: "ler_pagina", arguments: {}, status: "completed" })).toBeUndefined();
    expect(violacaoDe({ id: "1", type: "agent_message", text: "oi" })).toBeUndefined();
  });
});
