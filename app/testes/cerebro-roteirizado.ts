import type { Cerebro } from "../src/servidor/cerebro/tipos.js";
import type { Execucao } from "../src/servidor/execucao/execucao.js";
import { Bloqueio } from "../src/servidor/execucao/ferramentas.js";

export type Chamar = (nome: string, args?: Record<string, unknown>) => Promise<{ ok: boolean; texto: string }>;

/** Acha o ref de um elemento no snapshot: ex. refDe(snap, 'textbox "Resumo"'). */
export function refDe(snapshot: string, trecho: string): string {
  for (const linha of snapshot.split("\n")) {
    if (linha.includes(trecho)) {
      const m = /\[ref=([a-z0-9]+)\]/.exec(linha);
      if (m) return m[1];
    }
  }
  throw new Error(`não achei "${trecho}" no snapshot:\n${snapshot.slice(0, 1500)}`);
}

/**
 * Cérebro determinístico para testes: roda um roteiro chamando as mesmas ferramentas
 * que a IA chamaria. Guarda tudo o que "a IA" viu, para provar o que nunca vazou.
 */
export function cerebroRoteirizado(roteiro: (chamar: Chamar, ex: Execucao) => Promise<void>) {
  const vistos: string[] = [];
  const cerebro: Cerebro = {
    nome: "roteiro",
    async executar(ex, ferramentas, prompts) {
      vistos.push(prompts.sistema, prompts.usuario);
      const chamar: Chamar = async (nome, args = {}) => {
        const f = ferramentas.find((x) => x.nome === nome);
        if (!f) throw new Error(`ferramenta inexistente: ${nome}`);
        try {
          const texto = await f.executar(args);
          vistos.push(texto);
          return { ok: true, texto };
        } catch (e) {
          if (e instanceof Bloqueio) {
            vistos.push(e.message);
            return { ok: false, texto: e.message };
          }
          throw e;
        }
      };
      await roteiro(chamar, ex);
    },
  };
  return { cerebro, vistos };
}
