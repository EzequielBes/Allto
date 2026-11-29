/**
 * Teste de fumaça com o Claude REAL (consome crédito da assinatura). Rodar: npm run fumaca
 * Mini-Jira local: o "usuário" faz login, aprova o plano proposto pela IA e o script confere o resultado.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor } from "../src/servidor/app.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";

const jira = await iniciarMiniJira({ exigir2faNoMeio: true });
const pasta = await mkdtemp(path.join(tmpdir(), "allauto-fumaca-"));
await mkdir(path.join(pasta, "mini", "procedimentos"), { recursive: true });
await writeFile(path.join(pasta, "mini", "bot.yaml"), `nome: Mini Jira\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
await writeFile(
  path.join(pasta, "mini", "procedimentos", "registrar-entregas.md"),
  `# Registrar entregas
## Objetivo
Criar um item no Mini Jira para cada entrega listada no documento.
## Passos
1. Abrir a lista de projetos e ver os itens existentes para seguir o padrão.
2. Para cada entrega, abrir "Criar item" e preencher Resumo e Descrição.
## Regras
- Resumo no mesmo padrão dos itens existentes: "[ENTREGA] Módulo X — vN.N".
- Descrição: uma frase curta com o que foi entregue.
## Como conferir
- Cada item criado abre na página do item com o resumo correto. Informe os links.
`,
);
const DOC = `Ata de entregas — sprint 42
- Módulo F, versão 4.0: novo cadastro de clientes
- Módulo G, versão 4.1: exportação de relatórios em PDF`;

const srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaExecucoes: path.join(pasta, "_logs") });
const inicio = Date.now();
const ex = await srv.execucoes.iniciar(
  (await (await import("../src/servidor/bots/registro.js")).listarBots(pasta))[0],
  { nome: "registrar-entregas", texto: (await import("node:fs")).readFileSync(path.join(pasta, "mini", "procedimentos", "registrar-entregas.md"), "utf8") },
  { nome: "ata.txt", texto: DOC },
);
ex.on("passo", (p) => console.log(`${((Date.now() - inicio) / 1000).toFixed(0).padStart(4)}s [${p.tipo}] ${p.texto.replace(/\n/g, " ").slice(0, 160)}`));

const pagina = () => srv.pool.sessao("mini")!.pagina;
ex.on("precisa_usuario", async (p) => {
  if (p.tipo === "login") {
    console.log("      >> usuário resolvendo login/2FA na página");
    const pg = pagina();
    if (await pg.locator("input[name=senha]").count()) {
      await pg.fill("input[name=email]", USUARIO);
      await pg.fill("input[name=senha]", SENHA);
      await pg.click("button[type=submit]");
    }
    await pg.waitForSelector("input[name=codigo]");
    await pg.fill("input[name=codigo]", CODIGO);
    await pg.click("button[type=submit]");
  } else if (p.tipo === "aprovacao") {
    console.log("      >> plano proposto:\n" + JSON.stringify(p.plano, null, 2));
    setTimeout(() => ex.responder({ aprovado: true, plano: p.plano }), 300);
  } else {
    console.log(`      >> pergunta: ${p.texto} → respondendo "siga o procedimento"`);
    setTimeout(() => ex.responder({ aprovado: true, texto: "Siga o procedimento como está." }), 300);
  }
});

const limite = setTimeout(() => ex.cancelar("tempo limite da fumaça (8 min)"), 8 * 60_000);
await new Promise<void>((ok) => (ex.finalizada ? ok() : ex.once("fim", () => ok())));
clearTimeout(limite);

const novos = jira.itens.slice(2);
const linha = ex.passos.map((p) => p.texto).join("\n");
const vazou = [SENHA, USUARIO, CODIGO].filter((s) => linha.includes(s));
console.log("\n==== RESULTADO ====");
console.log(`estado: ${ex.estado} ${ex.erro ?? ""} · ${((Date.now() - inicio) / 1000).toFixed(0)}s`);
console.log("itens criados:", novos.map((i) => i.resumo));
console.log("bloqueios:", ex.passos.filter((p) => p.tipo === "bloqueio").length, "· vazamento de credenciais na linha do tempo:", vazou.length ? vazou : "nenhum");
const ok = ex.estado === "concluida" && novos.length === 2 && vazou.length === 0;
console.log(ok ? "FUMAÇA OK" : "FUMAÇA FALHOU");
await srv.fechar();
await jira.fechar();
await rm(pasta, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
