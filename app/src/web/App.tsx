import { useEffect, useMemo, useState } from "react";
import { api, conexao, type Sessao } from "./conexao";
import { VistaAoVivo } from "./VistaAoVivo";

type BotResumo = { id: string; nome: string; cerebro: string; urls: string[]; sessao: Sessao | null };

const ROTULO_ESTADO: Record<string, string> = {
  abrindo: "Abrindo…",
  login: "Precisa de login",
  "2fa": "Precisa do código 2FA",
  logado: "Logado",
  encerrada: "Sem sessão",
};

function avisar(titulo: string, corpo: string) {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.18);
  } catch {
    /* sem áudio */
  }
  if ("Notification" in window && Notification.permission === "granted" && document.visibilityState !== "visible") {
    new Notification(titulo, { body: corpo, tag: "allauto" });
  }
}

export function App() {
  const [bots, setBots] = useState<BotResumo[]>([]);
  const [sessoes, setSessoes] = useState<Record<string, Sessao>>({});
  const [selecionado, setSelecionado] = useState<string>();
  const [erro, setErro] = useState<string>();
  const [avisos, setAvisos] = useState<string[]>([]);

  const carregar = () =>
    api<BotResumo[]>("/api/bots")
      .then((b) => {
        setBots(b);
        setSelecionado((s) => s ?? b[0]?.id);
      })
      .catch((e) => setErro(String(e.message ?? e)));

  useEffect(() => {
    carregar();
    conexao.conectar();
    if ("Notification" in window && Notification.permission === "default") void Notification.requestPermission();
    return conexao.ouvir((m) => {
      if (m.t === "sessoes") setSessoes(Object.fromEntries((m.lista as Sessao[]).map((s) => [s.botId, s])));
      if (m.t === "estado" && (m.estado === "login" || m.estado === "2fa")) {
        avisar("allAuto precisa de você", `${m.botId}: ${ROTULO_ESTADO[m.estado]}`);
      }
      if (m.t === "aviso" && m.tipo === "dominio_bloqueado") {
        setAvisos((a) => [`Navegação bloqueada (fora dos domínios do bot): ${m.url}`, ...a].slice(0, 5));
      }
    });
  }, []);

  useEffect(() => conexao.assinar(selecionado), [selecionado]);

  const pendentes = Object.values(sessoes).filter((s) => s.estado === "login" || s.estado === "2fa").length;
  useEffect(() => {
    document.title = pendentes ? `(${pendentes}) allAuto — precisa de você` : "allAuto";
  }, [pendentes]);

  const bot = useMemo(() => bots.find((b) => b.id === selecionado), [bots, selecionado]);
  const sessao = selecionado ? sessoes[selecionado] : undefined;

  const acao = async (f: () => Promise<unknown>) => {
    setErro(undefined);
    try {
      await f();
    } catch (e: any) {
      setErro(String(e.message ?? e));
    }
  };

  return (
    <div className="app">
      <aside className="lateral">
        <h1>allAuto</h1>
        <p className="sub">Robôs locais · sessões só na memória</p>
        <ul className="bots">
          {bots.map((b) => {
            const s = sessoes[b.id];
            const estado = s?.estado ?? "encerrada";
            return (
              <li key={b.id} className={b.id === selecionado ? "ativo" : ""} onClick={() => setSelecionado(b.id)}>
                <span className={`ponto ${estado}`} />
                <div>
                  <strong>{b.nome}</strong>
                  <small>{ROTULO_ESTADO[estado]}</small>
                </div>
              </li>
            );
          })}
          {!bots.length && <li className="vazio">Nenhum bot em <code>bots/</code></li>}
        </ul>
      </aside>

      <main className="principal">
        {erro && <div className="erro">{erro}</div>}
        {avisos.map((a, i) => (
          <div key={i} className="aviso" onClick={() => setAvisos((x) => x.filter((_, j) => j !== i))}>
            {a}
          </div>
        ))}
        {bot ? (
          <>
            <header className="topo">
              <div>
                <h2>{bot.nome}</h2>
                <small>{sessao ? `${ROTULO_ESTADO[sessao.estado]} · ${sessao.url}` : "Sem sessão aberta"}</small>
              </div>
              <div className="botoes">
                {!sessao ? (
                  <button className="primario" onClick={() => acao(() => api(`/api/bots/${bot.id}/abrir`, "POST"))}>
                    Abrir sessão
                  </button>
                ) : (
                  <>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const url = e.target.value;
                        e.target.value = "";
                        if (url) void acao(() => api(`/api/bots/${bot.id}/ir`, "POST", { url }));
                      }}
                    >
                      <option value="">Ir para…</option>
                      {bot.urls.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                    <button onClick={() => acao(() => api(`/api/bots/${bot.id}/encerrar`, "POST"))}>Encerrar sessão</button>
                  </>
                )}
              </div>
            </header>
            {sessao ? (
              <VistaAoVivo sessao={sessao} />
            ) : (
              <div className="placeholder">
                Abra a sessão: o navegador do robô roda invisível, sem usar seu mouse ou teclado. Você acompanha e faz o login por aqui.
              </div>
            )}
          </>
        ) : (
          <div className="placeholder">Crie um bot em <code>bots/&lt;nome&gt;/bot.yaml</code>.</div>
        )}
      </main>
    </div>
  );
}
