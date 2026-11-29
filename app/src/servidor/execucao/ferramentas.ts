import { z, type ZodRawShape } from "zod";
import type { Locator, Page } from "playwright";
import { mascarar, urlPermitida, urlSegura, valoresSensiveis } from "../navegador/guarda.js";
import type { Execucao, ItemPlano } from "./execucao.js";
import { JS_INFO_ELEMENTO } from "../navegador/scripts.js";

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
        return depoisDaAcao();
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
        ex.registrar("acao", `Clicou em ${descricao}`);
        await loc.click({ timeout: 10_000 });
        return depoisDaAcao();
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
        ex.registrar("acao", `Preencheu "${descricao}": ${texto.length > 200 ? `${texto.slice(0, 200)}…` : texto}`);
        await loc.fill(texto, { timeout: 10_000 });
        if (enviar) {
          if (ex.aprovado) await confirmarGravacao(`enviar o campo ${descricao}`);
          await loc.press("Enter");
        }
        return depoisDaAcao();
      },
    },
    {
      nome: "selecionar",
      descricao: "Escolhe opção(ões) numa lista de seleção (<select>) pelo ref. Só depois do plano aprovado.",
      esquema: { ref: z.string(), valores: z.array(z.string()).min(1), descricao: z.string() },
      async executar({ ref: r, valores, descricao }: { ref: string; valores: string[]; descricao: string }) {
        await preparar();
        if (!ex.aprovado) throw new Bloqueio("Bloqueado: selecionar só depois de o usuário aprovar o plano.");
        ex.registrar("acao", `Selecionou em "${descricao}": ${valores.join(", ")}`);
        await ref(r).selectOption(valores, { timeout: 10_000 });
        return depoisDaAcao();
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
        return depoisDaAcao();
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
