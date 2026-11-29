import { EventEmitter } from "node:events";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Bot } from "../bots/registro.js";
import { detectar, urlPermitida, urlSegura, type EstadoPagina } from "./guarda.js";

export type EstadoSessao = "abrindo" | "login" | "2fa" | "logado" | "encerrada";
export type Controle = "usuario" | "robo";

export interface ResumoSessao {
  botId: string;
  estado: EstadoSessao;
  controle: Controle;
  url: string; // sem query/fragmento
  titulo: string;
  abertaEm: number;
  expiraEm: number;
  bloqueios: number;
}

export interface Quadro {
  botId: string;
  jpeg: Buffer;
  largura: number;
  altura: number;
}

const VIEWPORT = { width: 1366, height: 800 };

/**
 * Uma sessão por bot: BrowserContext próprio, só em memória (sem storageState,
 * sem userDataDir). Fechou o contexto, a sessão some.
 */
export class SessaoBot {
  readonly abertaEm = Date.now();
  ultimoUso = Date.now();
  estado: EstadoSessao = "abrindo";
  controle: Controle = "usuario";
  bloqueios = 0;
  /** Última inspeção de login/2FA funcionou? Se não, nada da página vai para a IA. */
  inspecaoOk = false;
  pagina!: Page;
  private telemetria?: NodeJS.Timeout;
  private parandoScreencast?: Promise<unknown>;
  private ultimoQuadro?: Quadro;

  constructor(
    readonly bot: Bot,
    readonly contexto: BrowserContext,
    private readonly eventos: EventEmitter,
  ) {}

  async iniciar(): Promise<void> {
    // Bloqueia navegação principal para fora dos domínios do bot (inclui redirecionamentos).
    await this.contexto.route("**/*", async (rota) => {
      const req = rota.request();
      if (req.isNavigationRequest() && req.frame() === req.frame().page().mainFrame() && !urlPermitida(req.url(), this.bot)) {
        this.bloqueios++;
        this.eventos.emit("aviso", { botId: this.bot.id, tipo: "dominio_bloqueado", url: urlSegura(req.url()) });
        await rota.abort("blockedbyclient");
        // Não deixa a página parada na tela de erro do Chromium: volta para onde estava.
        const pagina = req.frame().page();
        setTimeout(() => {
          if (!pagina.isClosed() && pagina.url().startsWith("chrome-error://")) void pagina.goBack().catch(() => undefined);
        }, 300);
        return;
      }
      await rota.continue();
    });
    this.contexto.on("page", (p) => void this.trocarPagina(p));
    const pagina = await this.contexto.newPage();
    await this.trocarPagina(pagina);
    this.telemetria = setInterval(() => void this.atualizarEstado(), 1500);
    await pagina.goto(this.bot.urls.inicio, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    await this.atualizarEstado();
  }

  /** Popups de SSO viram a página ativa; ao fecharem, volta para a anterior. */
  private async trocarPagina(p: Page): Promise<void> {
    if (this.pagina === p) return;
    const anterior = this.pagina;
    if (anterior) await this.pararScreencast(anterior);
    this.pagina = p;
    await p.setViewportSize(VIEWPORT).catch(() => undefined);
    p.on("close", () => {
      const restantes = this.contexto.pages().filter((x) => !x.isClosed());
      if (this.pagina === p && restantes.length) void this.trocarPagina(restantes[restantes.length - 1]);
    });
    p.on("framenavigated", (f) => {
      if (f === p.mainFrame()) void this.atualizarEstado();
    });
    await p.screencast
      .start({
        quality: 70,
        size: VIEWPORT,
        onFrame: ({ data, viewportWidth, viewportHeight }) => {
          if (this.pagina !== p) return;
          this.ultimoQuadro = { botId: this.bot.id, jpeg: data, largura: viewportWidth, altura: viewportHeight };
          this.eventos.emit("quadro", this.ultimoQuadro);
        },
      })
      .catch(() => undefined);
  }

  private async pararScreencast(p: Page): Promise<void> {
    if (p.isClosed()) return;
    this.parandoScreencast = p.screencast.stop().catch(() => undefined);
    await this.parandoScreencast;
  }

  quadroAtual(): Quadro | undefined {
    return this.ultimoQuadro;
  }

  async atualizarEstado(): Promise<void> {
    if (this.estado === "encerrada" || !this.pagina || this.pagina.isClosed()) return;
    let det: { estado: EstadoPagina };
    try {
      det = await detectar(this.pagina, this.bot);
      this.inspecaoOk = true;
    } catch {
      this.inspecaoOk = false; // falha fechado: quem depende disso (snapshot) não prossegue
      return;
    }
    const novo: EstadoSessao = det.estado === "normal" ? "logado" : det.estado;
    if (novo !== this.estado) {
      const anterior = this.estado;
      this.estado = novo;
      this.eventos.emit("estado", { botId: this.bot.id, anterior, estado: novo });
    }
    this.eventos.emit("sessao", this.resumo());
  }

  atualizarResumo(): void {
    this.eventos.emit("sessao", this.resumo());
  }

  /** Espera a página sair de login/2FA (o usuário resolve pela tela ao vivo). */
  async aguardarLogado(sinal: AbortSignal, intervaloMs = 500): Promise<void> {
    let seguidas = 0;
    while (!sinal.aborted && this.estado !== "encerrada") {
      await this.atualizarEstado();
      seguidas = this.estado === "logado" ? seguidas + 1 : 0;
      if (seguidas >= 2) return;
      await new Promise((r) => setTimeout(r, intervaloMs));
    }
  }

  resumo(): ResumoSessao {
    const pag = this.pagina && !this.pagina.isClosed() ? this.pagina : undefined;
    return {
      botId: this.bot.id,
      estado: this.estado,
      controle: this.controle,
      url: pag ? urlSegura(pag.url()) : "",
      titulo: "",
      abertaEm: this.abertaEm,
      expiraEm: this.ultimoUso + this.bot.sessao_horas * 3600_000,
      bloqueios: this.bloqueios,
    };
  }

  async encerrar(): Promise<void> {
    if (this.estado === "encerrada") return;
    this.estado = "encerrada";
    clearInterval(this.telemetria);
    await this.contexto.close().catch(() => undefined);
    this.eventos.emit("sessao", this.resumo());
  }
}

export class PoolNavegador extends EventEmitter {
  private navegador?: Browser;
  private readonly sessoes = new Map<string, SessaoBot>();
  private readonly relogio: NodeJS.Timeout;

  constructor(private readonly opcoes: { headless?: boolean } = {}) {
    super();
    this.setMaxListeners(100);
    this.relogio = setInterval(() => void this.expirar(), 60_000);
  }

  private async obterNavegador(): Promise<Browser> {
    if (!this.navegador || !this.navegador.isConnected()) {
      // Playwright conversa com o Chromium por pipe: nenhuma porta de depuração aberta.
      this.navegador = await chromium.launch({
        headless: this.opcoes.headless ?? true,
        args: ["--disable-extensions", "--no-first-run", "--disable-sync", "--password-store=basic"],
      });
    }
    return this.navegador;
  }

  sessao(botId: string): SessaoBot | undefined {
    const s = this.sessoes.get(botId);
    return s && s.estado !== "encerrada" ? s : undefined;
  }

  async abrir(bot: Bot): Promise<SessaoBot> {
    const existente = this.sessao(bot.id);
    if (existente) return existente;
    const nav = await this.obterNavegador();
    const contexto = await nav.newContext({
      viewport: VIEWPORT,
      acceptDownloads: false,
      serviceWorkers: "block",
      locale: "pt-BR",
    });
    const s = new SessaoBot(bot, contexto, this);
    this.sessoes.set(bot.id, s);
    await s.iniciar();
    return s;
  }

  async encerrar(botId: string): Promise<void> {
    const s = this.sessoes.get(botId);
    if (!s) return;
    this.sessoes.delete(botId);
    await s.encerrar();
  }

  resumos(): ResumoSessao[] {
    return [...this.sessoes.values()].filter((s) => s.estado !== "encerrada").map((s) => s.resumo());
  }

  private async expirar(): Promise<void> {
    for (const s of this.sessoes.values()) {
      if (Date.now() > s.ultimoUso + s.bot.sessao_horas * 3600_000) await this.encerrar(s.bot.id);
    }
  }

  async fechar(): Promise<void> {
    clearInterval(this.relogio);
    for (const id of [...this.sessoes.keys()]) await this.encerrar(id);
    await this.navegador?.close().catch(() => undefined);
  }
}
