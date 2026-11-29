import { useEffect, useState } from "react";
import { api } from "./conexao";

type Config = {
  nome: string;
  cerebro: "claude" | "codex";
  supervisao: "plano" | "cada_gravacao";
  sessao_horas: number;
  url_login?: string;
  padroes_login: string[];
  dominios: string[];
  urls: Record<string, string>;
};

const NOVO: Config = {
  nome: "",
  cerebro: "claude",
  supervisao: "plano",
  sessao_horas: 8,
  url_login: "",
  padroes_login: [],
  dominios: [],
  urls: { inicio: "" },
};

const linhas = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

const idDe = (nome: string) =>
  nome
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** Formulário de bot. Sem campos de credencial — o servidor também recusa. */
export function EditorBot({
  botId,
  onSalvo,
  onRemovido,
  onCancelar,
}: {
  botId?: string;
  onSalvo: (id: string) => void;
  onRemovido?: () => void;
  onCancelar?: () => void;
}) {
  const criando = !botId;
  const [cfg, setCfg] = useState<Config>(NOVO);
  const [id, setId] = useState("");
  const [idManual, setIdManual] = useState(false);
  const [urls, setUrls] = useState<Array<[string, string]>>([["inicio", ""]]);
  const [dominios, setDominios] = useState("");
  const [padroes, setPadroes] = useState("");
  const [erro, setErro] = useState<string>();
  const [ok, setOk] = useState<string>();
  const [salvando, setSalvando] = useState(false);
  const [codex, setCodex] = useState<{ disponivel: boolean; motivo?: string }>({ disponivel: false });

  useEffect(() => {
    api<{ codex: { disponivel: boolean; motivo?: string } }>("/api/cerebros")
      .then((c) => setCodex(c.codex))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    setErro(undefined);
    setOk(undefined);
    if (!botId) {
      setCfg(NOVO);
      setId("");
      setIdManual(false);
      setUrls([["inicio", ""]]);
      setDominios("");
      setPadroes("");
      return;
    }
    api<Config>(`/api/bots/${botId}/config`)
      .then((c) => {
        const completo = { ...NOVO, ...c };
        setCfg(completo);
        setUrls(Object.entries(completo.urls ?? {}));
        setDominios((completo.dominios ?? []).join("\n"));
        setPadroes((completo.padroes_login ?? []).join("\n"));
      })
      .catch((e) => setErro(String(e.message ?? e)));
  }, [botId]);

  const salvar = async () => {
    setErro(undefined);
    setOk(undefined);
    setSalvando(true);
    const config: Record<string, unknown> = {
      nome: cfg.nome.trim(),
      cerebro: cfg.cerebro,
      supervisao: cfg.supervisao,
      sessao_horas: Number(cfg.sessao_horas) || 8,
      padroes_login: linhas(padroes),
      dominios: linhas(dominios),
      urls: Object.fromEntries(urls.filter(([n, u]) => n.trim() && u.trim()).map(([n, u]) => [n.trim(), u.trim()])),
    };
    if (cfg.url_login?.trim()) config.url_login = cfg.url_login.trim();
    try {
      if (criando) await api("/api/bots", "POST", { id, config });
      else await api(`/api/bots/${botId}`, "PUT", { config });
      setOk(criando ? "Bot criado." : "Salvo. A sessão deste bot foi encerrada para valer a nova configuração.");
      onSalvo(criando ? id : botId!);
    } catch (e: any) {
      setErro(String(e.message ?? e));
    } finally {
      setSalvando(false);
    }
  };

  const remover = async () => {
    if (!botId || !confirm(`Remover o bot "${cfg.nome}"? Ele vai para bots/_lixeira (dá para recuperar).`)) return;
    try {
      await api(`/api/bots/${botId}`, "DELETE");
      onRemovido?.();
    } catch (e: any) {
      setErro(String(e.message ?? e));
    }
  };

  return (
    <div className="cartao formulario">
      <h3>{criando ? "Novo bot" : `Configurar: ${cfg.nome}`}</h3>
      <p className="suave pequeno">Nada de senha, e-mail de login ou token aqui: o login é sempre feito por você na tela ao vivo.</p>

      <div className="duas-colunas">
        <label className="campo">
          Nome
          <input
            value={cfg.nome}
            onChange={(e) => {
              setCfg({ ...cfg, nome: e.target.value });
              if (criando && !idManual) setId(idDe(e.target.value));
            }}
            placeholder="Ex.: Jira Suporte"
          />
        </label>
        {criando && (
          <label className="campo">
            Identificador (pasta)
            <input
              value={id}
              onChange={(e) => {
                setIdManual(true);
                setId(e.target.value);
              }}
              placeholder="jira-suporte"
            />
          </label>
        )}
      </div>

      <fieldset>
        <legend>Endereços</legend>
        <p className="suave pequeno">
          <strong>inicio</strong> é obrigatório (onde o robô começa). Dê nomes curtos aos outros: o procedimento e o menu "Ir para" usam esses nomes.
        </p>
        {urls.map(([nome, url], i) => (
          <div key={i} className="linha-url">
            <input
              value={nome}
              disabled={nome === "inicio" && i === 0}
              onChange={(e) => setUrls((u) => u.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))}
              placeholder="nome"
            />
            <input value={url} onChange={(e) => setUrls((u) => u.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} placeholder="https://…" />
            {!(nome === "inicio" && i === 0) && (
              <button className="link" onClick={() => setUrls((u) => u.filter((_, j) => j !== i))}>
                remover
              </button>
            )}
          </div>
        ))}
        <button onClick={() => setUrls((u) => [...u, ["", ""]])}>+ Endereço</button>
      </fieldset>

      <fieldset>
        <legend>Login e segurança</legend>
        <label className="campo">
          Tela de login (opcional)
          <input value={cfg.url_login ?? ""} onChange={(e) => setCfg({ ...cfg, url_login: e.target.value })} placeholder="https://empresa.com/login" />
        </label>
        <label className="campo">
          Domínios permitidos (um por linha; aceita *.dominio.com)
          <textarea rows={3} value={dominios} onChange={(e) => setDominios(e.target.value)} placeholder={"*.atlassian.net\n*.atl-paas.net"} />
          <small className="suave">Os domínios dos endereços acima e os logins comuns (Microsoft, Google, Atlassian, Okta) já são liberados.</small>
        </label>
        <label className="campo">
          Outros endereços de login/SSO (regex, um por linha)
          <textarea rows={2} value={padroes} onChange={(e) => setPadroes(e.target.value)} placeholder={"sso\\.minhaempresa\\.com"} />
        </label>
      </fieldset>

      <fieldset>
        <legend>Comportamento</legend>
        <div className="duas-colunas">
          <label className="campo">
            Supervisão
            <select value={cfg.supervisao} onChange={(e) => setCfg({ ...cfg, supervisao: e.target.value as Config["supervisao"] })}>
              <option value="plano">Aprovar o plano antes de gravar</option>
              <option value="cada_gravacao">Confirmar cada gravação</option>
            </select>
          </label>
          <label className="campo">
            Sessão expira após (horas sem uso)
            <input type="number" min={1} max={24} value={cfg.sessao_horas} onChange={(e) => setCfg({ ...cfg, sessao_horas: Number(e.target.value) })} />
          </label>
          <label className="campo">
            Cérebro
            <select value={cfg.cerebro} onChange={(e) => setCfg({ ...cfg, cerebro: e.target.value as Config["cerebro"] })}>
              <option value="claude">Claude (sua assinatura)</option>
              <option value="codex" disabled={!codex.disponivel && cfg.cerebro !== "codex"}>
                Codex (sua assinatura ChatGPT){codex.disponivel ? "" : " — bloqueado"}
              </option>
            </select>
            {!codex.disponivel && <small className="suave">Codex bloqueado: {codex.motivo}.</small>}
          </label>
        </div>
      </fieldset>

      {erro && <div className="erro">{erro}</div>}
      {ok && <div className="ok-caixa">{ok}</div>}
      <div className="botoes">
        <button className="primario" disabled={salvando || !cfg.nome.trim() || (criando && !id)} onClick={salvar}>
          {salvando ? "Salvando…" : criando ? "Criar bot" : "Salvar"}
        </button>
        {onCancelar && <button onClick={onCancelar}>Cancelar</button>}
        {!criando && (
          <button className="perigo empurra" onClick={remover}>
            Remover bot
          </button>
        )}
      </div>
    </div>
  );
}
