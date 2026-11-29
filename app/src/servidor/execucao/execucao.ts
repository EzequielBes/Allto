import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import type { Bot } from "../bots/registro.js";
import type { SessaoBot } from "../navegador/pool.js";
import type { AcaoGravada, Roteiro } from "./roteiro.js";

export type EstadoExecucao =
  | "preparando"
  | "estudando"
  | "aguardando_aprovacao"
  | "executando"
  | "aguardando_usuario"
  | "pausada"
  | "concluida"
  | "falhou"
  | "cancelada";

export const ESTADOS_FINAIS: EstadoExecucao[] = ["concluida", "falhou", "cancelada"];

export type TipoPasso = "acao" | "narracao" | "pensamento" | "sistema" | "aviso" | "bloqueio" | "usuario";

export interface Passo {
  id: number;
  em: number;
  tipo: TipoPasso;
  texto: string;
}

export interface ItemPlano {
  titulo: string;
  campos: Record<string, string>;
}

export type TipoPendencia = "aprovacao" | "pergunta" | "login" | "confirmar_gravacao";

export interface Pendencia {
  tipo: TipoPendencia;
  texto: string;
  resumo?: string;
  plano?: ItemPlano[];
}

export interface RespostaUsuario {
  aprovado: boolean;
  plano?: ItemPlano[];
  texto?: string;
}

export class ExecucaoCancelada extends Error {
  constructor() {
    super("Execução cancelada pelo usuário.");
  }
}

/**
 * Uma execução de procedimento num bot. Guarda estado, linha do tempo (já mascarada)
 * e as pendências que dependem do usuário (aprovar plano, responder, login/2FA).
 */
export class Execucao extends EventEmitter {
  readonly id = randomBytes(6).toString("hex");
  readonly criadaEm = Date.now();
  estado: EstadoExecucao = "preparando";
  passos: Passo[] = [];
  plano?: ItemPlano[];
  aprovado = false;
  pendencia?: Pendencia;
  resultado?: { sucesso: boolean; resumo: string; links: string[] };
  erro?: string;
  /** Ações da IA depois da aprovação (memória), para propor um roteiro. */
  gravacao: Array<AcaoGravada & { urlDepois?: string }> = [];
  /** Itens do plano a que a gravação se refere (todos, ou a partir de onde o roteiro falhou). */
  planoGravacao?: ItemPlano[];
  /** Roteiro salvo para este procedimento (se houver). */
  roteiro?: Roteiro;
  roteiroInfo?: { usado: boolean; completo: boolean; itens: number; segundos?: number; falha?: string };
  roteiroProposto?: Roteiro;
  roteiroSalvo = false;
  /** Página (nome de URL do bot ou URL sem query) no momento da aprovação. */
  inicioGravacao?: string;
  motivoSemRoteiro?: string;
  readonly abort = new AbortController();
  private pausadaPeloUsuario = false;
  private estadoAntesDaEspera?: EstadoExecucao;
  private resolver?: (r: RespostaUsuario) => void;
  private retomarPausa?: () => void;
  private contador = 0;

  constructor(
    readonly bot: Bot,
    readonly sessao: SessaoBot,
    readonly procedimento: { nome: string; texto: string },
    readonly documento: { nome: string; texto: string } | undefined,
  ) {
    super();
  }

  get finalizada(): boolean {
    return ESTADOS_FINAIS.includes(this.estado);
  }

  registrar(tipo: TipoPasso, texto: string): void {
    const passo: Passo = { id: ++this.contador, em: Date.now(), tipo, texto: texto.slice(0, 2000) };
    this.passos.push(passo);
    this.emit("passo", passo);
    this.emitirResumo();
  }

  mudarEstado(novo: EstadoExecucao): void {
    if (this.finalizada || this.estado === novo) return;
    this.estado = novo;
    // Robô só controla o navegador quando está trabalhando; nas esperas, o controle é seu.
    this.sessao.controle = novo === "estudando" || novo === "executando" ? "robo" : "usuario";
    this.sessao.atualizarResumo();
    this.emitirResumo();
  }

  emitirResumo(): void {
    this.emit("mudou", this.resumo());
  }

  /** Bloqueia até o usuário responder. Usado por plano, perguntas, login/2FA e confirmações. */
  aguardarUsuario(p: Pendencia): Promise<RespostaUsuario> {
    this.verificarCancelamento();
    this.estadoAntesDaEspera = this.estado === "aguardando_usuario" || this.estado === "aguardando_aprovacao" ? this.estadoAntesDaEspera : this.estado;
    this.pendencia = p;
    this.mudarEstado(p.tipo === "aprovacao" ? "aguardando_aprovacao" : "aguardando_usuario");
    this.emit("precisa_usuario", p);
    return new Promise<RespostaUsuario>((ok, falha) => {
      const cancelar = () => falha(new ExecucaoCancelada());
      this.abort.signal.addEventListener("abort", cancelar, { once: true });
      this.resolver = (r) => {
        this.abort.signal.removeEventListener("abort", cancelar);
        this.pendencia = undefined;
        this.resolver = undefined;
        this.mudarEstado(this.estadoAntesDaEspera ?? "executando");
        ok(r);
      };
    });
  }

  /** Resolve a pendência atual (vinda da tela). Retorna false se não havia pendência. */
  responder(r: RespostaUsuario): boolean {
    if (!this.resolver) return false;
    this.resolver(r);
    return true;
  }

  pausar(): void {
    if (this.finalizada || this.pausadaPeloUsuario) return;
    this.pausadaPeloUsuario = true;
    this.registrar("usuario", "Execução pausada pelo usuário.");
    if (!this.pendencia) this.mudarEstado("pausada");
    this.sessao.controle = "usuario";
    this.sessao.atualizarResumo();
  }

  retomar(): void {
    if (!this.pausadaPeloUsuario) return;
    this.pausadaPeloUsuario = false;
    this.registrar("usuario", "Execução retomada.");
    if (!this.pendencia) this.mudarEstado(this.aprovado ? "executando" : "estudando");
    this.retomarPausa?.();
    this.retomarPausa = undefined;
  }

  get pausada(): boolean {
    return this.pausadaPeloUsuario;
  }

  cancelar(motivo = "Cancelada pelo usuário."): void {
    if (this.finalizada) return;
    this.registrar("usuario", motivo);
    this.abort.abort();
    this.retomarPausa?.();
    this.finalizar("cancelada");
  }

  verificarCancelamento(): void {
    if (this.abort.signal.aborted) throw new ExecucaoCancelada();
  }

  /** Chamado antes de cada ação do robô: respeita pausa e cancelamento. */
  async pontoDeControle(): Promise<void> {
    this.verificarCancelamento();
    if (this.pausadaPeloUsuario) {
      await new Promise<void>((ok) => (this.retomarPausa = ok));
      this.verificarCancelamento();
    }
  }

  finalizar(estado: "concluida" | "falhou" | "cancelada", erro?: string): void {
    if (this.finalizada) return;
    if (erro) this.erro = erro;
    this.pendencia = undefined;
    this.estado = estado;
    this.sessao.controle = "usuario";
    this.sessao.atualizarResumo();
    this.emitirResumo();
    this.emit("fim", this.resumo());
  }

  resumo() {
    return {
      id: this.id,
      botId: this.bot.id,
      procedimento: this.procedimento.nome,
      documento: this.documento?.nome,
      estado: this.estado,
      pausada: this.pausadaPeloUsuario,
      criadaEm: this.criadaEm,
      aprovado: this.aprovado,
      plano: this.plano,
      pendencia: this.pendencia,
      resultado: this.resultado,
      erro: this.erro,
      roteiro: {
        disponivel: !!this.roteiro,
        ...this.roteiroInfo,
        proposto: !!this.roteiroProposto,
        salvo: this.roteiroSalvo,
        passosPropostos: this.roteiroProposto?.passos.length,
        motivoSemRoteiro: this.motivoSemRoteiro,
      },
      passos: this.passos.length,
    };
  }
}
