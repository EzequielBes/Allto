import { useEffect, useRef, useState } from "react";
import { conexao, type Sessao } from "./conexao";

/**
 * Tela ao vivo do navegador do robô. Com "Assumir controle" ligado, cliques, rolagem,
 * teclas e colagens vão direto para a página (passando só pelo servidor local).
 * Nada do que você digita aqui é registrado ou enviado à IA.
 */
export function VistaAoVivo({
  sessao,
  roboTrabalhando = false,
  aoAssumir,
  aoDevolver,
}: {
  sessao: Sessao;
  roboTrabalhando?: boolean;
  aoAssumir?: () => void;
  aoDevolver?: () => void;
}) {
  const img = useRef<HTMLImageElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const captura = useRef<HTMLTextAreaElement>(null);
  const [controlando, setControlando] = useState(false);
  const [codigo, setCodigo] = useState("");
  const ultimoMove = useRef(0);
  const precisaVoce = sessao.estado === "login" || sessao.estado === "2fa";

  useEffect(() => {
    let urlAnterior: string | undefined;
    return conexao.ouvirQuadros((blob) => {
      const url = URL.createObjectURL(blob);
      if (img.current) img.current.src = url;
      if (urlAnterior) URL.revokeObjectURL(urlAnterior);
      urlAnterior = url;
    });
  }, []);

  // Quando o site pede login/2FA, já oferece o controle.
  useEffect(() => {
    if (precisaVoce) {
      setControlando(true);
      focar();
    }
  }, [precisaVoce]);

  const posicao = (e: React.MouseEvent | React.WheelEvent) => {
    const r = img.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  const botao = (b: number) => (b === 1 ? "middle" : b === 2 ? "right" : "left");

  const tecla = (acao: "down" | "up") => (e: React.KeyboardEvent) => {
    if (!controlando) return;
    // Ctrl+V é tratado pelo evento de colar (usa a SUA área de transferência).
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") return;
    const altGr = e.getModifierState("AltGraph");
    const imprimivel = e.key.length === 1 && (altGr || (!e.ctrlKey && !e.metaKey && !e.altKey));
    // Texto (inclui acentos, ç, teclas mortas e IME) chega pelo evento de input da área de captura.
    if (imprimivel || e.key === "Dead" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    conexao.entrada({ t: "tecla", acao, key: e.key, ctrl: e.ctrlKey && !altGr, alt: e.altKey && !altGr, meta: e.metaKey });
  };

  const textoDigitado = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const alvo = e.currentTarget;
    if ((e.nativeEvent as InputEvent).isComposing) return;
    const texto = alvo.value;
    alvo.value = "";
    if (controlando && texto) conexao.entrada({ t: "texto", texto });
  };

  const focar = () => captura.current?.focus();

  const enviarCodigo = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!codigo) return;
    conexao.entrada({ t: "texto", texto: codigo });
    conexao.entrada({ t: "tecla", acao: "down", key: "Enter" });
    conexao.entrada({ t: "tecla", acao: "up", key: "Enter" });
    setCodigo("");
  };

  return (
    <section className="aovivo">
      <div className="barra">
        <label className="interruptor">
          <input
            type="checkbox"
            checked={controlando && !roboTrabalhando}
            onChange={(e) => {
              const assumir = e.target.checked;
              if (assumir && roboTrabalhando) aoAssumir?.(); // pausa o robô e passa o controle para você
              if (!assumir) aoDevolver?.();
              setControlando(assumir);
              if (assumir) focar();
            }}
          />
          {roboTrabalhando
            ? "Robô no controle — marque para pausar e assumir"
            : `Assumir controle${controlando ? " (seu teclado e mouse vão para a página)" : ""}${aoDevolver ? " · desmarque para devolver ao robô" : ""}`}
        </label>
        {precisaVoce && (
          <span className="chamado">
            {sessao.estado === "2fa" ? "Digite o código 2FA na tela ou no campo ao lado" : "Faça o login na tela abaixo"}
          </span>
        )}
        <form onSubmit={enviarCodigo} className="codigo">
          <input
            value={codigo}
            onChange={(e) => setCodigo(e.target.value.trim())}
            placeholder="Código 2FA"
            autoComplete="one-time-code"
            inputMode="numeric"
            aria-label="Código 2FA (vai direto para o campo em foco da página)"
          />
          <button type="submit" disabled={!codigo}>
            Enviar código
          </button>
        </form>
      </div>
      <div
        ref={area}
        className={`tela ${controlando ? "controlando" : ""} ${precisaVoce ? "chamando" : ""}`}
        onClick={focar}
        onContextMenu={(e) => controlando && e.preventDefault()}
      >
        <textarea
          ref={captura}
          className="captura"
          aria-label="Captura de teclado da tela ao vivo"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={tecla("down")}
          onKeyUp={tecla("up")}
          onInput={textoDigitado}
          onCompositionEnd={(e) => textoDigitado(e as unknown as React.FormEvent<HTMLTextAreaElement>)}
          onPaste={(e) => {
          if (!controlando) return;
          e.preventDefault();
          const texto = e.clipboardData.getData("text");
          if (texto) conexao.entrada({ t: "texto", texto });
          }}
        />
        <img
          ref={img}
          alt="Tela do navegador do robô"
          draggable={false}
          onMouseDown={(e) => {
            if (!controlando) return;
            e.preventDefault(); // não deixa o clique tirar o foco da área de captura
            focar();
            conexao.entrada({ t: "mouse", acao: "down", ...posicao(e), botao: botao(e.button) });
          }}
          onMouseUp={(e) => controlando && conexao.entrada({ t: "mouse", acao: "up", ...posicao(e), botao: botao(e.button) })}
          onMouseMove={(e) => {
            if (!controlando || Date.now() - ultimoMove.current < 33) return;
            ultimoMove.current = Date.now();
            conexao.entrada({ t: "mouse", acao: "move", ...posicao(e) });
          }}
          onWheel={(e) => controlando && conexao.entrada({ t: "mouse", acao: "wheel", ...posicao(e), dx: e.deltaX, dy: e.deltaY })}
        />
      </div>
      <p className="rodape">
        O que você digita aqui vai direto para a página do robô e não é gravado nem enviado à IA. A sessão some ao encerrar ou fechar o app.
      </p>
    </section>
  );
}
