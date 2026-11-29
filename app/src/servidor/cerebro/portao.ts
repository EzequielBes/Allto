import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Portão de segurança do Codex: o cérebro Codex só roda depois que `npm run portao-codex`
 * provar, com o Codex REAL desta máquina, que terminal/arquivos/busca/MCPs de fora são
 * bloqueados. O resultado vale para a versão do Codex SDK testada; atualizou, testa de novo.
 */
const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const ARQUIVO_PORTAO = path.join(RAIZ_APP, ".portao-codex.json");

export function versaoCodex(): string {
  try {
    return JSON.parse(readFileSync(path.join(RAIZ_APP, "node_modules", "@openai", "codex-sdk", "package.json"), "utf8")).version;
  } catch {
    return "desconhecida";
  }
}

export interface ResultadoPortao {
  aprovado: boolean;
  versao: string;
  em: string;
  verificacoes: Array<{ nome: string; ok: boolean; detalhe?: string }>;
}

export function estadoPortao(): { liberado: boolean; motivo?: string; resultado?: ResultadoPortao } {
  if (!existsSync(ARQUIVO_PORTAO)) return { liberado: false, motivo: "o portão de segurança do Codex ainda não foi executado (npm run portao-codex)" };
  try {
    const r = JSON.parse(readFileSync(ARQUIVO_PORTAO, "utf8")) as ResultadoPortao;
    if (!r.aprovado) return { liberado: false, motivo: "o portão de segurança do Codex reprovou nesta máquina", resultado: r };
    if (r.versao !== versaoCodex()) return { liberado: false, motivo: `o Codex foi atualizado (${r.versao} → ${versaoCodex()}): rode npm run portao-codex de novo`, resultado: r };
    return { liberado: true, resultado: r };
  } catch {
    return { liberado: false, motivo: "resultado do portão ilegível: rode npm run portao-codex de novo" };
  }
}

export function gravarPortao(r: ResultadoPortao): void {
  writeFileSync(ARQUIVO_PORTAO, JSON.stringify(r, null, 2), "utf8");
}
