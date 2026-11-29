import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import readline from "node:readline";
import type { ThreadEvent } from "@openai/codex-sdk";

/**
 * Executor mínimo do `codex exec` (o mesmo protocolo JSONL do @openai/codex-sdk), usando o
 * binário FIXADO em node_modules. Existe porque o SDK não permite passar
 * `--dangerously-bypass-hook-trust`, necessário para o Codex rodar o NOSSO hook de
 * segurança (hooks não gerenciados ficam "não confiáveis" e seriam ignorados em silêncio).
 */

const ALVOS: Record<string, { pacote: string; triplo: string }> = {
  "win32-x64": { pacote: "@openai/codex-win32-x64", triplo: "x86_64-pc-windows-msvc" },
  "win32-arm64": { pacote: "@openai/codex-win32-arm64", triplo: "aarch64-pc-windows-msvc" },
  "linux-x64": { pacote: "@openai/codex-linux-x64", triplo: "x86_64-unknown-linux-musl" },
  "linux-arm64": { pacote: "@openai/codex-linux-arm64", triplo: "aarch64-unknown-linux-musl" },
  "darwin-x64": { pacote: "@openai/codex-darwin-x64", triplo: "x86_64-apple-darwin" },
  "darwin-arm64": { pacote: "@openai/codex-darwin-arm64", triplo: "aarch64-apple-darwin" },
};

export function binarioCodex(): { exe: string; pastasPath: string[] } {
  const alvo = ALVOS[`${process.platform}-${process.arch}`];
  if (!alvo) throw new Error(`Plataforma não suportada pelo Codex: ${process.platform}-${process.arch}`);
  const req = createRequire(import.meta.url);
  const pacoteCodex = req.resolve("@openai/codex/package.json");
  const raizPlataforma = path.join(path.dirname(createRequire(pacoteCodex).resolve(`${alvo.pacote}/package.json`)), "vendor", alvo.triplo);
  const exe = path.join(raizPlataforma, "bin", process.platform === "win32" ? "codex.exe" : "codex");
  if (!existsSync(exe)) throw new Error("Binário do Codex não encontrado em node_modules (instale as dependências opcionais).");
  const extra = path.join(raizPlataforma, "codex-path");
  return { exe, pastasPath: existsSync(extra) ? [extra] : [] };
}

/** Valor TOML (para `--config chave=valor`). */
export function toml(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v); // string básica TOML (aspas e barras escapadas)
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(toml).join(", ")}]`;
  if (v && typeof v === "object") {
    return `{ ${Object.entries(v as Record<string, unknown>)
      .map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${toml(x)}`)
      .join(", ")} }`;
  }
  throw new Error(`valor de configuração inválido: ${String(v)}`);
}

/** Achata um objeto em `chave.aninhada=valor` (arrays e objetos dentro de arrays viram TOML inline). */
export function paraOverrides(obj: Record<string, unknown>, prefixo = ""): string[] {
  const saida: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const chave = prefixo ? `${prefixo}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) saida.push(...paraOverrides(v as Record<string, unknown>, chave));
    else saida.push(`${chave}=${toml(v)}`);
  }
  return saida;
}

export interface OpcoesExec {
  prompt: string;
  config: Record<string, unknown>;
  pastaTrabalho: string;
  env: Record<string, string>;
  modelo?: string;
  sinal?: AbortSignal;
}

export async function* executarCodex(op: OpcoesExec): AsyncGenerator<ThreadEvent> {
  const { exe, pastasPath } = binarioCodex();
  const args = [
    "exec",
    "--experimental-json",
    "--dangerously-bypass-hook-trust", // confia só nesta execução; o único hook configurado aqui é o nosso
    ...paraOverrides(op.config).flatMap((o) => ["--config", o]),
    ...(op.modelo ? ["--model", op.modelo] : []),
    "--sandbox",
    "read-only",
    "--cd",
    op.pastaTrabalho,
    "--skip-git-repo-check",
    "--config",
    'web_search="disabled"',
    "--config",
    'approval_policy="never"',
  ];
  const env: Record<string, string> = { ...op.env, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "codex_sdk_ts" };
  if (pastasPath.length) {
    const chave = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    env[chave] = [...pastasPath, env[chave] ?? ""].join(path.delimiter);
  }
  const filho = spawn(exe, args, { env, signal: op.sinal, windowsHide: true });
  let erroSpawn: Error | null = null;
  filho.once("error", (e) => (erroSpawn = e));
  const erros: Buffer[] = [];
  filho.stderr?.on("data", (d: Buffer) => erros.push(d));
  const saida = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((ok) => filho.once("exit", (code, signal) => ok({ code, signal })));
  filho.stdin!.write(op.prompt);
  filho.stdin!.end();
  const linhas = readline.createInterface({ input: filho.stdout!, crlfDelay: Infinity });
  try {
    for await (const linha of linhas) {
      if (!linha.trim()) continue;
      try {
        yield JSON.parse(linha) as ThreadEvent;
      } catch {
        /* linha não-JSON: ignora */
      }
    }
    if (erroSpawn) throw erroSpawn;
    const { code, signal } = await saida;
    if ((code !== 0 || signal) && !op.sinal?.aborted) {
      throw new Error(`Codex encerrou com ${signal ?? `código ${code}`}: ${Buffer.concat(erros).toString("utf8").slice(-600)}`);
    }
  } finally {
    linhas.close();
    if (!filho.killed) filho.kill();
  }
}
