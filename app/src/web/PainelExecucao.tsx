import { useEffect, useRef, useState } from "react";
import { api } from "./conexao";

export type ItemPlano = { titulo: string; campos: Record<string, string> };
export type Pendencia = { tipo: "aprovacao" | "pergunta" | "login" | "confirmar_gravacao"; texto: string; resumo?: string; plano?: ItemPlano[] };
export type Passo = { id: number; em: number; tipo: string; texto: string };
export type ResumoExecucao = {
  id: string;
  botId: string;
  procedimento: string;
  documento?: string;
  estado: string;
  pausada: boolean;
  criadaEm: number;
  aprovado: boolean;
  plano?: ItemPlano[];
  pendencia?: Pendencia;
  resultado?: { sucesso: boolean; resumo: string; links: string[] };
  erro?: string;
};

export const ROTULO_EXECUCAO: Record<string, string> = {
  preparando: "Preparando",
  estudando: "Estudando a tela (só leitura)",
  aguardando_aprovacao: "Aguardando sua aprovação",
  executando: "Executando o plano",
  aguardando_usuario: "Aguardando você",
  pausada: "Pausada",
  concluida: "Concluída",
  falhou: "Falhou",
  cancelada: "Cancelada",
};
const FINAIS = ["concluida", "falhou", "cancelada"];

const ICONE: Record<string, string> = {
  acao: "▶",
  narracao: "💬",
  pensamento: "🧠",
  sistema: "•",
  aviso: "⚠",
  bloqueio: "⛔",
  usuario: "👤",
};

function NovaExecucao({ botId, onIniciada }: { botId: string; onIniciada: (id: string) => void }) {
  const [procs, setProcs] = useState<{ nome: string; titulo: string }[]>([]);
  const [proc, setProc] = useState("");
  const [doc, setDoc] = useState<{ nome: string; texto: string }>();
  const [colado, setColado] = useState("");
  const [erro, setErro] = useState<string>();
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    api<{ nome: string; titulo: string }[]>(`/api/bots/${botId}/procedimentos`).then((l) => {
      setProcs(l);
      setProc(l[0]?.nome ?? "");
    });
  }, [botId]);

  const lerArquivo = async (f?: File) => {
    if (!f) return setDoc(undefined);
    if (f.size > 2_000_000) return setErro("Arquivo grande demais (máx. 2 MB nesta versão).");
    if (!/\.(txt|md|csv|json|tsv|log|html?)$/i.test(f.name)) {
      return setErro("Nesta versão: .txt, .md, .csv, .json. Para Word/PDF, copie e cole o texto abaixo (leitura de .docx/.pdf vem na fase 3).");
    }
    setErro(undefined);
    setDoc({ nome: f.name, texto: await f.text() });
  };

  const iniciar = async () => {
    setErro(undefined);
    setEnviando(true);
    try {
      const documento = doc ?? (colado.trim() ? { nome: "texto colado", texto: colado } : undefined);
      const r = await api<ResumoExecucao>("/api/execucoes", "POST", { botId, procedimento: proc, documento });
      onIniciada(r.id);
      setColado("");
      setDoc(undefined);
    } catch (e: any) {
      setErro(String(e.message ?? e));
    } finally {
      setEnviando(false);
    }
  };

  if (!procs.length) {
    return (
      <div className="cartao">
        <h3>Nova tarefa</h3>
        <p className="suave">
          Este bot ainda não tem procedimentos. Crie um em <code>bots/{botId}/procedimentos/&lt;nome&gt;.md</code> (modelo em <code>bots/_modelo</code>).
        </p>
      </div>
    );
  }

  return (
    <div className="cartao">
      <h3>Nova tarefa</h3>
      <label className="campo">
        Procedimento
        <select value={proc} onChange={(e) => setProc(e.target.value)}>
          {procs.map((p) => (
            <option key={p.nome} value={p.nome}>
              {p.titulo}
            </option>
          ))}
        </select>
      </label>
      <label className="campo">
        Documento de entrada (opcional)
        <input type="file" onChange={(e) => lerArquivo(e.target.files?.[0])} />
      </label>
      {!doc && (
        <label className="campo">
          …ou cole o texto
          <textarea rows={4} value={colado} onChange={(e) => setColado(e.target.value)} placeholder="Conteúdo que o robô deve registrar" />
        </label>
      )}
      {erro && <div className="erro">{erro}</div>}
      <button className="primario" disabled={!proc || enviando} onClick={iniciar}>
        {enviando ? "Iniciando…" : "Iniciar tarefa"}
      </button>
      <p className="suave pequeno">O robô estuda a tela sem gravar nada e mostra um plano para você aprovar.</p>
    </div>
  );
}

function AprovarPlano({ ex }: { ex: ResumoExecucao }) {
  const [plano, setPlano] = useState<ItemPlano[]>(() => structuredClone(ex.pendencia?.plano ?? []));
  const [comentario, setComentario] = useState("");
  const [erro, setErro] = useState<string>();
  const responder = (aprovado: boolean) =>
    api(`/api/execucoes/${ex.id}/responder`, "POST", aprovado ? { aprovado, plano } : { aprovado, texto: comentario || undefined }).catch((e) =>
      setErro(String(e.message ?? e)),
    );
  const mudar = (i: number, campo: string, valor: string) =>
    setPlano((p) => p.map((it, j) => (j === i ? { ...it, campos: { ...it.campos, [campo]: valor } } : it)));

  return (
    <div className="cartao destaque">
      <h3>Aprovar plano</h3>
      <p>{ex.pendencia?.resumo}</p>
      <p className="suave pequeno">Revise e edite os valores. Nada foi gravado ainda.</p>
      {plano.map((item, i) => (
        <div key={i} className="item-plano">
          <strong>
            {i + 1}. {item.titulo}
          </strong>
          <table>
            <tbody>
              {Object.entries(item.campos).map(([campo, valor]) => (
                <tr key={campo}>
                  <th>{campo}</th>
                  <td>
                    {valor.length > 80 || valor.includes("\n") ? (
                      <textarea rows={3} value={valor} onChange={(e) => mudar(i, campo, e.target.value)} />
                    ) : (
                      <input value={valor} onChange={(e) => mudar(i, campo, e.target.value)} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="link" onClick={() => setPlano((p) => p.filter((_, j) => j !== i))}>
            Remover este item
          </button>
        </div>
      ))}
      <label className="campo">
        Comentário (se recusar)
        <input value={comentario} onChange={(e) => setComentario(e.target.value)} placeholder="Ex.: use o projeto ABC" />
      </label>
      {erro && <div className="erro">{erro}</div>}
      <div className="botoes">
        <button className="primario" disabled={!plano.length} onClick={() => responder(true)}>
          Aprovar e executar ({plano.length})
        </button>
        <button onClick={() => responder(false)}>Recusar</button>
      </div>
    </div>
  );
}

function Pergunta({ ex }: { ex: ResumoExecucao }) {
  const [texto, setTexto] = useState("");
  const p = ex.pendencia!;
  const responder = (aprovado: boolean, t?: string) => api(`/api/execucoes/${ex.id}/responder`, "POST", { aprovado, texto: t });
  if (p.tipo === "login") {
    return (
      <div className="cartao chamando-cartao">
        <h3>Sua vez: login / 2FA</h3>
        <p>{p.texto}</p>
        <button onClick={() => responder(true)}>Já concluí</button>
      </div>
    );
  }
  if (p.tipo === "confirmar_gravacao") {
    return (
      <div className="cartao destaque">
        <h3>Confirmar gravação</h3>
        <p>{p.texto}</p>
        <div className="botoes">
          <button className="primario" onClick={() => responder(true)}>
            Confirmar
          </button>
          <button onClick={() => responder(false, texto || undefined)}>Não</button>
        </div>
      </div>
    );
  }
  return (
    <div className="cartao destaque">
      <h3>O robô perguntou</h3>
      <p>{p.texto}</p>
      <textarea rows={3} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Sua resposta (não escreva senhas aqui)" />
      <div className="botoes">
        <button className="primario" disabled={!texto.trim()} onClick={() => responder(true, texto)}>
          Responder
        </button>
      </div>
    </div>
  );
}

export function PainelExecucao({
  botId,
  execucao,
  passos,
  onIniciada,
}: {
  botId: string;
  execucao?: ResumoExecucao;
  passos: Passo[];
  onIniciada: (id: string) => void;
}) {
  const fimLista = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void fimLista.current?.scrollIntoView({ block: "end" }); // em Chromium novo retorna Promise: não pode virar "cleanup"
  }, [passos.length]);
  const ativa = execucao && !FINAIS.includes(execucao.estado);
  const acao = (a: string) => execucao && api(`/api/execucoes/${execucao.id}/${a}`, "POST");

  return (
    <div className="painel-execucao">
      {!ativa && <NovaExecucao botId={botId} onIniciada={onIniciada} />}
      {execucao && (
        <div className="cartao">
          <div className="cabecalho-exec">
            <div>
              <h3>{execucao.procedimento}</h3>
              <span className={`selo ${execucao.estado}`}>{execucao.pausada ? "Pausada" : ROTULO_EXECUCAO[execucao.estado] ?? execucao.estado}</span>
              {execucao.documento && <small className="suave"> · {execucao.documento}</small>}
            </div>
            {ativa && (
              <div className="botoes">
                {execucao.pausada ? <button onClick={() => acao("retomar")}>Retomar</button> : <button onClick={() => acao("pausar")}>Pausar</button>}
                <button className="perigo" onClick={() => confirm("Parar a execução agora?") && acao("parar")}>
                  Parar
                </button>
              </div>
            )}
          </div>
          {execucao.resultado && (
            <div className={execucao.resultado.sucesso ? "ok-caixa" : "erro"}>
              {execucao.resultado.resumo}
              {execucao.resultado.links.map((l) => (
                <div key={l}>
                  <a href={l} target="_blank" rel="noreferrer noopener">
                    {l}
                  </a>
                </div>
              ))}
            </div>
          )}
          {execucao.erro && !execucao.resultado && <div className="erro">{execucao.erro}</div>}
        </div>
      )}
      {execucao?.pendencia?.tipo === "aprovacao" && <AprovarPlano key={execucao.id + (execucao.pendencia.resumo ?? "")} ex={execucao} />}
      {execucao?.pendencia && execucao.pendencia.tipo !== "aprovacao" && <Pergunta key={execucao.id + execucao.pendencia.texto} ex={execucao} />}
      {execucao && (
        <div className="cartao linha-do-tempo">
          <h3>Passo a passo</h3>
          <ol>
            {passos.map((p) => (
              <li key={p.id} className={`passo ${p.tipo}`}>
                <span className="hora">{new Date(p.em).toLocaleTimeString("pt-BR")}</span>
                <span className="icone">{ICONE[p.tipo] ?? "•"}</span>
                <span className="texto">{p.texto}</span>
              </li>
            ))}
          </ol>
          <div ref={fimLista} />
        </div>
      )}
    </div>
  );
}
