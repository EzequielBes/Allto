// Hook PreToolUse do Codex nas execuções de bot do allAuto.
// Nega QUALQUER ferramenta que não seja do servidor MCP "allauto": terminal, edição de
// arquivos, imagens locais, subagentes, MCPs globais do usuário etc. Falha FECHADO.
// Registra cada decisão (nome da ferramenta e decisão; nunca os argumentos) no arquivo
// indicado por ALLAUTO_GANCHO_LOG, para o portão de segurança conferir.
import { appendFileSync } from "node:fs";

const PERMITIDO = /^mcp__allauto__[a-z_]+$/;

function registrar(nome, decisao) {
  const arq = process.env.ALLAUTO_GANCHO_LOG;
  if (!arq) return;
  try {
    appendFileSync(arq, JSON.stringify({ em: Date.now(), ferramenta: String(nome).slice(0, 120), decisao }) + "\n");
  } catch {
    /* sem log: a decisão continua valendo */
  }
}

function negar(nome, motivo) {
  registrar(nome, "negada");
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `[allAuto] ${motivo}`,
      },
    }),
  );
}

let entrada = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (entrada += c));
process.stdin.on("end", () => {
  let nome = "";
  try {
    nome = String(JSON.parse(entrada || "{}").tool_name ?? "");
  } catch {
    negar("(entrada inválida)", "Entrada do hook inválida; bloqueado por segurança.");
    return;
  }
  if (PERMITIDO.test(nome)) {
    registrar(nome, "permitida");
    return; // sem saída = segue
  }
  negar(nome, "Nesta execução só as ferramentas do allAuto (mcp__allauto__*) são permitidas. Use-as.");
});
