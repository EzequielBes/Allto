import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ItemPlano } from "./execucao.js";

/**
 * Roteiro: os passos de UM item do plano, gravados numa execução bem-sucedida,
 * com os valores ligados aos NOMES dos campos do plano. Repetido sem IA nas próximas
 * execuções (para cada item aprovado). Nunca guarda dados do documento: só ligações
 * ("campo Resumo") e constantes de interface (nome de botão, opção de lista).
 */

/** Ação crua gravada durante a execução (em memória; tem valores reais). */
export type AcaoGravada =
  | { acao: "navegar"; destino: string }
  | { acao: "clicar"; papel: string; nome: string; intencao: "navegar" | "gravar" }
  | { acao: "digitar"; papel: string; nome: string; texto: string; enviar: boolean }
  | { acao: "selecionar"; papel: string; nome: string; valores: string[] }
  | { acao: "tecla"; tecla: string };

const Valor = z.union([z.object({ campo: z.string() }), z.object({ literal: z.string() })]);
export type Valor = z.infer<typeof Valor>;

export const EsquemaPasso = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("navegar"), destino: z.string() }),
  z.object({ acao: z.literal("clicar"), papel: z.string(), nome: Valor, intencao: z.enum(["navegar", "gravar"]) }),
  z.object({ acao: z.literal("digitar"), papel: z.string(), nome: z.string(), valor: z.object({ campo: z.string() }), enviar: z.boolean() }),
  z.object({ acao: z.literal("selecionar"), papel: z.string(), nome: z.string(), valores: z.array(Valor) }),
  z.object({ acao: z.literal("tecla"), tecla: z.string() }),
]);
export type PassoRoteiro = z.infer<typeof EsquemaPasso>;

export const EsquemaRoteiro = z.object({
  versao: z.literal(1),
  procedimento: z.string(),
  criadoEm: z.string(),
  campos: z.array(z.string()),
  passos: z.array(EsquemaPasso).min(1),
  /** Regex do caminho da URL esperada depois do item (números viram \d+). */
  urlEsperada: z.string().optional(),
});
export type Roteiro = z.infer<typeof EsquemaRoteiro>;

/** Caminho da URL como padrão: /item/42 → ^/item/\d+$ */
export function padraoDeUrl(url: string): string | undefined {
  try {
    const caminho = new URL(url).pathname.replace(/\/$/, "") || "/";
    const partes = caminho.split("/").map((p) => (/^\d+$/.test(p) ? "\\d+" : /^[A-Z][A-Z0-9]+-\d+$/.test(p) ? "[A-Z][A-Z0-9]+-\\d+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    return `^${partes.join("/")}/?$`;
  } catch {
    return undefined;
  }
}

function camposComValor(item: ItemPlano, valor: string): string[] {
  return Object.entries(item.campos)
    .filter(([, v]) => v.trim() !== "" && v === valor)
    .map(([c]) => c);
}

/**
 * Extrai o roteiro do 1º item a partir das ações gravadas depois da aprovação.
 * Devolve undefined (com motivo) se não for seguro repetir.
 */
export function extrairRoteiro(
  procedimento: string,
  acoes: Array<AcaoGravada & { urlDepois?: string }>,
  plano: ItemPlano[],
  /** Onde o robô estava quando o plano foi aprovado (nome de URL do bot ou URL sem query). */
  inicio?: string,
): { roteiro?: Roteiro; motivo?: string } {
  if (!plano.length || !acoes.length) return { motivo: "nada gravado" };
  const primeiro = plano[0];
  // Ações pertencem ao item 1 até a primeira que usa um valor exclusivo de outro item.
  const doPrimeiro: Array<AcaoGravada & { urlDepois?: string }> = [];
  for (const a of acoes) {
    const valor = a.acao === "digitar" ? a.texto : a.acao === "clicar" ? a.nome : undefined;
    if (valor !== undefined && plano.length > 1) {
      const noPrimeiro = camposComValor(primeiro, valor).length > 0;
      const emOutro = plano.slice(1).some((it) => camposComValor(it, valor).length > 0);
      if (emOutro && !noPrimeiro) break;
    }
    doPrimeiro.push(a);
  }
  // O item termina no último clique de gravação: o que vem depois é do próximo item ou conferência.
  let fim = -1;
  doPrimeiro.forEach((a, i) => {
    if (a.acao === "clicar" && a.intencao === "gravar") fim = i;
  });
  // "Como chegar ao formulário" do 2º item: ações entre o fim do 1º e o primeiro uso de valor.
  const preambulo: AcaoGravada[] = [];
  if (plano.length > 1) {
    for (const a of acoes.slice(fim + 1)) {
      if (a.acao === "digitar" || a.acao === "selecionar") break;
      if (a.acao === "clicar" && (a.intencao === "gravar" || plano.some((it) => camposComValor(it, a.nome).length))) break;
      preambulo.push(a);
    }
  }
  doPrimeiro.splice(fim + 1);
  // Se o 1º item começou com o formulário já aberto (a IA abriu durante o estudo), o roteiro
  // precisa saber chegar lá: usa o caminho do 2º item ou a página do momento da aprovação.
  if (doPrimeiro[0]?.acao !== "navegar") {
    if (preambulo.length) doPrimeiro.unshift(...preambulo);
    else if (inicio) doPrimeiro.unshift({ acao: "navegar", destino: inicio });
    else return { motivo: "não sei como chegar ao formulário do item (comece por uma navegação)" };
  }
  const passos: PassoRoteiro[] = [];
  const campos = new Set<string>();
  for (const a of doPrimeiro) {
    if (a.acao === "navegar" || a.acao === "tecla") {
      passos.push(a.acao === "navegar" ? { acao: "navegar", destino: a.destino } : { acao: "tecla", tecla: a.tecla });
    } else if (a.acao === "digitar") {
      const c = camposComValor(primeiro, a.texto);
      if (c.length !== 1) return { motivo: `o texto digitado em "${a.nome}" não corresponde a exatamente um campo do plano` };
      campos.add(c[0]);
      passos.push({ acao: "digitar", papel: a.papel, nome: a.nome, valor: { campo: c[0] }, enviar: a.enviar });
    } else if (a.acao === "clicar") {
      const c = camposComValor(primeiro, a.nome);
      if (c.length === 1) campos.add(c[0]);
      passos.push({ acao: "clicar", papel: a.papel, nome: c.length === 1 ? { campo: c[0] } : { literal: a.nome }, intencao: a.intencao });
    } else if (a.acao === "selecionar") {
      const valores: Valor[] = a.valores.map((v) => {
        const c = camposComValor(primeiro, v);
        if (c.length === 1) {
          campos.add(c[0]);
          return { campo: c[0] };
        }
        return { literal: v };
      });
      passos.push({ acao: "selecionar", papel: a.papel, nome: a.nome, valores });
    }
  }
  const gravacoes = doPrimeiro.filter((a) => a.acao === "clicar" && a.intencao === "gravar");
  if (!gravacoes.length) return { motivo: "nenhum clique de gravação no primeiro item" };
  if (!campos.size) return { motivo: "nenhum campo do plano foi usado" };
  const ultimaGravacao = gravacoes[gravacoes.length - 1];
  return {
    roteiro: {
      versao: 1,
      procedimento,
      criadoEm: new Date().toISOString(),
      campos: [...campos],
      passos,
      urlEsperada: ultimaGravacao.urlDepois ? padraoDeUrl(ultimaGravacao.urlDepois) : undefined,
    },
  };
}

/** O plano aprovado tem todos os campos de que o roteiro precisa? */
export function compativel(roteiro: Roteiro, plano: ItemPlano[]): { ok: boolean; faltando?: string } {
  for (const [i, item] of plano.entries()) {
    const falta = roteiro.campos.find((c) => !(c in item.campos));
    if (falta) return { ok: false, faltando: `item ${i + 1} sem o campo "${falta}"` };
  }
  return { ok: true };
}

const caminhoRoteiro = (pastaBots: string, botId: string, procedimento: string) => path.join(pastaBots, botId, "roteiros", `${procedimento}.json`);
const NOME = /^[a-z0-9][a-z0-9-]{0,80}$/i;

export async function carregarRoteiro(pastaBots: string, botId: string, procedimento: string): Promise<Roteiro | undefined> {
  if (!NOME.test(botId) || !NOME.test(procedimento)) return undefined;
  const arq = caminhoRoteiro(pastaBots, botId, procedimento);
  if (!existsSync(arq)) return undefined;
  try {
    return EsquemaRoteiro.parse(JSON.parse(await readFile(arq, "utf8")));
  } catch {
    return undefined; // arquivo inválido: ignora (a IA executa normalmente)
  }
}

export async function salvarRoteiro(pastaBots: string, botId: string, roteiro: Roteiro): Promise<void> {
  if (!NOME.test(botId) || !NOME.test(roteiro.procedimento)) throw new Error("nome inválido");
  const arq = caminhoRoteiro(pastaBots, botId, roteiro.procedimento);
  await mkdir(path.dirname(arq), { recursive: true });
  await writeFile(arq, JSON.stringify(EsquemaRoteiro.parse(roteiro), null, 2), "utf8");
}

export async function removerRoteiro(pastaBots: string, botId: string, procedimento: string): Promise<void> {
  if (!NOME.test(botId) || !NOME.test(procedimento)) return;
  await rm(caminhoRoteiro(pastaBots, botId, procedimento), { force: true });
}
