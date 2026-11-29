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

export interface OpcoesServidor {
  porta: number;
  pastaBots: string;
  pastaWeb?: string;
  headless?: boolean;
  token?: string;
}

export interface ServidorAllAuto {
  app: FastifyInstance;
  pool: PoolNavegador;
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

  app.get("/ws", { websocket: true }, (ws: WebSocket) => {
    const cliente: { ws: WebSocket; botId?: string } = { ws };
    let fila: Promise<unknown> = Promise.resolve();
    clientes.add(cliente);
    enviar(ws, { t: "sessoes", lista: pool.resumos() });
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
  for (const h of [`127.0.0.1:${porta}`, `localhost:${porta}`]) {
    hostsValidos.add(h);
    origensValidas.add(`http://${h}`);
  }

  return {
    app,
    pool,
    token,
    url: `http://127.0.0.1:${porta}/entrar?t=${token}`,
    async fechar() {
      for (const c of clientes) c.ws.terminate();
      await pool.fechar();
      await app.close();
    },
  };
}
