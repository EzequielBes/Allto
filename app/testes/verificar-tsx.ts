/**
 * Roda pelo tsx (o mesmo transformador do app real) e imprime JSON.
 * Usado por tsx.test.ts para garantir que detecção/máscara funcionam fora do Vitest.
 */
import { chromium } from "playwright";
import { detectar, mascarar, valoresSensiveis } from "../src/servidor/navegador/guarda.js";
import { JS_INFO_ELEMENTO } from "../src/servidor/navegador/scripts.js";
import { lerBot } from "../src/servidor/bots/registro.js";

const bot = lerBot("t", "nome: T\nurls:\n  inicio: https://exemplo.com/");
const nav = await chromium.launch();
const p = await nav.newPage();
const saida: Record<string, unknown> = {};

await p.setContent(`<label>Senha <input type=password id=s></label>`);
saida.login = (await detectar(p, bot)).estado;
await p.fill("#s", "SENHA-XYZ-987");
const snap = await p.locator("body").ariaSnapshot();
saida.mascarado = !mascarar(snap, await valoresSensiveis(p)).includes("SENHA-XYZ-987");
saida.info = await p.locator("#s").evaluate(JS_INFO_ELEMENTO);

await p.setContent(`<p>Digite o código</p><input autocomplete="one-time-code">`);
saida.doisFatores = (await detectar(p, bot)).estado;

await p.setContent(`<h1>Painel</h1>`);
saida.normal = (await detectar(p, bot)).estado;

await nav.close();
console.log("RESULTADO=" + JSON.stringify(saida));
