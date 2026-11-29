/** Conexão WebSocket única com o servidor local, com reconexão automática. */
export type Sessao = {
  botId: string;
  estado: "abrindo" | "login" | "2fa" | "logado" | "encerrada";
  controle: "usuario" | "robo";
  url: string;
  abertaEm: number;
  expiraEm: number;
  bloqueios: number;
};

type Ouvinte = (msg: any) => void;
type OuvinteQuadro = (jpeg: Blob) => void;

class Conexao {
  private ws?: WebSocket;
  private ouvintes = new Set<Ouvinte>();
  private ouvintesQuadro = new Set<OuvinteQuadro>();
  private botAssinado?: string;
  private ultimoQuadro?: Blob;

  conectar() {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.binaryType = "blob";
    ws.onopen = () => {
      if (this.botAssinado) ws.send(JSON.stringify({ t: "assinar", botId: this.botAssinado }));
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof Blob) {
        this.ultimoQuadro = ev.data;
        for (const f of this.ouvintesQuadro) f(ev.data);
      }
      else {
        const msg = JSON.parse(ev.data);
        for (const f of this.ouvintes) f(msg);
      }
    };
    ws.onclose = () => setTimeout(() => this.conectar(), 1500);
    this.ws = ws;
  }

  assinar(botId: string | undefined) {
    if (botId !== this.botAssinado) this.ultimoQuadro = undefined;
    this.botAssinado = botId;
    if (botId && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "assinar", botId }));
  }

  entrada(e: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "entrada", e }));
  }

  ouvir(f: Ouvinte) {
    this.ouvintes.add(f);
    return () => void this.ouvintes.delete(f);
  }

  ouvirQuadros(f: OuvinteQuadro) {
    this.ouvintesQuadro.add(f);
    if (this.ultimoQuadro) f(this.ultimoQuadro);
    return () => void this.ouvintesQuadro.delete(f);
  }
}

export const conexao = new Conexao();

export async function api<T = any>(rota: string, metodo = "GET", corpo?: unknown): Promise<T> {
  const r = await fetch(rota, {
    method: metodo,
    headers: corpo !== undefined || metodo !== "GET" ? { "content-type": "application/json" } : {},
    body: metodo === "GET" ? undefined : JSON.stringify(corpo ?? {}),
    credentials: "same-origin",
  });
  if (r.status === 401) throw new Error("Sessão do app expirou: abra de novo o link mostrado no terminal.");
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro ?? `Erro ${r.status}`);
  return r.json();
}
