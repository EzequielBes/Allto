import { z, type ZodRawShape } from "zod";
import type { Locator, Page } from "playwright";
import { mascarar, urlPermitida, urlSegura, valoresSensiveis } from "../navegador/guarda.js";
import { ExecucaoCancelada, type Execucao, type ItemPlano } from "./execucao.js";
import { JS_INFO_ELEMENTO } from "../navegador/scripts.js";
import { compativel, type AcaoGravada, type PassoRoteiro, type Roteiro } from "./roteiro.js";

/** Erro que volta para a IA como resultado de ferramenta (isError), sem derrubar a execução. */
export class Bloqueio extends Error {}

export interface Ferramenta {
  nome: string;
  descricao: string;
  esquema: ZodRawShape;
  /** Somente leitura? (informativo para o cérebro) */
  leitura?: boolean;
  executar(args: any): Promise<string>;
}

const LIMITE_SNAPSHOT = 30_000;
const PALAVRAS_GRAVACAO = /\b(salvar|gravar|criar|crie|enviar|submeter|excluir|apagar|remover|deletar|confirmar|concluir|finalizar|publicar|aprovar|atualizar|adicionar|save|create|submit|send|delete|remove|confirm|publish|post|update|add|apply|aplicar)\b/i;
const TECLAS_LEITURA = new Set(["Tab", "Shift+Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"]);

interface InfoElemento {
  tag: string;
  tipo: string;
  papel: string;
  texto: string;
  sensivel: boolean;
  emFormularioPost: boolean;
  emFormularioOuDialogo: boolean;
  link: boolean;
  busca: boolean;
}

async function infoElemento(loc: Locator): Promise<InfoElemento> {
  return (await loc.evaluate(JS_INFO_ELEMENTO)) as InfoElemento;
}

/**
 * Heurística (reforço da intenção declarada pela IA):
 * - links e botões soltos ("Criar" que só abre o formulário/diálogo) = navegação;
 * - botão de envio de formulário POST = gravação, qualquer que seja o texto;
 * - botão com palavra de gravação dentro de formulário/diálogo = gravação;
 * - excluir/apagar/remover = gravação em qualquer lugar.
 */
function pareceGravacao(info: InfoElemento): boolean {
  if (/\b(excluir|apagar|remover|deletar|delete|remove)\b/i.test(info.texto) && !info.link) return true;
  if (info.link) return false;
  const botao = info.tag === "button" || info.papel === "button" || (info.tag === "input" && ["submit", "button"].includes(info.tipo));
  if (!botao) return false;
  const submit = (info.tag === "button" && (info.tipo === "submit" || info.tipo === "")) || (info.tag === "input" && info.tipo === "submit");
  if (submit && info.emFormularioPost) return true;
  return info.emFormularioOuDialogo && PALAVRAS_GRAVACAO.test(info.texto);
}

export function criarFerramentas(ex: Execucao): Ferramenta[] {
  const { bot, sessao } = ex;
  const pagina = (): Page => {
    const p = sessao.pagina;
    if (!p || p.isClosed()) throw new Bloqueio("O navegador do bot não está aberto.");
    return p;
  };
  const ref = (r: string): Locator => {
    if (!/^(f\d+)?e\d+$/.test(r)) throw new Bloqueio(`Referência inválida "${r}". Use um ref do último ler_pagina (ex.: e12).`);
    return pagina().locator(`aria-ref=${r}`);
  };

  /** Último snapshot lido (só no servidor): usado para descrever refs ao gravar roteiros. */
  let ultimoSnapshot = "";
  let reproduzindo = false;

  /** 'textbox "Resumo" [ref=e5]' → { papel: "textbox", nome: "Resumo" } */
  const descrever = (r: string): { papel: string; nome: string } | undefined => {
    const linha = ultimoSnapshot.split("\n").find((l) => l.includes(`[ref=${r}]`));
    const m = linha ? /^\s*-\s*([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(linha) : null;
    if (!m || !m[2]) return undefined;
    return { papel: m[1], nome: m[2].replace(/\\"/g, '"') };
  };

  /** URL atual como nome de URL do bot (se for uma delas) ou URL sem query/fragmento. */
  const nomeOuUrl = (url: string): string => {
    const limpa = urlSegura(url).replace(/\/$/, "");
    const nome = Object.entries(bot.urls).find(([, u]) => urlSegura(u).replace(/\/$/, "") === limpa)?.[0];
    return nome ?? urlSegura(url);
  };

  const gravar = (a: AcaoGravada & { urlDepois?: string }) => {
    if (ex.aprovado && !reproduzindo) ex.gravacao.push(a);
  };

  /** Se apareceu login/2FA, pausa e espera o usuário resolver na tela ao vivo. */
  const garantirSemLogin = async (): Promise<string | undefined> => {
    await sessao.atualizarEstado();
    if (sessao.estado !== "login" && sessao.estado !== "2fa") return undefined;
    const tipo = sessao.estado === "2fa" ? "verificação em duas etapas" : "login";
    ex.registrar("aviso", `O site pediu ${tipo}. Aguardando você concluir na tela ao vivo (o robô não vê nem digita credenciais).`);
    // Repete até a página realmente sair do login (o usuário pode clicar "Continuar" antes da hora).
    while (sessao.estado === "login" || sessao.estado === "2fa") {
      const espera = ex.aguardarUsuario({ tipo: "login", texto: `O site pediu ${tipo}. Faça na tela ao vivo; o robô continua sozinho quando terminar.` });
      void sessao.aguardarLogado(ex.abort.signal).then(() => ex.pendencia?.tipo === "login" && ex.responder({ aprovado: true }));
      await espera;
      await sessao.atualizarEstado();
    }
    ex.registrar("sistema", "Login/2FA concluído pelo usuário. Robô retomando.");
    return "O usuário concluiu o login/verificação. Continue a tarefa de onde parou (leia a página de novo).";
  };

  /**
   * Snapshot seguro contra corrida com redirecionamentos: detecta login/2FA ANTES e DEPOIS
   * de ler a página. Se a URL mudou no meio ou a página virou login/2FA, o snapshot é
   * descartado (nunca chega à IA), o robô pausa para o usuário e lê de novo.
   */
  const snapshot = async (): Promise<string> => {
    let aviso: string | undefined;
    for (let tentativa = 0; tentativa < 20; tentativa++) {
      const p = pagina();
      aviso = (await garantirSemLogin()) ?? aviso;
      const urlAntes = p.url();
      const bruto = await p.locator("body").ariaSnapshot({ mode: "ai" } as never).catch(() => "");
      const sensiveis = await valoresSensiveis(p);
      await p.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
      await sessao.atualizarEstado();
      if (!sessao.inspecaoOk || p !== sessao.pagina || p.url() !== urlAntes || sessao.estado === "login" || sessao.estado === "2fa") {
        await p.waitForTimeout(300);
        continue; // página mudou ou virou login: descarta e tenta de novo
      }
      ultimoSnapshot = bruto;
      const texto = mascarar(bruto, sensiveis);
      const corpo = texto.length > LIMITE_SNAPSHOT ? `${texto.slice(0, LIMITE_SNAPSHOT)}\n… (página truncada)` : texto;
      return `${aviso ? `${aviso}\n\n` : ""}URL: ${urlSegura(p.url())}\nTítulo: ${await p.title().catch(() => "")}\n\n${corpo}`;
    }
    throw new Bloqueio("A página não estabilizou (redirecionamentos seguidos). Espere alguns segundos e leia de novo.");
  };

  const depoisDaAcao = async (): Promise<string> => {
    const p = pagina();
    await p.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
    await p.waitForTimeout(400);
    return snapshot();
  };

  const preparar = async () => {
    await ex.pontoDeControle();
    if (sessao.controle === "usuario" && !ex.pendencia && (ex.estado === "estudando" || ex.estado === "executando")) {
      sessao.controle = "robo";
    }
    sessao.ultimoUso = Date.now();
  };

  const confirmarGravacao = async (descricao: string) => {
    if (bot.supervisao !== "cada_gravacao") return;
    const r = await ex.aguardarUsuario({ tipo: "confirmar_gravacao", texto: `Confirmar: ${descricao}` });
    if (!r.aprovado) throw new Bloqueio(`O usuário NÃO confirmou "${descricao}". ${r.texto ? `Comentário: ${r.texto}` : ""} Pergunte como seguir.`);
  };

  /** Resolve um elemento do roteiro pelo papel + nome acessível (precisa ser único). */
  const localizar = async (papel: string, nome: string): Promise<Locator> => {
    const loc = pagina().getByRole(papel as Parameters<Page["getByRole"]>[0], { name: nome, exact: true });
    await loc.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
    const n = await loc.count();
    if (n !== 1) throw new Error(n === 0 ? `não achei ${papel} "${nome}"` : `${n} elementos ${papel} "${nome}" (ambíguo)`);
    return loc;
  };

  const valorDe = (v: { campo: string } | { literal: string }, item: ItemPlano) => ("campo" in v ? item.campos[v.campo] ?? "" : v.literal);

  /** Executa um passo do roteiro com as mesmas travas das ferramentas. */
  const passoRoteiro = async (p: PassoRoteiro, item: ItemPlano) => {
    await preparar();
    if (p.acao === "navegar") {
      const url = bot.urls[p.destino] ?? p.destino;
      if (!urlPermitida(url, bot)) throw new Error("endereço fora dos domínios do bot");
      ex.registrar("acao", `⚡ Abriu ${urlSegura(url)}`);
      await pagina().goto(url, { waitUntil: "domcontentloaded" });
    } else if (p.acao === "clicar") {
      const nome = valorDe(p.nome, item);
      const loc = await localizar(p.papel, nome);
      if (p.intencao === "gravar") await confirmarGravacao(`clicar em "${nome}"`);
      ex.registrar("acao", `⚡ Clicou em "${nome}"`);
      await loc.click({ timeout: 10_000 });
    } else if (p.acao === "digitar") {
      const loc = await localizar(p.papel, p.nome);
      if ((await infoElemento(loc)).sensivel) throw new Error(`o campo "${p.nome}" é sensível (senha/código)`);
      const texto = valorDe(p.valor, item);
      ex.registrar("acao", `⚡ Preencheu "${p.nome}": ${texto.length > 200 ? `${texto.slice(0, 200)}…` : texto}`);
      await loc.fill(texto, { timeout: 10_000 });
      if (p.enviar) {
        await confirmarGravacao(`enviar o campo ${p.nome}`);
        await loc.press("Enter");
      }
    } else if (p.acao === "selecionar") {
      const loc = await localizar(p.papel, p.nome);
      const valores = p.valores.map((v) => valorDe(v, item));
      ex.registrar("acao", `⚡ Selecionou em "${p.nome}": ${valores.join(", ")}`);
      await loc.selectOption(valores, { timeout: 10_000 });
    } else {
      if (p.tecla === "Enter") await confirmarGravacao("pressionar Enter");
      ex.registrar("acao", `⚡ Pressionou ${p.tecla}`);
      await pagina().keyboard.press(p.tecla);
    }
    await pagina().waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
    await pagina().waitForTimeout(250);
    await garantirSemLogin();
  };

  const devolverParaIa = (plano: ItemPlano[], i: number, urls: string[], motivo: string, inicio: number): string => {
    reproduzindo = false;
    ex.roteiroInfo = { usado: true, completo: false, itens: i, segundos: Math.round((Date.now() - inicio) / 1000), falha: motivo };
    ex.planoGravacao = plano.slice(i); // a IA assume daqui; a gravação nova vale para estes itens
    ex.gravacao = [];
    ex.inicioGravacao = nomeOuUrl(pagina().url());
    ex.registrar("aviso", `⚡ Roteiro parou no ${motivo}. A IA assume a partir do item ${i + 1}.`);
    const feitos = urls.map((u, k) => `Item ${k + 1} já gravado → ${u}`).join("\n") || "Nenhum item foi concluído pelo roteiro.";
    return `Plano APROVADO. O roteiro gravado executou ${i} item(ns) e PAROU: ${motivo}.
${feitos}
A página pode estar no meio do item ${i + 1}: leia a página e verifique se ele já foi gravado (para não duplicar). Depois execute manualmente, nesta ordem, só estes itens:
${JSON.stringify(plano.slice(i), null, 2)}`;
  };

  /**
   * Repete o roteiro gravado para cada item aprovado, sem IA. Se algo não bater
   * (elemento sumiu, URL inesperada), para e devolve o trabalho para a IA a partir daquele item.
   */
  const executarComRoteiro = async (roteiro: Roteiro, plano: ItemPlano[]): Promise<string> => {
    const compat = compativel(roteiro, plano);
    if (!compat.ok) {
      ex.roteiroInfo = { usado: false, completo: false, itens: 0, falha: `incompatível: ${compat.faltando}` };
      ex.registrar("aviso", `Roteiro gravado não serve para este plano (${compat.faltando}). A IA executa normalmente.`);
      return `Plano APROVADO. (O roteiro gravado não é compatível: ${compat.faltando}.) Execute exatamente estes itens:\n${JSON.stringify(plano, null, 2)}`;
    }
    const inicio = Date.now();
    const urls: string[] = [];
    ex.registrar("sistema", `⚡ Executando pelo roteiro gravado (${roteiro.passos.length} passos por item, sem IA).`);
    reproduzindo = true;
    try {
      for (const [i, item] of plano.entries()) {
        ex.registrar("narracao", `⚡ Item ${i + 1}/${plano.length}: ${item.titulo}`);
        for (const [j, p] of roteiro.passos.entries()) {
          try {
            await passoRoteiro(p, item);
          } catch (e) {
            if (e instanceof ExecucaoCancelada || e instanceof Bloqueio) throw e;
            return devolverParaIa(plano, i, urls, `item ${i + 1}, passo ${j + 1} (${p.acao}): ${(e as Error).message?.split("\n")[0]}`, inicio);
          }
        }
        const url = pagina().url();
        if (roteiro.urlEsperada && !new RegExp(roteiro.urlEsperada).test(new URL(url).pathname)) {
          return devolverParaIa(plano, i, urls, `item ${i + 1}: depois de gravar, a página foi ${urlSegura(url)} (esperado ${roteiro.urlEsperada})`, inicio);
        }
        urls.push(url);
        ex.registrar("sistema", `⚡ Item ${i + 1} gravado: ${urlSegura(url)}`);
      }
    } finally {
      reproduzindo = false;
    }
    const segundos = Math.round((Date.now() - inicio) / 1000);
    ex.roteiroInfo = { usado: true, completo: true, itens: plano.length, segundos };
    ex.planoGravacao = undefined; // nada a gravar: o roteiro fez tudo
    return `Plano APROVADO e JÁ EXECUTADO pelo roteiro gravado, sem IA (${plano.length} item(ns) em ${segundos}s):
${plano.map((it, k) => `${k + 1}. ${it.titulo} → ${urls[k]}`).join("\n")}
NÃO grave de novo. Apenas confira o resultado conforme o procedimento (ler_pagina/navegar) e chame concluir com os links.`;
  };

  return [
    {
      nome: "ler_pagina",
      leitura: true,
      descricao: "Lê a página atual (árvore de acessibilidade com refs como [ref=e12]). Campos sensíveis já vêm mascarados.",
      esquema: {},
      async executar() {
        await preparar();
        return snapshot();
      },
    },
    {
      nome: "navegar",
      descricao: "Abre um endereço. Use o NOME de uma URL do bot (ex.: inicio) ou uma URL completa dentro dos domínios do bot.",
      esquema: { destino: z.string().describe("nome da URL do bot ou URL completa") },
      async executar({ destino }: { destino: string }) {
        await preparar();
        const url = bot.urls[destino] ?? destino;
        if (!urlPermitida(url, bot)) throw new Bloqueio(`Endereço fora dos domínios permitidos do bot: ${urlSegura(url) || destino}`);
        ex.registrar("acao", `Abriu ${urlSegura(url)}`);
        await pagina().goto(url, { waitUntil: "domcontentloaded" });
        const res = await depoisDaAcao();
        gravar({ acao: "navegar", destino: bot.urls[destino] ? destino : url });
        return res;
      },
    },
    {
      nome: "clicar",
      descricao:
        "Clica num elemento pelo ref. 'intencao': navegar (abrir menu, link, aba, filtro) ou gravar (salvar, criar, enviar, excluir). Antes do plano aprovado só é permitido navegar.",
      esquema: {
        ref: z.string(),
        descricao: z.string().describe("o que está sendo clicado, em português (aparece para o usuário)"),
        intencao: z.enum(["navegar", "gravar"]),
      },
      async executar({ ref: r, descricao, intencao }: { ref: string; descricao: string; intencao: "navegar" | "gravar" }) {
        await preparar();
        const loc = ref(r);
        const info = await infoElemento(loc).catch(() => {
          throw new Bloqueio(`Elemento ${r} não encontrado. Leia a página de novo.`);
        });
        const gravacao = intencao === "gravar" || pareceGravacao(info);
        if (gravacao && !ex.aprovado) {
          ex.registrar("bloqueio", `Bloqueado antes da aprovação: clicar em "${info.texto || descricao}"`);
          throw new Bloqueio("Bloqueado: antes de o usuário aprovar o plano, só é permitido ler e navegar. Monte o plano com propor_plano.");
        }
        if (gravacao) await confirmarGravacao(descricao);
        const desc = descrever(r);
        ex.registrar("acao", `Clicou em ${descricao}`);
        await loc.click({ timeout: 10_000 });
        const res = await depoisDaAcao();
        if (desc) gravar({ acao: "clicar", ...desc, intencao: gravacao ? "gravar" : "navegar", urlDepois: pagina().url() });
        else if (ex.aprovado) ex.motivoSemRoteiro = "um elemento clicado não tinha nome acessível";
        return res;
      },
    },
    {
      nome: "digitar",
      descricao: "Preenche um campo pelo ref (substitui o conteúdo). Antes do plano aprovado, só em campos de busca/filtro. Nunca use para senhas ou códigos.",
      esquema: {
        ref: z.string(),
        texto: z.string(),
        descricao: z.string().describe("nome do campo, em português"),
        enviar: z.boolean().default(false).describe("pressiona Enter depois"),
      },
      async executar({ ref: r, texto, descricao, enviar }: { ref: string; texto: string; descricao: string; enviar: boolean }) {
        await preparar();
        const loc = ref(r);
        const info = await infoElemento(loc).catch(() => {
          throw new Bloqueio(`Elemento ${r} não encontrado. Leia a página de novo.`);
        });
        if (info.sensivel) {
          ex.registrar("bloqueio", `Bloqueado: tentativa de digitar em campo sensível (${descricao})`);
          throw new Bloqueio("Bloqueado: o robô nunca digita em campos de senha/código. Se o site pede login, quem faz é o usuário.");
        }
        if (!ex.aprovado && !info.busca) {
          throw new Bloqueio("Bloqueado: antes da aprovação do plano só é permitido digitar em campos de busca/filtro.");
        }
        const desc = descrever(r);
        ex.registrar("acao", `Preencheu "${descricao}": ${texto.length > 200 ? `${texto.slice(0, 200)}…` : texto}`);
        await loc.fill(texto, { timeout: 10_000 });
        if (enviar) {
          if (ex.aprovado) await confirmarGravacao(`enviar o campo ${descricao}`);
          await loc.press("Enter");
        }
        const res = await depoisDaAcao();
        if (desc) gravar({ acao: "digitar", ...desc, texto: String(texto), enviar: !!enviar });
        else if (ex.aprovado) ex.motivoSemRoteiro = "um campo preenchido não tinha nome acessível";
        return res;
      },
    },
    {
      nome: "selecionar",
      descricao: "Escolhe opção(ões) numa lista de seleção (<select>) pelo ref. Só depois do plano aprovado.",
      esquema: { ref: z.string(), valores: z.array(z.string()).min(1), descricao: z.string() },
      async executar({ ref: r, valores, descricao }: { ref: string; valores: string[]; descricao: string }) {
        await preparar();
        if (!ex.aprovado) throw new Bloqueio("Bloqueado: selecionar só depois de o usuário aprovar o plano.");
        const desc = descrever(r);
        ex.registrar("acao", `Selecionou em "${descricao}": ${valores.join(", ")}`);
        await ref(r).selectOption(valores, { timeout: 10_000 });
        const res = await depoisDaAcao();
        if (desc) gravar({ acao: "selecionar", ...desc, valores });
        else ex.motivoSemRoteiro = "uma lista não tinha nome acessível";
        return res;
      },
    },
    {
      nome: "pressionar_tecla",
      descricao: "Pressiona uma tecla na página (ex.: Escape, Tab, Enter, ArrowDown). Antes do plano aprovado, só teclas de navegação.",
      esquema: { tecla: z.string(), descricao: z.string() },
      async executar({ tecla, descricao }: { tecla: string; descricao: string }) {
        await preparar();
        if (!ex.aprovado && !TECLAS_LEITURA.has(tecla)) throw new Bloqueio("Bloqueado: antes da aprovação só teclas de navegação (Tab, Escape, setas…).");
        if (ex.aprovado && tecla === "Enter") await confirmarGravacao(descricao);
        ex.registrar("acao", `Pressionou ${tecla} (${descricao})`);
        await pagina().keyboard.press(tecla);
        const res = await depoisDaAcao();
        gravar({ acao: "tecla", tecla });
        return res;
      },
    },
    {
      nome: "esperar",
      leitura: true,
      descricao: "Espera alguns segundos (página carregando).",
      esquema: { segundos: z.number().min(0.5).max(30), motivo: z.string() },
      async executar({ segundos }: { segundos: number }) {
        await preparar();
        await pagina().waitForTimeout(segundos * 1000);
        return snapshot();
      },
    },
    {
      nome: "narrar",
      leitura: true,
      descricao: "Registra para o usuário, em uma frase curta em português, o que você está fazendo ou concluiu.",
      esquema: { texto: z.string().max(400) },
      async executar({ texto }: { texto: string }) {
        ex.registrar("narracao", texto);
        return "ok";
      },
    },
    {
      nome: "propor_plano",
      descricao:
        "Mostra ao usuário o plano de gravação (um item por registro a criar/alterar, com os valores EXATOS de cada campo) e espera a aprovação. Obrigatório antes de qualquer gravação. Retorna o plano aprovado (pode vir editado) ou o motivo da recusa.",
      esquema: {
        resumo: z.string().describe("o que será feito, em 1-2 frases"),
        itens: z
          .array(z.object({ titulo: z.string(), campos: z.record(z.string(), z.string()) }))
          .min(1),
      },
      async executar({ resumo, itens }: { resumo: string; itens: ItemPlano[] }) {
        await preparar();
        ex.plano = itens;
        ex.registrar("sistema", `Plano proposto com ${itens.length} item(ns). Aguardando aprovação.`);
        const r = await ex.aguardarUsuario({ tipo: "aprovacao", texto: resumo, resumo, plano: itens });
        if (!r.aprovado) {
          ex.registrar("usuario", `Plano recusado${r.texto ? `: ${r.texto}` : ""}`);
          return `O usuário RECUSOU o plano. ${r.texto ? `Comentário: "${r.texto}". ` : ""}Ajuste e proponha de novo, ou use perguntar_usuario.`;
        }
        ex.plano = r.plano ?? itens;
        ex.aprovado = true;
        ex.mudarEstado("executando");
        ex.registrar("usuario", "Plano aprovado.");
        ex.planoGravacao = ex.plano;
        ex.inicioGravacao = nomeOuUrl(pagina().url());
        if (ex.roteiro) return executarComRoteiro(ex.roteiro, ex.plano);
        return `Plano APROVADO. Execute exatamente estes itens, nesta ordem, e nada além:\n${JSON.stringify(ex.plano, null, 2)}`;
      },
    },
    {
      nome: "perguntar_usuario",
      descricao: "Faz uma pergunta ao usuário e espera a resposta (dúvida, tela inesperada, dado faltando, captcha).",
      esquema: { pergunta: z.string() },
      async executar({ pergunta }: { pergunta: string }) {
        await preparar();
        ex.registrar("sistema", `Pergunta ao usuário: ${pergunta}`);
        const r = await ex.aguardarUsuario({ tipo: "pergunta", texto: pergunta });
        ex.registrar("usuario", `Resposta: ${r.texto ?? (r.aprovado ? "sim" : "não")}`);
        return `Resposta do usuário: ${r.texto ?? (r.aprovado ? "sim" : "não")}`;
      },
    },
    {
      nome: "concluir",
      descricao: "Encerra a tarefa com um resumo do que foi feito e links/IDs criados. Use depois de conferir o resultado.",
      esquema: { sucesso: z.boolean(), resumo: z.string(), links: z.array(z.string()).default([]) },
      async executar({ sucesso, resumo, links }: { sucesso: boolean; resumo: string; links: string[] }) {
        ex.resultado = { sucesso: !!sucesso, resumo: String(resumo ?? ""), links: Array.isArray(links) ? links.map(String) : [] };
        ex.registrar("sistema", `Concluído${sucesso ? "" : " com problemas"}: ${resumo}`);
        ex.finalizar(sucesso ? "concluida" : "falhou", sucesso ? undefined : resumo);
        return "Execução encerrada. Não chame mais ferramentas.";
      },
    },
  ];
}
