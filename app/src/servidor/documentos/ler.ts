import JSZip from "jszip";
import mammoth from "mammoth";
import { DOMParser } from "@xmldom/xmldom";

/**
 * Extrai texto de documentos de entrada, localmente. Só o texto extraído segue para a IA.
 * Documentos são dados não confiáveis: limites de tamanho, de descompactação e de páginas.
 */
export const LIMITE_ARQUIVO = 10 * 1024 * 1024; // 10 MB
export const LIMITE_TEXTO = 500_000; // caracteres
const LIMITE_DESCOMPACTADO = 120 * 1024 * 1024; // contra "zip bomb"
const LIMITE_PAGINAS_PDF = 300;

export class ErroDocumento extends Error {}

export interface TextoExtraido {
  texto: string;
  tipo: "texto" | "word" | "pdf" | "excel";
  truncado: boolean;
}

const TEXTO_PURO = /\.(txt|md|markdown|csv|tsv|json|log|xml|html?|yaml|yml)$/i;

function limitar(texto: string, tipo: TextoExtraido["tipo"]): TextoExtraido {
  const limpo = texto.replace(/^﻿/, "").replace(/\r\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  return { texto: limpo.slice(0, LIMITE_TEXTO), tipo, truncado: limpo.length > LIMITE_TEXTO };
}

async function abrirZip(dados: Buffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(dados);
  } catch {
    throw new ErroDocumento("Arquivo corrompido ou não é um documento Office válido.");
  }
  let total = 0;
  zip.forEach((_, f) => {
    total += (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  });
  if (total > LIMITE_DESCOMPACTADO) throw new ErroDocumento("Documento grande demais depois de descompactado.");
  return zip;
}

async function lerWord(dados: Buffer): Promise<string> {
  await abrirZip(dados);
  const r = await mammoth.extractRawText({ buffer: dados });
  return r.value;
}

function texto(no: Element | null | undefined): string {
  if (!no) return "";
  const partes: string[] = [];
  const ts = no.getElementsByTagName("t");
  for (let i = 0; i < ts.length; i++) partes.push(ts[i].textContent ?? "");
  return partes.join("");
}

/** Leitor mínimo de .xlsx: textos e números de cada planilha, como linhas separadas por tabulação. */
async function lerExcel(dados: Buffer): Promise<string> {
  const zip = await abrirZip(dados);
  const xml = async (caminho: string) => {
    const f = zip.file(caminho);
    return f ? new DOMParser().parseFromString(await f.async("string"), "text/xml") : undefined;
  };
  const compartilhadas: string[] = [];
  const ss = await xml("xl/sharedStrings.xml");
  if (ss) {
    const sis = ss.getElementsByTagName("si");
    for (let i = 0; i < sis.length; i++) compartilhadas.push(texto(sis[i] as unknown as Element));
  }
  const livro = await xml("xl/workbook.xml");
  const rels = await xml("xl/_rels/workbook.xml.rels");
  const alvoPorId = new Map<string, string>();
  if (rels) {
    const rs = rels.getElementsByTagName("Relationship");
    for (let i = 0; i < rs.length; i++) alvoPorId.set(rs[i].getAttribute("Id") ?? "", rs[i].getAttribute("Target") ?? "");
  }
  const saida: string[] = [];
  const planilhas = livro?.getElementsByTagName("sheet");
  for (let i = 0; planilhas && i < planilhas.length; i++) {
    const nome = planilhas[i].getAttribute("name") ?? `Planilha ${i + 1}`;
    const rid = planilhas[i].getAttribute("r:id") ?? "";
    let alvo = alvoPorId.get(rid) ?? `worksheets/sheet${i + 1}.xml`;
    alvo = alvo.replace(/^\/?xl\//, "").replace(/^\//, "");
    const doc = await xml(`xl/${alvo}`);
    if (!doc) continue;
    saida.push(`## Planilha: ${nome}`);
    const linhas = doc.getElementsByTagName("row");
    for (let l = 0; l < linhas.length; l++) {
      const celulas = linhas[l].getElementsByTagName("c");
      const valores: string[] = [];
      for (let c = 0; c < celulas.length; c++) {
        const cel = celulas[c];
        const t = cel.getAttribute("t");
        const v = cel.getElementsByTagName("v")[0]?.textContent ?? "";
        if (t === "s") valores.push(compartilhadas[Number(v)] ?? "");
        else if (t === "inlineStr") valores.push(texto(cel.getElementsByTagName("is")[0] as unknown as Element));
        else valores.push(v);
      }
      if (valores.some((x) => x.trim())) saida.push(valores.join("\t"));
    }
    saida.push("");
  }
  return saida.join("\n");
}

async function lerPdf(dados: Buffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdfjs 6 não usa eval; sem fontes do sistema, sem XFA (formulários dinâmicos).
  const tarefa = pdfjs.getDocument({
    data: new Uint8Array(dados),
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await tarefa.promise;
  } catch {
    throw new ErroDocumento("PDF corrompido, protegido por senha ou inválido.");
  }
  const paginas: string[] = [];
  const total = Math.min(doc.numPages, LIMITE_PAGINAS_PDF);
  for (let n = 1; n <= total; n++) {
    const pagina = await doc.getPage(n);
    const conteudo = await pagina.getTextContent();
    let linha = "";
    const linhas: string[] = [];
    for (const item of conteudo.items as Array<{ str?: string; hasEOL?: boolean }>) {
      linha += item.str ?? "";
      if (item.hasEOL) {
        linhas.push(linha);
        linha = "";
      }
    }
    if (linha) linhas.push(linha);
    paginas.push(linhas.join("\n"));
  }
  await tarefa.destroy();
  if (doc.numPages > total) paginas.push(`… (${doc.numPages - total} páginas não lidas: limite de ${LIMITE_PAGINAS_PDF})`);
  return paginas.join("\n\n");
}

export async function extrairTexto(nome: string, dados: Buffer): Promise<TextoExtraido> {
  if (dados.length > LIMITE_ARQUIVO) throw new ErroDocumento("Arquivo maior que 10 MB.");
  const n = nome.toLowerCase();
  if (n.endsWith(".docx")) return limitar(await lerWord(dados), "word");
  if (n.endsWith(".xlsx")) return limitar(await lerExcel(dados), "excel");
  if (n.endsWith(".pdf")) return limitar(await lerPdf(dados), "pdf");
  if (TEXTO_PURO.test(n)) return limitar(dados.toString("utf8"), "texto");
  if (n.endsWith(".doc") || n.endsWith(".xls")) {
    throw new ErroDocumento("Formatos antigos (.doc/.xls) não são suportados: salve como .docx/.xlsx ou PDF.");
  }
  throw new ErroDocumento("Tipo de arquivo não suportado. Use .docx, .pdf, .xlsx, .txt, .md, .csv ou .json.");
}
