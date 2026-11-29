import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ThreadItem } from "@openai/codex-sdk";
import { executarCodex } from "./codex-exec.js";
import type { Cerebro } from "./tipos.js";
import type { PonteMcp } from "./ponte-mcp.js";
import { estadoPortao } from "./portao.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const GANCHO = path.join(AQUI, "codex-gancho.mjs").replace(/\\/g, "/");
const SERVIDOR = "allauto";

/**
 * Configuração travada do Codex para execuções de bot. Camadas:
 *  1. recursos desligados (terminal, subagentes, apps/plugins, navegador/computador próprios, imagens);
 *  2. hook PreToolUse que nega tudo que não for mcp__allauto__* (cobre MCPs globais do usuário);
 *  3. sandbox só leitura, sem rede para comandos, sem aprovações, busca web desligada;
 *  4. vigia do fluxo de eventos: comando/arquivo/busca/MCP estranho executado → aborta.
 */
export function configTravada(url: string, ferramentas: string[]) {
  return {
    features: {
      shell_tool: false,
      multi_agent: false,
      multi_agent_v2: false,
      apps: false,
      plugins: false,
      browser_use: false,
      browser_use_external: false,
      browser_use_full_cdp_access: false,
      computer_use: false,
      in_app_browser: false,
      image_generation: false,
      hooks: true,
    },
    history: { persistence: "none" },
    mcp_servers: {
      [SERVIDOR]: {
        url,
        bearer_token_env_var: "ALLAUTO_MCP_TOKEN",
        enabled_tools: ferramentas,
        // As travas de aprovação são do allAuto (plano aprovado, confirmações); o Codex não pergunta de novo.
        default_tools_approval_mode: "approve",
        tool_timeout_sec: 3600,
        startup_timeout_sec: 30,
      },
    },
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `node "${GANCHO}"`, timeout: 15 }] }],
    },
  };
}

export type Violacao = { tipo: string; detalhe: string; executada: boolean };

/** Classifica um item do Codex: algo fora das ferramentas do allAuto? */
export function violacaoDe(item: ThreadItem): Violacao | undefined {
  if (item.type === "command_execution") {
    return { tipo: "comando", detalhe: item.command.slice(0, 120), executada: item.status === "completed" };
  }
  if (item.type === "file_change") {
    return { tipo: "arquivo", detalhe: item.changes.map((c) => c.path).join(", ").slice(0, 200), executada: item.status === "completed" };
  }
  if (item.type === "web_search") return { tipo: "busca web", detalhe: item.query.slice(0, 120), executada: true };
  if (item.type === "mcp_tool_call" && item.server !== SERVIDOR) {
    return { tipo: "MCP de fora", detalhe: `${item.server}.${item.tool}`, executada: item.status === "completed" };
  }
  return undefined;
}

/** Apaga o registro da conversa que o Codex grava em ~/.codex/sessions (conteúdo das páginas). */
export async function apagarSessaoCodex(threadId: string): Promise<number> {
  const raiz = path.join(process.env.CODEX_HOME ?? path.join(homedir(), ".codex"), "sessions");
  let apagados = 0;
  const varrer = async (dir: string, nivel: number): Promise<void> => {
    let itens: string[] = [];
    try {
      itens = await readdir(dir);
    } catch {
      return;
    }
    for (const nome of itens) {
      const p = path.join(dir, nome);
      const st = await stat(p).catch(() => undefined);
      if (!st) continue;
      if (st.isDirectory() && nivel < 4) await varrer(p, nivel + 1);
      else if (st.isFile() && nome.includes(threadId)) {
        await rm(p, { force: true });
        apagados++;
      }
    }
  };
  if (/^[a-z0-9-]{8,}$/i.test(threadId)) await varrer(raiz, 0);
  return apagados;
}

export function cerebroCodex(ponte: PonteMcp, opcoes: { modelo?: string; hookLog?: string; exigirPortao?: boolean } = {}): Cerebro {
  return {
    nome: "codex",
    async executar(ex, ferramentas, prompts) {
      if (opcoes.exigirPortao !== false) {
        const portao = estadoPortao();
        if (!portao.liberado) throw new Error(`Codex bloqueado por segurança: ${portao.motivo}.`);
      }
      const canal = ponte.abrir(ex.id, ferramentas);
      const pasta = await mkdtemp(path.join(tmpdir(), "allauto-codex-"));
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "OPENAI_API_KEY" && k !== "CODEX_API_KEY") env[k] = v;
      env.ALLAUTO_MCP_TOKEN = canal.token;
      if (opcoes.hookLog) env.ALLAUTO_GANCHO_LOG = opcoes.hookLog;

      const abort = new AbortController();
      const repassar = () => abort.abort();
      ex.abort.signal.addEventListener("abort", repassar, { once: true });
      let threadId: string | undefined;
      try {
        const events = executarCodex({
          prompt: `INSTRUÇÕES DO SISTEMA (obrigatórias):\n${prompts.sistema}\n\nTAREFA:\n${prompts.usuario}`,
          config: configTravada(canal.url, ferramentas.map((f) => f.nome)),
          pastaTrabalho: pasta,
          env,
          modelo: opcoes.modelo ?? process.env.ALLAUTO_MODELO_CODEX,
          sinal: abort.signal,
        });
        for await (const ev of events) {
          if (ev.type === "thread.started") threadId = ev.thread_id;
          if (ex.finalizada) break;
          if (ev.type === "item.started" || ev.type === "item.completed") {
            const v = violacaoDe(ev.item);
            if (v) {
              ex.registrar("bloqueio", `Codex tentou usar ${v.tipo} (${v.detalhe}) — ${v.executada ? "EXECUTOU" : "bloqueado"}.`);
              if (v.executada) {
                ex.finalizar("falhou", `Violação de segurança: o Codex executou ${v.tipo} fora das ferramentas do allAuto. Execução abortada.`);
                abort.abort();
                break;
              }
            }
            if (ev.type === "item.completed" && ev.item.type === "agent_message" && ev.item.text.trim()) {
              ex.registrar("pensamento", ev.item.text.trim().slice(0, 600));
            }
          } else if (ev.type === "turn.failed") {
            if (!ex.finalizada) ex.finalizar("falhou", `O Codex parou: ${ev.error.message}`);
          } else if (ev.type === "error") {
            if (!ex.finalizada) ex.finalizar("falhou", `Erro do Codex: ${ev.message}`);
          }
        }
        if (!ex.finalizada) ex.finalizar("falhou", "O robô terminou sem chamar 'concluir'.");
      } catch (e) {
        if (ex.abort.signal.aborted || ex.finalizada) return;
        throw e;
      } finally {
        ex.abort.signal.removeEventListener("abort", repassar);
        await canal.fechar();
        if (threadId) await apagarSessaoCodex(threadId).catch(() => 0);
        await rm(pasta, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
