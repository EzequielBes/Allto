import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { extrairTexto, ErroDocumento } from "../src/servidor/documentos/ler.js";
import { docx, pdf, xlsx } from "./fixtures-documentos.js";

describe("extração de texto de documentos", () => {
  it("Word (.docx), com acentos", async () => {
    const r = await extrairTexto("ata.docx", await docx(["Ata da sprint 42", "Módulo F, versão 4.0: cadastro de clientes"]));
    expect(r.tipo).toBe("word");
    expect(r.texto).toContain("Ata da sprint 42");
    expect(r.texto).toContain("Módulo F, versão 4.0");
  });

  it("Excel (.xlsx): textos compartilhados, números e texto embutido", async () => {
    const r = await extrairTexto("entregas.xlsx", await xlsx());
    expect(r.tipo).toBe("excel");
    expect(r.texto).toContain("## Planilha: Entregas");
    expect(r.texto).toContain("Módulo\tVersão");
    expect(r.texto).toContain("Faturamento\t2.5\tem produção");
  });

  it("PDF", async () => {
    const r = await extrairTexto("ata.pdf", pdf());
    expect(r.tipo).toBe("pdf");
    expect(r.texto).toContain("Entrega Modulo F versao 4.0");
    expect(r.texto).toContain("Cadastro de clientes");
  });

  it("texto puro, removendo BOM", async () => {
    const r = await extrairTexto("notas.md", Buffer.from("﻿# Notas\nLinha ç"));
    expect(r.texto).toBe("# Notas\nLinha ç");
  });

  it("recusa tipos não suportados e antigos", async () => {
    await expect(extrairTexto("x.exe", Buffer.from("MZ"))).rejects.toBeInstanceOf(ErroDocumento);
    await expect(extrairTexto("velho.doc", Buffer.from("x"))).rejects.toThrow(/\.docx/);
  });

  it("recusa arquivo grande demais e zip bomb", async () => {
    await expect(extrairTexto("grande.txt", Buffer.alloc(11 * 1024 * 1024))).rejects.toThrow(/10 MB/);
    const z = new JSZip();
    z.file("word/document.xml", "a".repeat(130 * 1024 * 1024)); // comprime para poucos KB
    const bomba = await z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    expect(bomba.length).toBeLessThan(1024 * 1024);
    await expect(extrairTexto("bomba.docx", bomba)).rejects.toThrow(/descompactado/);
  });

  it("arquivo corrompido vira erro claro", async () => {
    await expect(extrairTexto("falso.docx", Buffer.from("não sou zip"))).rejects.toThrow(/corrompido/);
    await expect(extrairTexto("falso.pdf", Buffer.from("não sou pdf"))).rejects.toThrow(/PDF/);
  });
});
