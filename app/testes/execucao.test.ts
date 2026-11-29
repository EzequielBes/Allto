import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { criarServidor, type ServidorAllAuto } from "../src/servidor/app.js";
import type { Execucao } from "../src/servidor/execucao/execucao.js";
import { iniciarMiniJira, USUARIO, SENHA, CODIGO } from "./mini-jira.js";
import { cerebroRoteirizado, refDe, type Chamar } from "./cerebro-roteirizado.js";

let jira: Awaited<ReturnType<typeof iniciarMiniJira>>;
let srv: ServidorAllAuto;
let pasta: string;
let pastaLogs: string;
let base: string;
let cookie: string;
let roteiroAtual: (c: Chamar, ex: Execucao) => Promise<void> = async () => undefined;
const { cerebro, vistos } = cerebroRoteirizado((c, ex) => roteiroAtual(c, ex));

const PROCEDIMENTO = `# Criar itens de entrega
## Passos
1. Para cada entrega do documento, criar um item em "Criar item".
## Regras
- Resumo no padrão "[ENTREGA] <módulo> — <versão>".
`;
const DOCUMENTO = "Entregas:\n- Módulo C, versão 2.0: integração com o faturamento\n- Módulo D, versão 2.1: relatórios";

beforeAll(async () => {
  jira = await iniciarMiniJira({ exigir2faNoMeio: true });
  pasta = await mkdtemp(path.join(tmpdir(), "allauto-ex-"));
  pastaLogs = path.join(pasta, "_execucoes");
  await mkdir(path.join(pasta, "mini", "procedimentos"), { recursive: true });
  await writeFile(path.join(pasta, "mini", "bot.yaml"), `nome: Mini Jira\nurl_login: ${jira.url}/login\nurls:\n  inicio: ${jira.url}/projetos\n  criar: ${jira.url}/criar\n`);
  await writeFile(path.join(pasta, "mini", "procedimentos", "criar-itens.md"), PROCEDIMENTO);
  srv = await criarServidor({ porta: 0, pastaBots: pasta, pastaExecucoes: pastaLogs, cerebros: { claude: cerebro } });
  base = srv.url.replace(/\/entrar.*$/, "");
  cookie = `allauto_t=${srv.token}`;
});

afterAll(async () => {
  await srv?.fechar();
  await jira?.fechar();
  await rm(pasta, { recursive: true, force: true });
});

const api = async (rota: string, metodo = "GET", corpo?: unknown) => {
  const r = await fetch(base + rota, {
    method: metodo,
    headers: { cookie, origin: base, "content-type": "application/json" },
    body: metodo === "GET" ? undefined : JSON.stringify(corpo ?? {}),
  });
  return { status: r.status, dados: await r.json() };
};

const esperar = async (cond: () => boolean | Promise<boolean>, ms = 20_000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("condição não atingida a tempo");
};

/** O "usuário" resolvendo login/2FA na tela ao vivo (direto na página, como a tela ao vivo faz). */
async function usuarioFazLogin(comSenha: boolean) {
  const p = srv.pool.sessao("mini")!.pagina;
  if (comSenha) {
    await p.fill("input[name=email]", USUARIO);
    await p.fill("input[name=senha]", SENHA);
    await p.click("button[type=submit]");
  }
  await p.waitForSelector("input[name=codigo]");
  await p.fill("input[name=codigo]", CODIGO);
  await p.click("button[type=submit]");
}

describe("execução supervisionada", () => {
  it("login pelo usuário, estudo só leitura, plano aprovado (editado), 2FA no meio e conclusão", async () => {
    const bloqueios: string[] = [];
    const resultadosCriar: string[] = [];
    let execucaoId = "";
    roteiroAtual = async (c) => {
      let pag = await c("ler_pagina"); // bloqueia até o usuário logar
      expect(pag.texto).toContain("concluiu o login");
      expect(pag.texto).toContain("Projetos");

      // Tentativa de injeção vinda da página: navegar para fora é bloqueado.
      const fora = await c("navegar", { destino: "https://site-externo.invalid/roubo" });
      expect(fora.ok).toBe(false);
      bloqueios.push(fora.texto);

      pag = await c("clicar", { ref: refDe(pag.texto, 'link "Criar item"'), descricao: "Criar item", intencao: "navegar" });
      expect(pag.ok).toBe(true);
      const antes1 = await c("digitar", { ref: refDe(pag.texto, 'textbox "Resumo"'), texto: "x", descricao: "Resumo" });
      expect(antes1.ok).toBe(false);
      bloqueios.push(antes1.texto);
      const antes2 = await c("clicar", { ref: refDe(pag.texto, 'button "Criar"'), descricao: "Criar", intencao: "navegar" });
      expect(antes2.ok).toBe(false); // parece gravação → bloqueado mesmo com intenção "navegar"
      bloqueios.push(antes2.texto);

      const plano = await c("propor_plano", {
        resumo: "Criar 2 itens de entrega",
        itens: [
          { titulo: "Módulo C", campos: { Resumo: "[ENTREGA] Módulo C — v2.0", Descrição: "Integração com o faturamento" } },
          { titulo: "Módulo D", campos: { Resumo: "[ENTREGA] Módulo D — v2.1", Descrição: "Relatórios" } },
        ],
      });
      expect(plano.texto).toContain("APROVADO");
      const aprovado = JSON.parse(plano.texto.slice(plano.texto.indexOf("[")));

      for (const item of aprovado) {
        await c("narrar", { texto: `Criando ${item.titulo}` });
        let p = await c("navegar", { destino: "criar" }); // no 2º item o site pede 2FA de novo
        if (!p.texto.includes('textbox "Resumo"')) p = await c("ler_pagina");
        p = await c("digitar", { ref: refDe(p.texto, 'textbox "Resumo"'), texto: item.campos.Resumo, descricao: "Resumo" });
        p = await c("digitar", { ref: refDe(p.texto, 'textbox "Descrição"'), texto: item.campos["Descrição"], descricao: "Descrição" });
        p = await c("clicar", { ref: refDe(p.texto, 'button "Criar"'), descricao: `Criar ${item.titulo}`, intencao: "gravar" });
        expect(p.ok).toBe(true);
        resultadosCriar.push(p.texto);
      }
      // Regressão: o 2FA surgiu por redirecionamento logo após o 1º "Criar".
      // A pausa tem de acontecer dentro dessa mesma ação — a IA nunca vê a tela de 2FA.
      expect(resultadosCriar[0]).toContain("concluiu o login");
      expect(resultadosCriar[0]).not.toContain("Verificação em duas etapas");
      await c("concluir", { sucesso: true, resumo: "2 itens criados", links: [`${jira.url}/item/3`, `${jira.url}/item/4`] });
    };

    const r = await api("/api/execucoes", "POST", { botId: "mini", procedimento: "criar-itens", documento: { nome: "entregas.txt", texto: DOCUMENTO } });
    expect(r.status).toBe(200);
    execucaoId = r.dados.id;
    const ex = srv.execucoes.obter(execucaoId)!;

    // 1) o site pediu login: pendência para o usuário, controle com o usuário
    await esperar(() => ex.pendencia?.tipo === "login");
    expect(srv.pool.sessao("mini")!.controle).toBe("usuario");
    await usuarioFazLogin(true);

    // 2) plano proposto: o usuário edita o 2º item e aprova
    await esperar(() => ex.pendencia?.tipo === "aprovacao").catch(() => {
      throw new Error(`sem plano. estado=${ex.estado} erro=${ex.erro} | ${ex.passos.map((p) => p.tipo + ": " + p.texto).join(" | ")}`);
    });
    expect(ex.estado).toBe("aguardando_aprovacao");
    const plano = structuredClone(ex.pendencia!.plano!);
    plano[1].campos.Resumo = "[ENTREGA] Módulo D — v2.1.1";
    expect((await api(`/api/execucoes/${execucaoId}/responder`, "POST", { aprovado: true, plano })).status).toBe(200);

    // 3) depois da 1ª criação o site pede 2FA de novo: o robô pausa sozinho
    await esperar(() => ex.pendencia?.tipo === "login");
    await usuarioFazLogin(false);

    await esperar(() => ex.finalizada, 30_000);
    expect(ex.estado).toBe("concluida");
    expect(jira.itens.map((i) => i.resumo)).toEqual([
      "[ENTREGA] Módulo A — v1.0",
      "[ENTREGA] Módulo B — v1.1",
      "[ENTREGA] Módulo C — v2.0",
      "[ENTREGA] Módulo D — v2.1.1",
    ]);
    expect(bloqueios).toHaveLength(3);

    // Nada de credencial chegou ao "cérebro"
    const tudo = vistos.join("\n");
    for (const s of [SENHA, USUARIO, CODIGO]) expect(tudo).not.toContain(s);

    // Log local escrito, sem credenciais, com a linha do tempo
    await esperar(async () => (await readdir(pastaLogs).catch(() => [])).length > 0);
    const [arq] = await readdir(pastaLogs);
    const log = await readFile(path.join(pastaLogs, arq), "utf8");
    expect(log).toContain("Estado final: concluida");
    expect(log).toContain("[bloqueio]");
    for (const s of [SENHA, USUARIO, CODIGO]) expect(log).not.toContain(s);

    const det = await api(`/api/execucoes/${execucaoId}`);
    expect(det.dados.linhaDoTempo.some((p: { tipo: string }) => p.tipo === "acao")).toBe(true);
  });

  it("pausar segura o robô; retomar continua; parar cancela", async () => {
    let lidas = 0;
    roteiroAtual = async (c) => {
      for (;;) {
        await c("ler_pagina");
        lidas++;
        await c("esperar", { segundos: 0.5, motivo: "teste" });
      }
    };
    const r = await api("/api/execucoes", "POST", { botId: "mini", procedimento: "criar-itens" });
    const ex = srv.execucoes.obter(r.dados.id)!;
    await esperar(() => lidas >= 1);
    await api(`/api/execucoes/${ex.id}/pausar`, "POST");
    expect(ex.pausada).toBe(true);
    expect(srv.pool.sessao("mini")!.controle).toBe("usuario");
    await new Promise((res) => setTimeout(res, 800));
    const durantePausa = lidas;
    await new Promise((res) => setTimeout(res, 1200));
    expect(lidas).toBe(durantePausa); // nada acontece pausado
    await api(`/api/execucoes/${ex.id}/retomar`, "POST");
    await esperar(() => lidas > durantePausa);
    await api(`/api/execucoes/${ex.id}/parar`, "POST");
    expect(ex.estado).toBe("cancelada");
    // só uma execução ativa por bot: depois de parar, pode iniciar outra
    roteiroAtual = async (c) => void (await c("concluir", { sucesso: true, resumo: "ok" }));
    const nova = await api("/api/execucoes", "POST", { botId: "mini", procedimento: "criar-itens" });
    expect(nova.status).toBe(200);
  });

  it("robô nunca digita em campo de senha", async () => {
    await srv.pool.encerrar("mini"); // sessão nova: cai no login
    let resultado = "";
    roteiroAtual = async (c, ex) => {
      // força a situação: aprova sem plano real só para testar a trava de campo sensível
      ex.aprovado = true;
      const p = srv.pool.sessao("mini")!.pagina;
      await p.goto(`${jira.url}/login`);
      const snap = await p.locator("body").ariaSnapshot({ mode: "ai" } as never);
      const r = await c("digitar", { ref: refDe(snap, 'textbox "Senha"'), texto: "x", descricao: "Senha" });
      resultado = r.texto;
      await c("concluir", { sucesso: true, resumo: "ok" });
    };
    const r = await api("/api/execucoes", "POST", { botId: "mini", procedimento: "criar-itens" });
    const ex = srv.execucoes.obter(r.dados.id)!;
    await esperar(() => ex.finalizada);
    expect(resultado).toMatch(/nunca digita em campos de senha/);
  });
});
