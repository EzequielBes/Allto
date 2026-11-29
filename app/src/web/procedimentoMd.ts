/** Converte procedimento Markdown ⇄ seções do formulário (sem perder conteúdo desconhecido). */

export const SECOES = [
  { chave: "objetivo", titulo: "Objetivo", ajuda: "O que esta tarefa produz, em 1–2 frases." },
  { chave: "passos", titulo: "Passos", ajuda: "Onde ir e o que fazer, em ordem. Ex.: 1. Abrir o quadro. 2. Clicar em Criar…" },
  { chave: "regras", titulo: "Regras", ajuda: "Padrões a seguir. Ex.: copiar o formato dos 3 registros mais recentes; nunca…" },
  { chave: "mapeamento", titulo: "Mapeamento documento → campos", ajuda: "Que parte do documento vai para cada campo do sistema." },
  { chave: "conferir", titulo: "Como conferir", ajuda: "Como o robô confirma que deu certo (e que links informar)." },
] as const;

export type ChaveSecao = (typeof SECOES)[number]["chave"];

export interface ProcedimentoForm {
  titulo: string;
  secoes: Record<ChaveSecao, string>;
  /** Frontmatter e seções que o formulário não conhece — preservados como estão. */
  extras: string;
  frontmatter: string;
}

const normalizar = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function chaveDe(titulo: string): ChaveSecao | undefined {
  const t = normalizar(titulo);
  if (t.startsWith("objetivo")) return "objetivo";
  if (t.startsWith("passo")) return "passos";
  if (t.startsWith("regra")) return "regras";
  if (t.startsWith("mapeamento")) return "mapeamento";
  if (t.startsWith("como conferir") || t.startsWith("conferencia") || t.startsWith("verificacao")) return "conferir";
  return undefined;
}

export function vazio(): ProcedimentoForm {
  return { titulo: "", secoes: { objetivo: "", passos: "", regras: "", mapeamento: "", conferir: "" }, extras: "", frontmatter: "" };
}

export function lerMarkdown(md: string): ProcedimentoForm {
  const form = vazio();
  let texto = md.replace(/\r\n/g, "\n");
  const fm = /^---\n[\s\S]*?\n---\n?/.exec(texto);
  if (fm) {
    form.frontmatter = fm[0].trimEnd();
    texto = texto.slice(fm[0].length);
  }
  const linhas = texto.split("\n");
  let atual: { chave?: ChaveSecao; cabecalho: string; corpo: string[] } | undefined;
  const extras: string[] = [];
  const fechar = () => {
    if (!atual) return;
    const corpo = atual.corpo.join("\n").trim();
    if (atual.chave) form.secoes[atual.chave] = form.secoes[atual.chave] ? `${form.secoes[atual.chave]}\n\n${corpo}` : corpo;
    else extras.push(`${atual.cabecalho}\n${corpo}`.trim());
  };
  for (const linha of linhas) {
    const h1 = /^#\s+(.+)$/.exec(linha);
    const h2 = /^##\s+(.+)$/.exec(linha);
    if (h1 && !form.titulo) {
      fechar();
      atual = undefined;
      form.titulo = h1[1].trim();
    } else if (h2) {
      fechar();
      atual = { chave: chaveDe(h2[1]), cabecalho: linha, corpo: [] };
    } else if (atual) {
      atual.corpo.push(linha);
    } else if (linha.trim()) {
      // texto solto antes da primeira seção vira parte do objetivo
      form.secoes.objetivo = form.secoes.objetivo ? `${form.secoes.objetivo}\n${linha}` : linha;
    }
  }
  fechar();
  form.extras = extras.join("\n\n");
  return form;
}

export function escreverMarkdown(form: ProcedimentoForm): string {
  const partes: string[] = [];
  if (form.frontmatter.trim()) partes.push(form.frontmatter.trim());
  partes.push(`# ${form.titulo.trim() || "Procedimento sem título"}`);
  for (const s of SECOES) {
    const corpo = form.secoes[s.chave].trim();
    if (corpo) partes.push(`## ${s.titulo}\n${corpo}`);
  }
  if (form.extras.trim()) partes.push(form.extras.trim());
  return `${partes.join("\n\n")}\n`;
}

/** "Registrar cards da sprint" → "registrar-cards-da-sprint" */
export function nomeDeArquivo(titulo: string): string {
  return titulo
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
