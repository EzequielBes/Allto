/**
 * Teste de fumaça com o Claude REAL (consome crédito da assinatura). Rodar: npm run fumaca
 * Mini-Jira local, duas execuções:
 *   1) a IA executa; o roteiro proposto é salvo;
 *   2) outro documento: o roteiro deve preencher os itens sozinho depois da aprovação.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor } from "../src/servidor/app.js";
import { listarBots } from "../src/servidor/bots/registro.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";

const NL = String.fromCharCode(10);
const jira = await iniciarMiniJira();
const pasta = await mkdtemp(path.join(tmpdir(), "allauto-fumaca-"));
await mkdir(path.join(pasta, "mini", "procedimentos"), { recursive: true });
await writeFile(
  path.join(pasta, "mini", "bot.yaml"),
  [`nome: Mini Jira`, `url_login: ${jira.url}/login`, `urls:`, `  inicio: ${jira.url}/projetos`, `  criar: ${jira.url}/criar`, ``].join(NL),
);
await writeFile(
  path.join(pasta, "mini", "procedimentos", "registrar-entregas.md"),
  [
    "# Registrar entregas",
    "## Objetivo",
    "Criar um item no Mini Jira para cada entrega listada no documento.",
    "## Passos",
    "1. Abrir a lista de projetos e ver os itens existentes para seguir o padrão.",
    '2. Para cada entrega, abrir "Criar item" e preencher Resumo e Descrição.',
    "## Regras",
    '- Resumo no mesmo padrão dos itens existentes: "[ENTREGA] Módulo X — vN.N".',
    "- Descrição: uma frase curta com o que foi entregue.",
    "## Como conferir",
    "- Cada item criado abre na página do item com o resumo correto. Informe os links.",
    "",
  ].join(NL),
);
const DOC1 = ["Ata de entregas — sprint 42", "- Módulo F, versão 4.0: novo cadastro de clientes", "- Módulo G, versão 4.1: exportação de relatórios em PDF"].join(NL);
const DOC2 = [
  "Ata de entregas — sprint 43",
  "- Módulo H, versão 5.0: integração com o ERP",
  "- Módulo J, versão 5.2: painel de indicadores",
  "- Módulo K, versão 5.3: notificações por e-mail",
].join(NL);

const srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaExecucoes: path.join(pasta, "_logs") });
const bot = (await listarBots(pasta))[0];
const textoProc = readFileSync(path.join(pasta, "mini", "procedimentos", "registrar-entregas.md"), "utf8");
const pagina = () => srv.pool.sessao("mini")!.pagina;
const umaLinha = (s: string) => s.split(NL).join(" ");

async function rodar(rotulo: string, doc: string) {
  const inicio = Date.now();
  let aprovadoEm = 0;
  const antes = jira.itens.length;
  console.log(`${NL}######## ${rotulo} ########`);
  const ex = await srv.execucoes.iniciar(bot, { nome: "registrar-entregas", texto: textoProc }, { nome: "ata.txt", texto: doc });
  ex.on("passo", (p) => console.log(`${((Date.now() - inicio) / 1000).toFixed(0).padStart(4)}s [${p.tipo}] ${umaLinha(p.texto).slice(0, 150)}`));
  ex.on("precisa_usuario", async (p) => {
    if (p.tipo === "login") {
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
      console.log("      >> plano: " + JSON.stringify(p.plano).slice(0, 300));
      aprovadoEm = Date.now();
      setTimeout(() => ex.responder({ aprovado: true, plano: p.plano }), 200);
    } else {
      setTimeout(() => ex.responder({ aprovado: true, texto: "Siga o procedimento como está." }), 200);
    }
  });
  const limite = setTimeout(() => ex.cancelar("tempo limite da fumaça (8 min)"), 8 * 60_000);
  await new Promise<void>((ok) => (ex.finalizada ? ok() : ex.once("fim", () => ok())));
  clearTimeout(limite);
  await new Promise((r) => setTimeout(r, 200));
  const total = (Date.now() - inicio) / 1000;
  const depoisAprovacao = aprovadoEm ? (Date.now() - aprovadoEm) / 1000 : 0;
  const novos = jira.itens.slice(antes).map((i) => i.resumo);
  const vazou = [SENHA, USUARIO, CODIGO].filter((s) => ex.passos.map((p) => p.texto).join(NL).includes(s));
  console.log(
    `== ${rotulo}: ${ex.estado} ${ex.erro ?? ""} · total ${total.toFixed(0)}s · depois da aprovação ${depoisAprovacao.toFixed(0)}s · itens ${JSON.stringify(novos)} · roteiro ${JSON.stringify(ex.resumo().roteiro)} · vazamento: ${vazou.length ? vazou : "nenhum"}`,
  );
  return { ex, novos, vazou, depoisAprovacao };
}

const r1 = await rodar("EXECUÇÃO 1 (IA)", DOC1);
let ok = r1.ex.estado === "concluida" && r1.novos.length === 2 && !r1.vazou.length;
if (ok && r1.ex.roteiroProposto) {
  await srv.execucoes.salvarRoteiroProposto(r1.ex.id);
  console.log("roteiro salvo:", JSON.stringify(r1.ex.resumo().roteiro));
  const r2 = await rodar("EXECUÇÃO 2 (roteiro)", DOC2);
  ok = r2.ex.estado === "concluida" && r2.novos.length === 3 && !r2.vazou.length && !!r2.ex.roteiroInfo?.completo;
  console.log(`${NL}==== COMPARAÇÃO depois da aprovação: IA ${r1.depoisAprovacao.toFixed(0)}s (2 itens) × roteiro ${r2.depoisAprovacao.toFixed(0)}s (3 itens) ====`);
} else {
  console.log("sem roteiro proposto:", JSON.stringify(r1.ex.resumo().roteiro));
  ok = false;
}
console.log(ok ? "FUMAÇA OK" : "FUMAÇA FALHOU");
await srv.fechar();
await jira.fechar();
await rm(pasta, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
