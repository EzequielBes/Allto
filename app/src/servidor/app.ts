import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import type { WebSocket } from "ws";
import { listarBots, type Bot } from "./bots/registro.js";
import { PoolNavegador, type Quadro } from "./navegador/pool.js";
import { EsquemaEntrada, aplicarEntrada } from "./navegador/aovivo.js";
import { z } from "zod";
import { listarProcedimentos, lerProcedimento } from "./bots/procedimentos.js";
import { GerenciadorExecucoes } from "./execucao/gerenciador.js";
import type { Cerebro } from "./cerebro/tipos.js";
import { cerebroClaude } from "./cerebro/claude.js";
import { cerebroCodex } from "./cerebro/codex.js";
import { PonteMcp } from "./cerebro/ponte-mcp.js";
import { estadoPortao } from "./cerebro/portao.js";
import { ErroEdicao, lerConfigBot, lerTextoProcedimento, removerBot, removerProcedimento, salvarBot, salvarProcedimento } from "./bots/edicao.js";
import { ErroDocumento, extrairTexto } from "./documentos/ler.js";
import { carregarRoteiro, removerRoteiro } from "./execucao/roteiro.js";

export interface OpcoesServidor {
  porta: number;
  pastaBots: string;
  pastaWeb?: string;
  headless?: boolean;
  token?: string;
  pastaExecucoes?: string;
  /** Substitui os cérebros (testes usam um cérebro roteirizado). Recebe a ponte MCP. */
  cerebros?: Record<string, Cerebro>;
}

export interface ServidorAllAuto {
  app: FastifyInstance;
  pool: PoolNavegador;
  execucoes: GerenciadorExecucoes;
  ponte: PonteMcp;
  token: string;
  url: string;
  fechar(): Promise<void>;
}

const NOME_COOKIE = "allauto_t";

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function lerCookie(req: FastifyRequest, nome: string): string | undefined {
  const bruto = req.headers.cookie ?? "";
  for (const parte of bruto.split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nome) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export async function criarServidor(op: OpcoesServidor): Promise<ServidorAllAuto> {
  const token = op.token ?? randomBytes(24).toString("hex");
  // Preenchidos após o listen (a porta real pode ser 0 → aleatória nos testes).
  const origensValidas = new Set<string>();
  const hostsValidos = new Set<string>();

  // logger desligado: URLs podem carregar o token de acesso.
  const app = Fastify({ logger: false, bodyLimit: 1_000_000, forceCloseConnections: true });
  const pool = new PoolNavegador({ headless: op.headless ?? true });
  let portaReal = op.porta;
  const ponte = new PonteMcp(() => `http://127.0.0.1:${portaReal}`);
  const execucoes = new GerenciadorExecucoes(
    pool,
    op.cerebros ?? { claude: cerebroClaude(), codex: cerebroCodex(ponte) },
    op.pastaExecucoes,
    op.pastaBots,
  );

  const autenticado = (req: FastifyRequest) => {
    const c = lerCookie(req, NOME_COOKIE);
    return !!c && iguais(c, token);
  };

  app.addHook("onRequest", async (req, rep) => {
    const ehWs = req.url.startsWith("/ws");
    const recusar = (codigo: number, msg: string) => {
      rep.code(codigo).header("connection", "close").send({ erro: msg });
      // Sockets de upgrade recusados não são rastreados pelo servidor: fecha na mão.
      if (ehWs) setImmediate(() => req.raw.socket?.destroy());
      return rep;
    };
    // Proteção contra DNS rebinding: só aceita o Host local exato.
    if (!hostsValidos.has(String(req.headers.host))) return recusar(421, "host inválido");
    if (req.url.startsWith("/entrar")) return;
    // Ponte MCP (Codex): sem navegador envolvido → sem Origin; exige o token da execução.
    if (req.url.startsWith("/mcp/")) {
      if (req.headers.origin) return recusar(403, "origem não permitida");
      const id = req.url.slice(5).split(/[/?]/)[0];
      if (!ponte.autorizado(id, req.headers.authorization)) return recusar(401, "token MCP inválido");
      return;
    }
    const origem = req.headers.origin;
    if (origem && !origensValidas.has(origem)) return recusar(403, "origem inválida");
    if (!origem && (ehWs || req.method !== "GET")) return recusar(403, "origem ausente");
    if (req.url.startsWith("/api") || ehWs) {
      if (!autenticado(req)) return recusar(401, "não autenticado");
    }
  });

  app.get("/entrar", async (req, rep) => {
    const t = (req.query as Record<string, string>).t ?? "";
    if (!iguais(t, token)) return rep.code(401).type("text/plain; charset=utf-8").send("Token inválido. Use o link exibido no terminal.");
    rep.header("Set-Cookie", `${NOME_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
    rep.header("Referrer-Policy", "no-referrer");
    return rep.redirect("/");
  });

  const carregarBots = () => listarBots(op.pastaBots);
  const acharBot = async (id: string): Promise<Bot | undefined> => (await carregarBots()).find((b) => b.id === id);

  app.get("/api/saude", async () => ({ ok: true }));
  app.get("/api/cerebros", async () => {
    const p = estadoPortao();
    return { claude: { disponivel: true }, codex: { disponivel: p.liberado, motivo: p.motivo, versao: p.resultado?.versao, em: p.resultado?.em } };
  });
  app.all("/mcp/:id", async (req, rep) => {
    rep.hijack();
    await ponte.tratar((req.params as { id: string }).id, req.raw, rep.raw, req.body);
  });

  app.get("/api/bots", async () => {
    const bots = await carregarBots();
    const sessoes = new Map(pool.resumos().map((s) => [s.botId, s]));
    return bots.map((b) => ({
      id: b.id,
      nome: b.nome,
      cerebro: b.cerebro,
      urls: Object.keys(b.urls),
      sessao: sessoes.get(b.id) ?? null,
    }));
  });

  app.post("/api/bots/:id/abrir", async (req, rep) => {
    const bot = await acharBot((req.params as { id: string }).id);
    if (!bot) return rep.code(404).send({ erro: "bot não encontrado" });
    const s = await pool.abrir(bot);
    return s.resumo();
  });

  app.post("/api/bots/:id/encerrar", async (req) => {
    await pool.encerrar((req.params as { id: string }).id);
    return { ok: true };
  });

  app.post("/api/bots/:id/ir", async (req, rep) => {
    const { id } = req.params as { id: string };
    const nome = String((req.body as { url?: string })?.url ?? "");
    const s = pool.sessao(id);
    if (!s) return rep.code(409).send({ erro: "sessão não aberta" });
    const destino = s.bot.urls[nome];
    if (!destino) return rep.code(400).send({ erro: "url desconhecida" });
    s.ultimoUso = Date.now();
    await s.pagina.goto(destino, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    return s.resumo();
  });

  app.get("/api/bots/:id/procedimentos", async (req) => {
    const id = (req.params as { id: string }).id;
    const lista = await listarProcedimentos(op.pastaBots, id);
    return Promise.all(
      lista.map(async (p) => {
        const r = await carregarRoteiro(op.pastaBots, id, p.nome);
        return { nome: p.nome, titulo: p.titulo, roteiro: r ? { passos: r.passos.length, campos: r.campos, criadoEm: r.criadoEm } : null };
      }),
    );
  });
  app.delete("/api/bots/:id/roteiros/:nome", async (req) => {
    const { id, nome } = req.params as { id: string; nome: string };
    await removerRoteiro(op.pastaBots, id, nome);
    return { ok: true };
  });

  const EsquemaNova = z.object({
    botId: z.string(),
    procedimento: z.string(),
    documento: z.object({ nome: z.string().max(200), texto: z.string().max(500_000) }).optional(),
  });
  app.post("/api/execucoes", async (req, rep) => {
    const corpo = EsquemaNova.safeParse(req.body);
    if (!corpo.success) return rep.code(400).send({ erro: "dados inválidos" });
    const bot = await acharBot(corpo.data.botId);
    if (!bot) return rep.code(404).send({ erro: "bot não encontrado" });
    const proc = await lerProcedimento(op.pastaBots, bot.id, corpo.data.procedimento);
    if (!proc) return rep.code(404).send({ erro: "procedimento não encontrado" });
    try {
      const ex = await execucoes.iniciar(bot, { nome: proc.nome, texto: proc.texto }, corpo.data.documento);
      return ex.resumo();
    } catch (e) {
      return rep.code(409).send({ erro: (e as Error).message });
    }
  });

  app.get("/api/execucoes", async () => execucoes.lista());
  app.get("/api/execucoes/:id", async (req, rep) => {
    const ex = execucoes.obter((req.params as { id: string }).id);
    if (!ex) return rep.code(404).send({ erro: "execução não encontrada" });
    return { ...ex.resumo(), linhaDoTempo: ex.passos };
  });

  const EsquemaResposta = z.object({
    aprovado: z.boolean(),
    texto: z.string().max(5000).optional(),
    plano: z.array(z.object({ titulo: z.string(), campos: z.record(z.string(), z.string()) })).optional(),
  });
  app.post("/api/execucoes/:id/:acao", async (req, rep) => {
    const { id, acao } = req.params as { id: string; acao: string };
    const ex = execucoes.obter(id);
    if (!ex) return rep.code(404).send({ erro: "execução não encontrada" });
    if (acao === "pausar") ex.pausar();
    else if (acao === "retomar") ex.retomar();
    else if (acao === "parar") ex.cancelar();
    else if (acao === "salvar-roteiro") {
      try {
        await execucoes.salvarRoteiroProposto(id);
      } catch (e) {
        return rep.code(409).send({ erro: (e as Error).message });
      }
    }
    else if (acao === "responder") {
      const r = EsquemaResposta.safeParse(req.body);
      if (!r.success) return rep.code(400).send({ erro: "resposta inválida" });
      if (!ex.responder(r.data)) return rep.code(409).send({ erro: "não há pendência" });
    } else return rep.code(404).send({ erro: "ação desconhecida" });
    return ex.resumo();
  });

  // ---- Configuração pela tela (bots e procedimentos) ----
  const tratarEdicao = async (rep: import("fastify").FastifyReply, f: () => Promise<unknown>) => {
    try {
      return (await f()) ?? { ok: true };
    } catch (e) {
      if (e instanceof ErroEdicao) return rep.code(400).send({ erro: e.message });
      throw e;
    }
  };
  const parametros = (req: FastifyRequest) => req.params as { id: string; nome: string };

  app.get("/api/bots/:id/config", async (req, rep) => tratarEdicao(rep, () => lerConfigBot(op.pastaBots, parametros(req).id)));
  app.post("/api/bots", async (req, rep) => {
    const { id, config } = (req.body ?? {}) as { id?: string; config?: unknown };
    return tratarEdicao(rep, () => salvarBot(op.pastaBots, String(id ?? ""), config, true));
  });
  app.put("/api/bots/:id", async (req, rep) => {
    const { id } = parametros(req);
    if (execucoes.ativaDoBot(id)) return rep.code(409).send({ erro: "Há uma tarefa em andamento neste bot. Pare-a antes de mudar a configuração." });
    return tratarEdicao(rep, async () => {
      await salvarBot(op.pastaBots, id, (req.body as { config?: unknown })?.config, false);
      await pool.encerrar(id); // nova configuração (domínios, login) vale numa sessão nova
    });
  });
  app.delete("/api/bots/:id", async (req, rep) => {
    const { id } = parametros(req);
    if (execucoes.ativaDoBot(id)) return rep.code(409).send({ erro: "Há uma tarefa em andamento neste bot." });
    return tratarEdicao(rep, async () => {
      await pool.encerrar(id);
      await removerBot(op.pastaBots, id);
    });
  });
  app.get("/api/bots/:id/procedimentos/:nome", async (req, rep) =>
    tratarEdicao(rep, async () => ({ texto: await lerTextoProcedimento(op.pastaBots, parametros(req).id, parametros(req).nome) })),
  );
  app.put("/api/bots/:id/procedimentos/:nome", async (req, rep) =>
    tratarEdicao(rep, () => salvarProcedimento(op.pastaBots, parametros(req).id, parametros(req).nome, String((req.body as { texto?: string })?.texto ?? ""))),
  );
  app.delete("/api/bots/:id/procedimentos/:nome", async (req, rep) =>
    tratarEdicao(rep, () => removerProcedimento(op.pastaBots, parametros(req).id, parametros(req).nome)),
  );

  // ---- Documentos: extração local de texto (Word, PDF, Excel, texto) ----
  app.post("/api/documentos/extrair", { bodyLimit: 15 * 1024 * 1024 }, async (req, rep) => {
    const { nome, base64 } = (req.body ?? {}) as { nome?: string; base64?: string };
    if (!nome || !base64) return rep.code(400).send({ erro: "Envie nome e conteúdo do arquivo." });
    try {
      const r = await extrairTexto(String(nome).slice(0, 200), Buffer.from(base64, "base64"));
      return { nome, ...r, caracteres: r.texto.length };
    } catch (e) {
      if (e instanceof ErroDocumento) return rep.code(400).send({ erro: e.message });
      return rep.code(400).send({ erro: "Não foi possível ler o documento." });
    }
  });

  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  const clientes = new Set<{ ws: WebSocket; botId?: string }>();
  const enviar = (ws: WebSocket, msg: unknown) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const transmitir = (msg: unknown, botId?: string) => {
    for (const c of clientes) if (!botId || c.botId === botId) enviar(c.ws, msg);
  };

  pool.on("quadro", (q: Quadro) => {
    for (const c of clientes) {
      if (c.botId !== q.botId || c.ws.readyState !== c.ws.OPEN) continue;
      if (c.ws.bufferedAmount > 2_000_000) continue; // cliente lento: descarta quadro
      c.ws.send(q.jpeg, { binary: true });
    }
  });
  pool.on("sessao", () => transmitir({ t: "sessoes", lista: pool.resumos() }));
  pool.on("estado", (e) => transmitir({ t: "estado", ...e }));
  pool.on("aviso", (e) => transmitir({ t: "aviso", ...e }, e.botId));
  execucoes.on("execucao", (r) => transmitir({ t: "execucao", execucao: r }));
  execucoes.on("passo", (p) => transmitir({ t: "passo", ...p }));
  execucoes.on("precisa_usuario", (p) => transmitir({ t: "precisa_usuario", ...p }));

  app.get("/ws", { websocket: true }, (ws: WebSocket) => {
    const cliente: { ws: WebSocket; botId?: string } = { ws };
    let fila: Promise<unknown> = Promise.resolve();
    clientes.add(cliente);
    enviar(ws, { t: "sessoes", lista: pool.resumos() });
    enviar(ws, { t: "execucoes", lista: execucoes.lista() });
    ws.on("close", () => clientes.delete(cliente));
    ws.on("message", async (dados, binario) => {
      if (binario) return;
      let msg: { t?: string; botId?: string; e?: unknown };
      try {
        msg = JSON.parse(String(dados));
      } catch {
        return;
      }
      if (msg.t === "assinar" && typeof msg.botId === "string") {
        cliente.botId = msg.botId;
        const q = pool.sessao(msg.botId)?.quadroAtual();
        if (q) ws.send(q.jpeg, { binary: true });
        return;
      }
      if (msg.t === "entrada" && cliente.botId) {
        const s = pool.sessao(cliente.botId);
        const entrada = EsquemaEntrada.safeParse(msg.e);
        // Fila: cliques e teclas precisam ser aplicados na ordem em que foram feitos.
        if (s && entrada.success) fila = fila.then(() => aplicarEntrada(s, entrada.data)).catch(() => undefined);
      }
    });
  });

  const pastaWeb = op.pastaWeb;
  if (pastaWeb && existsSync(path.join(pastaWeb, "index.html"))) {
    await app.register(fastifyStatic, { root: pastaWeb, prefix: "/" });
    app.setNotFoundHandler((req, rep) => {
      if (req.method === "GET" && !req.url.startsWith("/api")) return rep.sendFile("index.html");
      return rep.code(404).send({ erro: "não encontrado" });
    });
  }

  await app.listen({ host: "127.0.0.1", port: op.porta });
  const porta = (app.server.address() as { port: number }).port;
  portaReal = porta;
  for (const h of [`127.0.0.1:${porta}`, `localhost:${porta}`]) {
    hostsValidos.add(h);
    origensValidas.add(`http://${h}`);
  }

  return {
    app,
    pool,
    execucoes,
    ponte,
    token,
    url: `http://127.0.0.1:${porta}/entrar?t=${token}`,
    async fechar() {
      for (const c of clientes) c.ws.terminate();
      await execucoes.fechar();
      await pool.fechar();
      await app.close();
    },
  };
}
