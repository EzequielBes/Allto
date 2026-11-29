import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

export interface Procedimento {
  nome: string;
  titulo: string;
  texto: string;
}

const NOME_VALIDO = /^[a-z0-9][a-z0-9-_]{0,80}$/i;

function titulo(texto: string, nome: string): string {
  const semFrontmatter = texto.replace(/^---[\s\S]*?---\s*/, "");
  return /^#\s+(.+)$/m.exec(semFrontmatter)?.[1]?.trim() ?? nome;
}

export async function listarProcedimentos(pastaBots: string, botId: string): Promise<Procedimento[]> {
  if (!NOME_VALIDO.test(botId)) return [];
  const pasta = path.join(pastaBots, botId, "procedimentos");
  if (!existsSync(pasta)) return [];
  const lista: Procedimento[] = [];
  for (const arq of await readdir(pasta)) {
    if (!arq.endsWith(".md")) continue;
    const nome = arq.slice(0, -3);
    const texto = await readFile(path.join(pasta, arq), "utf8");
    lista.push({ nome, titulo: titulo(texto, nome), texto });
  }
  return lista.sort((a, b) => a.titulo.localeCompare(b.titulo));
}

export async function lerProcedimento(pastaBots: string, botId: string, nome: string): Promise<Procedimento | undefined> {
  if (!NOME_VALIDO.test(botId) || !NOME_VALIDO.test(nome)) return undefined;
  return (await listarProcedimentos(pastaBots, botId)).find((p) => p.nome === nome);
}
