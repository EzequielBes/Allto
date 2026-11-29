import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { criarServidor } from "./app.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_APP = path.resolve(AQUI, "..", "..");
const RAIZ = path.resolve(RAIZ_APP, "..");

if (process.env.ANTHROPIC_API_KEY) {
  console.warn("Aviso: ANTHROPIC_API_KEY definida — o Claude seria cobrado pela API, não pela assinatura.");
}

const servidor = await criarServidor({
  porta: Number(process.env.ALLAUTO_PORTA ?? 4317),
  pastaBots: process.env.ALLAUTO_BOTS ?? path.join(RAIZ, "bots"),
  pastaWeb: path.join(RAIZ_APP, "dist"),
  headless: process.env.ALLAUTO_VISIVEL !== "1",
  pastaExecucoes: path.join(RAIZ, "execucoes"),
});

console.log("\nallAuto rodando só nesta máquina.");
console.log(`Abra: ${servidor.url}`);
console.log("(o link vale só enquanto o app estiver aberto; Ctrl+C encerra tudo e apaga as sessões)\n");

if (process.env.ALLAUTO_NAO_ABRIR !== "1" && process.platform === "win32") {
  spawn("cmd", ["/c", "start", "", servidor.url], { detached: true, stdio: "ignore", windowsVerbatimArguments: false }).unref();
}

let encerrando = false;
const encerrar = async () => {
  if (encerrando) return;
  encerrando = true;
  console.log("\nEncerrando: fechando navegadores e apagando sessões da memória...");
  await servidor.fechar();
  process.exit(0);
};
process.on("SIGINT", encerrar);
process.on("SIGTERM", encerrar);
