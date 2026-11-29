import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { Bloqueio, type Ferramenta } from "../execucao/ferramentas.js";
import { ExecucaoCancelada } from "../execucao/execucao.js";

/**
 * Expõe as ferramentas de UMA execução como servidor MCP HTTP local (para cérebros que
 * rodam em outro processo, como o Codex). Cada execução tem URL e token próprios, só em
 * memória; ao fechar, tudo some. Só aceita conexões em 127.0.0.1 (o servidor do app).
 */
interface Canal {
  token: Buffer;
  ferramentas: Ferramenta[];
  transportes: Map<string, StreamableHTTPServerTransport>;
}

export class PonteMcp {
  private readonly canais = new Map<string, Canal>();

  constructor(private readonly urlBase: () => string) {}

  abrir(id: string, ferramentas: Ferramenta[]): { url: string; token: string; fechar: () => Promise<void> } {
    const token = randomBytes(32).toString("hex");
    this.canais.set(id, { token: Buffer.from(token), ferramentas, transportes: new Map() });
    return {
      url: `${this.urlBase()}/mcp/${id}`,
      token,
      fechar: () => this.fechar(id),
    };
  }

  async fechar(id: string): Promise<void> {
    const canal = this.canais.get(id);
    this.canais.delete(id);
    for (const t of canal?.transportes.values() ?? []) await t.close().catch(() => undefined);
  }

  /** true se o pedido é deste canal e o token confere. */
  autorizado(id: string, cabecalho: string | undefined): boolean {
    const canal = this.canais.get(id);
    const m = /^Bearer (.+)$/.exec(cabecalho ?? "");
    if (!canal || !m) return false;
    const recebido = Buffer.from(m[1]);
    return recebido.length === canal.token.length && timingSafeEqual(recebido, canal.token);
  }

  private criarServidor(canal: Canal): McpServer {
    const servidor = new McpServer({ name: "allauto", version: "1.0.0" });
    for (const f of canal.ferramentas) {
      servidor.registerTool(
        f.nome,
        { description: f.descricao, inputSchema: f.esquema, annotations: { readOnlyHint: !!f.leitura, destructiveHint: !f.leitura } },
        async (args: unknown) => {
          try {
            return { content: [{ type: "text" as const, text: await f.executar(args) }] };
          } catch (e) {
            const msg =
              e instanceof Bloqueio ? e.message : e instanceof ExecucaoCancelada ? "Execução cancelada pelo usuário. Pare." : `Falhou: ${(e as Error).message?.split("\n")[0] ?? e}`;
            return { content: [{ type: "text" as const, text: msg }], isError: true };
          }
        },
      );
    }
    return servidor;
  }

  /** Trata POST/GET/DELETE em /mcp/:id (já autenticado). */
  async tratar(id: string, req: IncomingMessage, res: ServerResponse, corpo: unknown): Promise<void> {
    const canal = this.canais.get(id);
    if (!canal) {
      res.writeHead(404).end();
      return;
    }
    const sessao = req.headers["mcp-session-id"];
    let transporte = typeof sessao === "string" ? canal.transportes.get(sessao) : undefined;
    if (!transporte) {
      if (req.method !== "POST" || !isInitializeRequest(corpo)) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "sessão MCP inválida" }, id: null }));
        return;
      }
      const novo = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          canal.transportes.set(sid, novo);
        },
      });
      novo.onclose = () => {
        if (novo.sessionId) canal.transportes.delete(novo.sessionId);
      };
      await this.criarServidor(canal).connect(novo);
      transporte = novo;
    }
    await transporte.handleRequest(req, res, corpo);
  }
}
