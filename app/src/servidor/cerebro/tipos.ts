import type { Execucao } from "../execucao/execucao.js";
import type { Ferramenta } from "../execucao/ferramentas.js";

/** Um "cérebro" conduz a execução chamando as ferramentas do allAuto (e só elas). */
export interface Cerebro {
  nome: string;
  executar(ex: Execucao, ferramentas: Ferramenta[], prompts: { sistema: string; usuario: string }): Promise<void>;
}
