import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import type { Cerebro } from "./tipos.js";
import { Bloqueio } from "../execucao/ferramentas.js";
import { ExecucaoCancelada } from "../execucao/execucao.js";

const SERVIDOR = "allauto";
const MODELO_PADRAO = process.env.ALLAUTO_MODELO ?? "claude-sonnet-5-5";

/**
 * Cérebro Claude via Agent SDK, usando o login do Claude Code (assinatura).
 * Travado: sem ferramentas nativas (tools: []), sem configurações do disco
 * (settingSources: []), sem gravar a conversa (persistSession: false), só as
 * ferramentas do allAuto.
 */
export function cerebroClaude(opcoes: { modelo?: string } = {}): Cerebro {
  return {
    nome: "claude",
    async executar(ex, ferramentas, prompts) {
      const definicoes = ferramentas.map((f) =>
        tool(
          f.nome,
          f.descricao,
          f.esquema,
          async (args: unknown) => {
            try {
              const texto = await f.executar(args);
              if (process.env.ALLAUTO_DEPURAR === "1") {
                console.log(`   ↳ ${f.nome}(${JSON.stringify(args).slice(0, 120)}) → ${texto.replace(/\s+/g, " ").slice(0, 260)}`);
              }
              return { content: [{ type: "text" as const, text: texto }] };
            } catch (e) {
              if (e instanceof ExecucaoCancelada) throw e;
              const msg = e instanceof Bloqueio ? e.message : `Falhou: ${(e as Error).message?.split("\n")[0] ?? e}`;
              return { content: [{ type: "text" as const, text: msg }], isError: true };
            }
          },
          { annotations: { readOnlyHint: !!f.leitura, destructiveHint: !f.leitura, openWorldHint: true } },
        ),
      );
      const servidor = createSdkMcpServer({ name: SERVIDOR, version: "1.0.0", tools: definicoes, timeout: 3_600_000, alwaysLoad: true });

      // Pasta de trabalho vazia e temporária: nada do seu disco no contexto.
      const pasta = await mkdtemp(path.join(tmpdir(), "allauto-cerebro-"));
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "ANTHROPIC_API_KEY") env[k] = v;
      env.MCP_TOOL_TIMEOUT = "3600000";

      const abort = new AbortController();
      const repassar = () => abort.abort();
      ex.abort.signal.addEventListener("abort", repassar, { once: true });

      try {
        const conversa = query({
          prompt: prompts.usuario,
          options: {
            model: opcoes.modelo ?? MODELO_PADRAO,
            systemPrompt: prompts.sistema,
            tools: [],
            mcpServers: { [SERVIDOR]: servidor },
            allowedTools: ferramentas.map((f) => `mcp__${SERVIDOR}__${f.nome}`),
            permissionMode: "dontAsk",
            settingSources: [],
            persistSession: false,
            cwd: pasta,
            env,
            maxTurns: 300,
            abortController: abort,
          },
        });

        for await (const msg of conversa) {
          if (ex.finalizada) break;
          if (msg.type === "assistant") {
            for (const bloco of msg.message.content as Array<{ type: string; text?: string }>) {
              if (bloco.type === "text" && bloco.text?.trim()) ex.registrar("pensamento", bloco.text.trim().slice(0, 600));
            }
          } else if (msg.type === "result") {
            if (msg.subtype !== "success" && !ex.finalizada) {
              ex.finalizar("falhou", `O cérebro parou: ${msg.subtype}`);
            }
          }
        }
        if (!ex.finalizada) ex.finalizar("falhou", "O robô terminou sem chamar 'concluir'.");
      } catch (e) {
        if (ex.abort.signal.aborted) return;
        throw e;
      } finally {
        ex.abort.signal.removeEventListener("abort", repassar);
        await rm(pasta, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
