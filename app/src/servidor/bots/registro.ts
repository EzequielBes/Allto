import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { z } from "zod";

/** Configuração de um bot (bots/<id>/bot.yaml). Nunca contém credenciais. */
export const EsquemaBot = z.object({
  nome: z.string().min(1),
  cerebro: z.enum(["claude", "codex"]).default("claude"),
  url_login: z.string().url().optional(),
  padroes_login: z.array(z.string()).default([]),
  /** Hosts permitidos para navegação principal. Aceita curinga: *.atlassian.net */
  dominios: z.array(z.string()).default([]),
  urls: z.record(z.string(), z.string().url()).refine((u) => "inicio" in u, "urls.inicio é obrigatório"),
  sessao_horas: z.number().positive().max(24).default(8),
  supervisao: z.enum(["plano", "cada_gravacao"]).default("plano"),
});

export type Bot = z.infer<typeof EsquemaBot> & { id: string };

const CAMPOS_PROIBIDOS = /^(senha|password|passwd|pwd|token|cookie|segredo|secret|usuario_login|email_login)$/i;

function verificarSemCredenciais(obj: unknown, caminho = ""): void {
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (CAMPOS_PROIBIDOS.test(k)) {
        throw new Error(`bot.yaml não pode conter o campo "${caminho}${k}" (credenciais nunca são guardadas)`);
      }
      verificarSemCredenciais(v, `${caminho}${k}.`);
    }
  }
}

export function lerBot(id: string, textoYaml: string): Bot {
  const bruto = YAML.parse(textoYaml) ?? {};
  verificarSemCredenciais(bruto);
  const bot = EsquemaBot.parse(bruto);
  return { ...bot, id };
}

export async function listarBots(pastaBots: string): Promise<Bot[]> {
  if (!existsSync(pastaBots)) return [];
  const entradas = await readdir(pastaBots, { withFileTypes: true });
  const bots: Bot[] = [];
  for (const e of entradas) {
    if (!e.isDirectory() || e.name.startsWith("_")) continue;
    const arq = path.join(pastaBots, e.name, "bot.yaml");
    if (!existsSync(arq)) continue;
    bots.push(lerBot(e.name, await readFile(arq, "utf8")));
  }
  return bots.sort((a, b) => a.nome.localeCompare(b.nome));
}
