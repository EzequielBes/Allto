import { useEffect, useMemo, useState } from "react";
import { api, conexao, type Sessao } from "./conexao";
import { VistaAoVivo } from "./VistaAoVivo";
import { PainelExecucao, ROTULO_EXECUCAO, type Passo, type ResumoExecucao } from "./PainelExecucao";
import { EditorBot } from "./EditorBot";
import { EditorProcedimentos } from "./EditorProcedimentos";

type BotResumo = { id: string; nome: string; cerebro: string; urls: string[]; sessao: Sessao | null };

const ROTULO_ESTADO: Record<string, string> = {
  abrindo: "Abrindo…",
  login: "Precisa de login",
  "2fa": "Precisa do código 2FA",
  logado: "Logado",
  encerrada: "Sem sessão",
};
const FINAIS = ["concluida", "falhou", "cancelada"];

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
  const [execucoes, setExecucoes] = useState<Record<string, ResumoExecucao>>({});
  const [passos, setPassos] = useState<Record<string, Passo[]>>({});
  const [selecionado, setSelecionado] = useState<string>();
  const [execSelecionada, setExecSelecionada] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string>();
  const [avisos, setAvisos] = useState<string[]>([]);
  const [aba, setAba] = useState<"tarefas" | "procedimentos" | "configurar">("tarefas");
  const [criandoBot, setCriandoBot] = useState(false);

  const carregar = () =>
    api<BotResumo[]>("/api/bots")
      .then((b) => {
        setBots(b);
        setSelecionado((s) => (s && b.some((x) => x.id === s) ? s : b[0]?.id));
      })
      .catch((e) => setErro(String(e.message ?? e)));

  const carregarPassos = (id: string) =>
    api<ResumoExecucao & { linhaDoTempo: Passo[] }>(`/api/execucoes/${id}`).then((d) => setPassos((p) => ({ ...p, [id]: d.linhaDoTempo })));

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
      if (m.t === "execucoes") {
        setExecucoes(Object.fromEntries((m.lista as ResumoExecucao[]).map((e) => [e.id, e])));
        setExecSelecionada((sel) => {
          const novo = { ...sel };
          for (const e of [...(m.lista as ResumoExecucao[])].reverse()) novo[e.botId] ??= e.id;
          return novo;
        });
        for (const e of m.lista as ResumoExecucao[]) void carregarPassos(e.id);
      }
      if (m.t === "execucao") {
        const e = m.execucao as ResumoExecucao;
        setExecucoes((x) => ({ ...x, [e.id]: e }));
        if (!FINAIS.includes(e.estado)) setExecSelecionada((s) => (s[e.botId] === e.id ? s : { ...s, [e.botId]: e.id }));
      }
      if (m.t === "passo") {
        setPassos((p) => {
          const lista = p[m.execucaoId] ?? [];
          if (lista.some((x) => x.id === m.passo.id)) return p;
          return { ...p, [m.execucaoId]: [...lista, m.passo] };
        });
      }
      if (m.t === "precisa_usuario") {
        const tipo = m.pendencia?.tipo;
        const rotulo = tipo === "aprovacao" ? "aprovar o plano" : tipo === "login" ? "fazer login/2FA" : tipo === "confirmar_gravacao" ? "confirmar gravação" : "responder uma pergunta";
        avisar("allAuto precisa de você", `${m.botId}: ${rotulo}`);
      }
    });
  }, []);

  useEffect(() => {
    conexao.assinar(selecionado);
  }, [selecionado]);

  const pendentes =
    Object.values(sessoes).filter((s) => s.estado === "login" || s.estado === "2fa").length +
    Object.values(execucoes).filter((e) => e.pendencia && !FINAIS.includes(e.estado)).length;
  useEffect(() => {
    document.title = pendentes ? `(${pendentes}) allAuto — precisa de você` : "allAuto";
  }, [pendentes]);

  const bot = useMemo(() => bots.find((b) => b.id === selecionado), [bots, selecionado]);
  const sessao = selecionado ? sessoes[selecionado] : undefined;
  const execucao = selecionado ? execucoes[execSelecionada[selecionado] ?? ""] : undefined;
  const historico = Object.values(execucoes)
    .filter((e) => e.botId === selecionado)
    .sort((a, b) => b.criadaEm - a.criadaEm);
  const execAtiva = execucao && !FINAIS.includes(execucao.estado) ? execucao : undefined;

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
            const ex = Object.values(execucoes).find((e) => e.botId === b.id && !FINAIS.includes(e.estado));
            return (
              <li
                key={b.id}
                className={b.id === selecionado && !criandoBot ? "ativo" : ""}
                onClick={() => {
                  setSelecionado(b.id);
                  setCriandoBot(false);
                }}
              >
                <span className={`ponto ${ex?.pendencia ? "login" : estado}`} />
                <div>
                  <strong>{b.nome}</strong>
                  <small>{ex ? (ex.pausada ? "Pausada" : ROTULO_EXECUCAO[ex.estado]) : ROTULO_ESTADO[estado]}</small>
                </div>
              </li>
            );
          })}
          {!bots.length && <li className="vazio">Nenhum bot ainda.</li>}
        </ul>
        <button className="novo-bot" onClick={() => setCriandoBot(true)}>
          + Novo bot
        </button>
        {historico.length > 0 && (
          <>
            <h4 className="titulo-historico">Tarefas deste bot</h4>
            <ul className="historico">
              {historico.slice(0, 12).map((e) => (
                <li
                  key={e.id}
                  className={e.id === execucao?.id ? "ativo" : ""}
                  onClick={() => {
                    setExecSelecionada((s) => ({ ...s, [e.botId]: e.id }));
                    void carregarPassos(e.id);
                  }}
                >
                  <span>{e.procedimento}</span>
                  <small>
                    {new Date(e.criadaEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · {ROTULO_EXECUCAO[e.estado]}
                  </small>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>

      <main className="principal">
        {erro && <div className="erro">{erro}</div>}
        {avisos.map((a, i) => (
          <div key={i} className="aviso" onClick={() => setAvisos((x) => x.filter((_, j) => j !== i))}>
            {a}
          </div>
        ))}
        {criandoBot ? (
          <EditorBot
            onSalvo={async (id) => {
              await carregar();
              setSelecionado(id);
              setCriandoBot(false);
              setAba("procedimentos");
            }}
            onCancelar={() => setCriandoBot(false)}
          />
        ) : bot ? (
          <>
            <header className="topo">
              <div>
                <h2>{bot.nome}</h2>
                <small>{sessao ? `${ROTULO_ESTADO[sessao.estado]} · ${sessao.url}` : "Sem sessão aberta"}</small>
              </div>
              <div className="botoes">
                {!sessao ? (
                  <button onClick={() => acao(() => api(`/api/bots/${bot.id}/abrir`, "POST"))}>Abrir sessão</button>
                ) : (
                  <>
                    <select
                      defaultValue=""
                      disabled={!!execAtiva}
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
                    <button disabled={!!execAtiva} onClick={() => acao(() => api(`/api/bots/${bot.id}/encerrar`, "POST"))}>
                      Encerrar sessão
                    </button>
                  </>
                )}
              </div>
            </header>
            <nav className="abas">
              {(
                [
                  ["tarefas", "Tarefas"],
                  ["procedimentos", "Procedimentos"],
                  ["configurar", "Configurar"],
                ] as const
              ).map(([chave, rotulo]) => (
                <button key={chave} className={aba === chave ? "ativa" : ""} onClick={() => setAba(chave)}>
                  {rotulo}
                </button>
              ))}
            </nav>
            {aba === "procedimentos" && <EditorProcedimentos botId={bot.id} />}
            {aba === "configurar" && (
              <EditorBot
                botId={bot.id}
                onSalvo={() => void carregar()}
                onRemovido={async () => {
                  setSelecionado(undefined);
                  setAba("tarefas");
                  await carregar();
                }}
              />
            )}
            {aba === "tarefas" && (
            <div className="grade">
              <div>
                {sessao ? (
                  <VistaAoVivo
                    sessao={sessao}
                    roboTrabalhando={!!execAtiva && !execAtiva.pausada && !execAtiva.pendencia}
                    aoAssumir={execAtiva ? () => acao(() => api(`/api/execucoes/${execAtiva.id}/pausar`, "POST")) : undefined}
                    aoDevolver={execAtiva?.pausada ? () => acao(() => api(`/api/execucoes/${execAtiva.id}/retomar`, "POST")) : undefined}
                  />
                ) : (
                  <div className="placeholder">
                    Abra a sessão ou inicie uma tarefa: o navegador do robô roda invisível, sem usar seu mouse ou teclado. Você acompanha e faz o login por aqui.
                  </div>
                )}
              </div>
              <PainelExecucao
                botId={bot.id}
                execucao={execucao}
                passos={execucao ? passos[execucao.id] ?? [] : []}
                onIniciada={(id) => {
                  setExecSelecionada((s) => ({ ...s, [bot.id]: id }));
                  void carregarPassos(id);
                }}
                onCriarProcedimento={() => setAba("procedimentos")}
              />
            </div>
            )}
          </>
        ) : (
          <div className="placeholder">
            Nenhum bot selecionado. <button className="primario" onClick={() => setCriandoBot(true)}>Criar um bot</button>
          </div>
        )}
      </main>
    </div>
  );
}
