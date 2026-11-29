import { EventEmitter } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Bot } from "../bots/registro.js";
import type { PoolNavegador } from "../navegador/pool.js";
import type { Cerebro } from "../cerebro/tipos.js";
import { promptSistema, promptUsuario } from "../cerebro/prompt.js";
import { Execucao, ExecucaoCancelada } from "./execucao.js";
import { criarFerramentas } from "./ferramentas.js";
import { carregarRoteiro, extrairRoteiro, salvarRoteiro } from "./roteiro.js";

/** Cria, acompanha e registra as execuções (uma ativa por bot). */
export class GerenciadorExecucoes extends EventEmitter {
  private readonly execucoes = new Map<string, Execucao>();

  constructor(
    private readonly pool: PoolNavegador,
    private readonly cerebros: Record<string, Cerebro>,
    private readonly pastaExecucoes?: string,
    private readonly pastaBots?: string,
  ) {
    super();
    this.setMaxListeners(100);
  }

  obter(id: string): Execucao | undefined {
    return this.execucoes.get(id);
  }

  lista() {
    return [...this.execucoes.values()].sort((a, b) => b.criadaEm - a.criadaEm).slice(0, 50).map((e) => e.resumo());
  }

  ativaDoBot(botId: string): Execucao | undefined {
    return [...this.execucoes.values()].find((e) => e.bot.id === botId && !e.finalizada);
  }

  async iniciar(
    bot: Bot,
    procedimento: { nome: string; texto: string },
    documento?: { nome: string; texto: string },
  ): Promise<Execucao> {
    if (this.ativaDoBot(bot.id)) throw new Error("Este bot já tem uma execução em andamento.");
    const cerebro = this.cerebros[bot.cerebro];
    if (!cerebro) throw new Error(`Cérebro "${bot.cerebro}" não está disponível nesta versão.`);
    const sessao = await this.pool.abrir(bot);
    const ex = new Execucao(bot, sessao, procedimento, documento);
    if (this.pastaBots) ex.roteiro = await carregarRoteiro(this.pastaBots, bot.id, procedimento.nome);
    this.execucoes.set(ex.id, ex);
    ex.on("mudou", (r) => this.emit("execucao", r));
    ex.on("passo", (p) => this.emit("passo", { execucaoId: ex.id, botId: bot.id, passo: p }));
    ex.on("precisa_usuario", (p) => this.emit("precisa_usuario", { execucaoId: ex.id, botId: bot.id, pendencia: p }));
    ex.once("fim", () => {
      this.proporRoteiro(ex);
      void this.registrarLog(ex);
    });

    ex.registrar("sistema", `Execução iniciada: ${procedimento.nome}${documento ? ` com ${documento.nome}` : ""} (cérebro: ${cerebro.nome}).`);
    ex.mudarEstado("estudando");
    void cerebro
      .executar(ex, criarFerramentas(ex), { sistema: promptSistema(ex), usuario: promptUsuario(ex) })
      .catch((e) => {
        if (e instanceof ExecucaoCancelada || ex.finalizada) return;
        ex.registrar("aviso", `Erro: ${(e as Error).message?.split("\n")[0] ?? e}`);
        ex.finalizar("falhou", (e as Error).message?.split("\n")[0]);
      });
    return ex;
  }

  /** Depois de uma execução concluída feita pela IA, prepara um roteiro (só é salvo com o ok do usuário). */
  private proporRoteiro(ex: Execucao): void {
    if (ex.estado !== "concluida" || !ex.planoGravacao?.length) return;
    if (ex.motivoSemRoteiro) return;
    const { roteiro, motivo } = extrairRoteiro(ex.procedimento.nome, ex.gravacao, ex.planoGravacao, ex.inicioGravacao);
    if (roteiro) ex.roteiroProposto = roteiro;
    else ex.motivoSemRoteiro = motivo;
    ex.gravacao = []; // valores reais do documento saem da memória
    ex.emitirResumo();
  }

  async salvarRoteiroProposto(id: string): Promise<void> {
    const ex = this.execucoes.get(id);
    if (!ex?.roteiroProposto || !this.pastaBots) throw new Error("Não há roteiro para salvar nesta execução.");
    await salvarRoteiro(this.pastaBots, ex.bot.id, ex.roteiroProposto);
    ex.roteiroProposto = undefined;
    ex.roteiroSalvo = true;
    ex.emitirResumo();
  }

  /** Log local (fora do git) com a linha do tempo já mascarada. */
  private async registrarLog(ex: Execucao): Promise<void> {
    if (!this.pastaExecucoes) return;
    const dia = new Date(ex.criadaEm).toISOString().slice(0, 10);
    const arq = path.join(this.pastaExecucoes, `${dia}-${ex.bot.id}-${ex.procedimento.nome}-${ex.id}.md`);
    const linhas = [
      `# ${ex.bot.nome} — ${ex.procedimento.nome}`,
      "",
      `- Início: ${new Date(ex.criadaEm).toLocaleString("pt-BR")}`,
      `- Documento: ${ex.documento?.nome ?? "—"}`,
      `- Estado final: ${ex.estado}${ex.erro ? ` (${ex.erro})` : ""}`,
      ex.resultado ? `- Resultado: ${ex.resultado.resumo}` : "",
      ...(ex.resultado?.links ?? []).map((l) => `  - ${l}`),
      "",
      "## Plano aprovado",
      ex.aprovado && ex.plano ? "```json\n" + JSON.stringify(ex.plano, null, 2) + "\n```" : "(nenhum)",
      "",
      "## Linha do tempo",
      ...ex.passos.map((p) => `- ${new Date(p.em).toLocaleTimeString("pt-BR")} [${p.tipo}] ${p.texto.replace(/\n/g, " ")}`),
      "",
    ];
    await mkdir(this.pastaExecucoes, { recursive: true });
    await writeFile(arq, linhas.join("\n"), "utf8").catch(() => undefined);
  }

  async fechar(): Promise<void> {
    for (const e of this.execucoes.values()) if (!e.finalizada) e.cancelar("App encerrado.");
  }
}
