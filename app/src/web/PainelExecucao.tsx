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
  roteiro?: {
    disponivel: boolean;
    usado?: boolean;
    completo?: boolean;
    itens?: number;
    segundos?: number;
    falha?: string;
    proposto: boolean;
    passosPropostos?: number;
    salvo?: boolean;
    motivoSemRoteiro?: string;
  };
};

function CartaoRoteiro({ ex }: { ex: ResumoExecucao }) {
  const r = ex.roteiro;
  const [erro, setErro] = useState<string>();
  if (!r) return null;
  if (r.usado && r.completo) {
    return (
      <div className="roteiro-caixa">
        ⚡ Executado pelo roteiro gravado, sem IA: {r.itens} item(ns) em {r.segundos}s.
      </div>
    );
  }
  return (
    <>
      {r.usado && !r.completo && (
        <div className="aviso">
          ⚡ O roteiro parou ({r.falha}). A IA assumiu a partir daí.
        </div>
      )}
      {r.proposto && (
        <div className="roteiro-caixa">
          <span>
            ⚡ Quer salvar esta execução como <strong>roteiro</strong> ({r.passosPropostos} passos por item)? Nas próximas vezes, depois que você aprovar o plano, os
            itens são preenchidos sozinhos, bem mais rápido. Se a tela mudar, a IA assume.
          </span>
          <div className="botoes">
            <button className="primario" onClick={() => api(`/api/execucoes/${ex.id}/salvar-roteiro`, "POST").catch((e) => setErro(String(e.message ?? e)))}>
              Salvar roteiro
            </button>
          </div>
          {erro && <div className="erro">{erro}</div>}
        </div>
      )}
      {r.salvo && <div className="ok-caixa">⚡ Roteiro salvo. A próxima execução deste procedimento vai usá-lo.</div>}
    </>
  );
}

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

function paraBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function NovaExecucao({ botId, onIniciada, onCriarProcedimento }: { botId: string; onIniciada: (id: string) => void; onCriarProcedimento?: () => void }) {
  const [procs, setProcs] = useState<{ nome: string; titulo: string }[]>([]);
  const [proc, setProc] = useState("");
  const [doc, setDoc] = useState<{ nome: string; texto: string; tipo?: string; truncado?: boolean }>();
  const [verTexto, setVerTexto] = useState(false);
  const [colado, setColado] = useState("");
  const [erro, setErro] = useState<string>();
  const [lendo, setLendo] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    api<{ nome: string; titulo: string }[]>(`/api/bots/${botId}/procedimentos`).then((l) => {
      setProcs(l);
      setProc(l[0]?.nome ?? "");
    });
  }, [botId]);

  const lerArquivo = async (f?: File) => {
    setErro(undefined);
    setDoc(undefined);
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return setErro("Arquivo maior que 10 MB.");
    setLendo(true);
    try {
      // A extração acontece no seu computador (servidor local); só o texto segue para a IA.
      const r = await api<{ texto: string; tipo: string; truncado: boolean }>("/api/documentos/extrair", "POST", {
        nome: f.name,
        base64: paraBase64(await f.arrayBuffer()),
      });
      if (!r.texto.trim()) setErro("Não encontrei texto neste arquivo (é uma imagem escaneada?). Cole o texto abaixo.");
      else setDoc({ nome: f.name, texto: r.texto, tipo: r.tipo, truncado: r.truncado });
    } catch (e: any) {
      setErro(String(e.message ?? e));
    } finally {
      setLendo(false);
    }
  };

  const iniciar = async () => {
    setErro(undefined);
    setEnviando(true);
    try {
      const documento = doc ? { nome: doc.nome, texto: doc.texto } : colado.trim() ? { nome: "texto colado", texto: colado } : undefined;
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
        <p className="suave">Este bot ainda não tem procedimentos.</p>
        {onCriarProcedimento && (
          <button className="primario" onClick={onCriarProcedimento}>
            Criar o primeiro procedimento
          </button>
        )}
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
        Documento de entrada (Word, PDF, Excel, texto — opcional)
        <input type="file" accept=".docx,.pdf,.xlsx,.txt,.md,.csv,.json,.tsv" onChange={(e) => lerArquivo(e.target.files?.[0])} />
      </label>
      {lendo && <p className="suave pequeno">Lendo o documento…</p>}
      {doc && (
        <div className="doc-lido">
          <span>
            ✓ {doc.nome}: {doc.texto.length.toLocaleString("pt-BR")} caracteres{doc.truncado ? " (cortado no limite)" : ""}
          </span>
          <button className="link" onClick={() => setVerTexto(!verTexto)}>
            {verTexto ? "esconder texto" : "ver/editar o que o robô vai ler"}
          </button>
          {verTexto && <textarea rows={8} value={doc.texto} onChange={(e) => setDoc({ ...doc, texto: e.target.value })} />}
        </div>
      )}
      {!doc && !lendo && (
        <label className="campo">
          …ou cole o texto
          <textarea rows={4} value={colado} onChange={(e) => setColado(e.target.value)} placeholder="Conteúdo que o robô deve registrar" />
        </label>
      )}
      {erro && <div className="erro">{erro}</div>}
      <button className="primario" disabled={!proc || enviando || lendo} onClick={iniciar}>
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
  onCriarProcedimento,
}: {
  botId: string;
  execucao?: ResumoExecucao;
  passos: Passo[];
  onIniciada: (id: string) => void;
  onCriarProcedimento?: () => void;
}) {
  const fimLista = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void fimLista.current?.scrollIntoView({ block: "end" }); // em Chromium novo retorna Promise: não pode virar "cleanup"
  }, [passos.length]);
  const ativa = execucao && !FINAIS.includes(execucao.estado);
  const acao = (a: string) => execucao && api(`/api/execucoes/${execucao.id}/${a}`, "POST");

  return (
    <div className="painel-execucao">
      {!ativa && <NovaExecucao botId={botId} onIniciada={onIniciada} onCriarProcedimento={onCriarProcedimento} />}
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
              {(execucao.resultado.links ?? []).map((l) => (
                <div key={l}>
                  <a href={l} target="_blank" rel="noreferrer noopener">
                    {l}
                  </a>
                </div>
              ))}
            </div>
          )}
          {execucao.erro && !execucao.resultado && <div className="erro">{execucao.erro}</div>}
          {FINAIS.includes(execucao.estado) || execucao.roteiro?.usado ? <CartaoRoteiro ex={execucao} /> : null}
          {!FINAIS.includes(execucao.estado) && execucao.roteiro?.disponivel && !execucao.roteiro.usado && (
            <small className="suave">⚡ Há um roteiro gravado: depois da sua aprovação, os itens são preenchidos sozinhos.</small>
          )}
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
