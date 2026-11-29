import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { lerBot } from "./registro.js";

/** Nomes de pasta/arquivo aceitos: evita caminhos para fora de bots/. */
export const NOME_VALIDO = /^[a-z0-9][a-z0-9-]{0,60}$/;
const LIMITE_PROCEDIMENTO = 200_000;

/** Padrões de credencial escrita em texto (procedimentos nunca podem conter). */
const CREDENCIAL_EM_TEXTO = /(senha|password|passwd|pwd|token|api[_ -]?key|segredo|secret)\s*(do\s+\w+\s*)?[:=]\s*\S+/i;

export class ErroEdicao extends Error {}

function validarNome(nome: string, oQue: string): void {
  if (!NOME_VALIDO.test(nome)) {
    throw new ErroEdicao(`${oQue} inválido: use letras minúsculas, números e hífen (ex.: jira-suporte).`);
  }
}

const pastaBot = (pastaBots: string, id: string) => path.join(pastaBots, id);

export async function lerConfigBot(pastaBots: string, id: string): Promise<Record<string, unknown>> {
  validarNome(id, "Identificador do bot");
  const arq = path.join(pastaBot(pastaBots, id), "bot.yaml");
  if (!existsSync(arq)) throw new ErroEdicao("Bot não encontrado.");
  return YAML.parse(await readFile(arq, "utf8")) ?? {};
}

/** Valida (mesmas regras do carregamento, inclusive "sem credenciais") e grava bot.yaml. */
export async function salvarBot(pastaBots: string, id: string, config: unknown, criar: boolean): Promise<void> {
  validarNome(id, "Identificador do bot");
  const pasta = pastaBot(pastaBots, id);
  const arq = path.join(pasta, "bot.yaml");
  if (criar && existsSync(pasta)) throw new ErroEdicao("Já existe um bot com esse identificador.");
  if (!criar && !existsSync(arq)) throw new ErroEdicao("Bot não encontrado.");
  const texto = `# Configuração do bot (editada pela tela do allAuto). Nunca contém credenciais.\n${YAML.stringify(config)}`;
  try {
    lerBot(id, texto);
  } catch (e) {
    const zod = e as { issues?: Array<{ path: (string | number)[]; message: string }> };
    if (zod.issues) throw new ErroEdicao(zod.issues.map((i) => `${i.path.join(".") || "bot"}: ${i.message}`).join("; "));
    throw new ErroEdicao((e as Error).message);
  }
  await mkdir(path.join(pasta, "procedimentos"), { recursive: true });
  await writeFile(arq, texto, "utf8");
}

/** Remove indo para bots/_lixeira (reversível; pastas com "_" não são carregadas). */
async function paraLixeira(pastaBots: string, origem: string, nome: string): Promise<void> {
  const lixeira = path.join(pastaBots, "_lixeira");
  await mkdir(lixeira, { recursive: true });
  const carimbo = new Date().toISOString().replace(/[:.]/g, "-");
  await rename(origem, path.join(lixeira, `${carimbo}-${nome}`));
}

export async function removerBot(pastaBots: string, id: string): Promise<void> {
  validarNome(id, "Identificador do bot");
  const pasta = pastaBot(pastaBots, id);
  if (!existsSync(pasta)) throw new ErroEdicao("Bot não encontrado.");
  await paraLixeira(pastaBots, pasta, id);
}

export async function lerTextoProcedimento(pastaBots: string, id: string, nome: string): Promise<string> {
  validarNome(id, "Identificador do bot");
  validarNome(nome, "Nome do procedimento");
  const arq = path.join(pastaBot(pastaBots, id), "procedimentos", `${nome}.md`);
  if (!existsSync(arq)) throw new ErroEdicao("Procedimento não encontrado.");
  return readFile(arq, "utf8");
}

export async function salvarProcedimento(pastaBots: string, id: string, nome: string, texto: string): Promise<void> {
  validarNome(id, "Identificador do bot");
  validarNome(nome, "Nome do procedimento");
  if (!existsSync(path.join(pastaBot(pastaBots, id), "bot.yaml"))) throw new ErroEdicao("Bot não encontrado.");
  if (!texto.trim()) throw new ErroEdicao("O procedimento está vazio.");
  if (texto.length > LIMITE_PROCEDIMENTO) throw new ErroEdicao("Procedimento grande demais.");
  if (CREDENCIAL_EM_TEXTO.test(texto)) {
    throw new ErroEdicao("O procedimento parece conter uma senha/credencial. Credenciais nunca ficam em procedimentos: o login é sempre feito por você.");
  }
  const pasta = path.join(pastaBot(pastaBots, id), "procedimentos");
  await mkdir(pasta, { recursive: true });
  await writeFile(path.join(pasta, `${nome}.md`), texto.replace(/\r\n/g, "\n"), "utf8");
}

export async function removerProcedimento(pastaBots: string, id: string, nome: string): Promise<void> {
  validarNome(id, "Identificador do bot");
  validarNome(nome, "Nome do procedimento");
  const arq = path.join(pastaBot(pastaBots, id), "procedimentos", `${nome}.md`);
  if (!existsSync(arq)) throw new ErroEdicao("Procedimento não encontrado.");
  await paraLixeira(pastaBots, arq, `${id}-${nome}.md`);
}
