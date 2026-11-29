import { useEffect, useState } from "react";
import { api } from "./conexao";
import { SECOES, escreverMarkdown, lerMarkdown, nomeDeArquivo, vazio, type ProcedimentoForm } from "./procedimentoMd";

type Item = { nome: string; titulo: string; roteiro: { passos: number; campos: string[]; criadoEm: string } | null };

/** Lista e edita os procedimentos de um bot, seção por seção (ou em Markdown, se preferir). */
export function EditorProcedimentos({ botId }: { botId: string }) {
  const [lista, setLista] = useState<Item[]>([]);
  const [aberto, setAberto] = useState<string | null>(null); // nome; "" = novo
  const [form, setForm] = useState<ProcedimentoForm>(vazio());
  const [nome, setNome] = useState("");
  const [modoTexto, setModoTexto] = useState(false);
  const [texto, setTexto] = useState("");
  const [erro, setErro] = useState<string>();
  const [ok, setOk] = useState<string>();

  const carregar = () => api<Item[]>(`/api/bots/${botId}/procedimentos`).then(setLista);
  useEffect(() => {
    setAberto(null);
    void carregar();
  }, [botId]);

  const abrir = async (n: string | "") => {
    setErro(undefined);
    setOk(undefined);
    setModoTexto(false);
    if (!n) {
      setForm(vazio());
      setNome("");
      setAberto("");
      return;
    }
    const r = await api<{ texto: string }>(`/api/bots/${botId}/procedimentos/${n}`);
    setForm(lerMarkdown(r.texto));
    setTexto(r.texto);
    setNome(n);
    setAberto(n);
  };

  const salvar = async () => {
    setErro(undefined);
    setOk(undefined);
    const md = modoTexto ? texto : escreverMarkdown(form);
    const destino = aberto || nome || nomeDeArquivo(form.titulo);
    try {
      await api(`/api/bots/${botId}/procedimentos/${destino}`, "PUT", { texto: md });
      setOk("Procedimento salvo.");
      setAberto(destino);
      setNome(destino);
      await carregar();
    } catch (e: any) {
      setErro(String(e.message ?? e));
    }
  };

  const remover = async () => {
    if (!aberto || !confirm("Remover este procedimento? Ele vai para bots/_lixeira.")) return;
    await api(`/api/bots/${botId}/procedimentos/${aberto}`, "DELETE").catch((e) => setErro(String(e.message ?? e)));
    setAberto(null);
    await carregar();
  };

  const alternarModo = () => {
    if (modoTexto) setForm(lerMarkdown(texto));
    else setTexto(escreverMarkdown(form));
    setModoTexto(!modoTexto);
  };

  if (aberto === null) {
    return (
      <div className="cartao">
        <div className="cabecalho-exec">
          <h3>Procedimentos</h3>
          <button className="primario" onClick={() => abrir("")}>
            + Novo procedimento
          </button>
        </div>
        {lista.length ? (
          <ul className="lista-simples">
            {lista.map((p) => (
              <li key={p.nome} onClick={() => abrir(p.nome)}>
                <strong>{p.titulo}</strong>
                <small className="suave">{p.nome}.md</small>
                {p.roteiro && (
                  <small className="roteiro-linha">
                    ⚡ Roteiro gravado: {p.roteiro.passos} passos por item · campos {p.roteiro.campos.join(", ")} ·{" "}
                    {new Date(p.roteiro.criadoEm).toLocaleDateString("pt-BR")}{" "}
                    <button
                      className="link"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!confirm("Apagar o roteiro? A próxima execução volta a ser feita pela IA (e pode gravar um novo).")) return;
                        await api(`/api/bots/${botId}/roteiros/${p.nome}`, "DELETE");
                        await carregar();
                      }}
                    >
                      apagar roteiro
                    </button>
                  </small>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="suave">Nenhum procedimento ainda. Crie o primeiro: descreva a tarefa como explicaria a um colega.</p>
        )}
      </div>
    );
  }

  return (
    <div className="cartao formulario">
      <div className="cabecalho-exec">
        <h3>{aberto ? "Editar procedimento" : "Novo procedimento"}</h3>
        <button className="link" onClick={alternarModo}>
          {modoTexto ? "Editar por seções" : "Editar em Markdown"}
        </button>
      </div>
      {modoTexto ? (
        <textarea rows={22} className="mono" value={texto} onChange={(e) => setTexto(e.target.value)} />
      ) : (
        <>
          <label className="campo">
            Título
            <input value={form.titulo} onChange={(e) => setForm({ ...form, titulo: e.target.value })} placeholder="Ex.: Registrar entregas da sprint" />
          </label>
          {!aberto && (
            <small className="suave">
              Arquivo: <code>{nome || nomeDeArquivo(form.titulo) || "…"}.md</code>
            </small>
          )}
          {SECOES.map((s) => (
            <label key={s.chave} className="campo">
              {s.titulo}
              <textarea
                rows={s.chave === "passos" || s.chave === "mapeamento" ? 6 : 3}
                value={form.secoes[s.chave]}
                onChange={(e) => setForm({ ...form, secoes: { ...form.secoes, [s.chave]: e.target.value } })}
                placeholder={s.ajuda}
              />
            </label>
          ))}
          {form.extras && (
            <label className="campo">
              Outras seções (preservadas)
              <textarea rows={4} className="mono" value={form.extras} onChange={(e) => setForm({ ...form, extras: e.target.value })} />
            </label>
          )}
        </>
      )}
      <p className="suave pequeno">Não escreva senhas aqui (o app recusa). O robô recebe este texto e o documento de entrada.</p>
      {erro && <div className="erro">{erro}</div>}
      {ok && <div className="ok-caixa">{ok}</div>}
      <div className="botoes">
        <button className="primario" disabled={!modoTexto && !form.titulo.trim()} onClick={salvar}>
          Salvar
        </button>
        <button onClick={() => setAberto(null)}>Voltar</button>
        {aberto && (
          <button className="perigo empurra" onClick={remover}>
            Remover
          </button>
        )}
      </div>
    </div>
  );
}
