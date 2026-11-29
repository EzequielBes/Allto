import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ_APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("proteções funcionam no transformador do app real (tsx)", () => {
  it("detecção de login/2FA, máscara, info de elemento e leitura de documentos", () => {
    // Regressão: com funções TS, o esbuild injetava __name() e tudo falhava em silêncio.
    const tsx = path.join(RAIZ_APP, "node_modules", "tsx", "dist", "cli.mjs");
    const out = execFileSync(process.execPath, [tsx, "testes/verificar-tsx.ts"], { cwd: RAIZ_APP, encoding: "utf8", timeout: 60_000 });
    const r = JSON.parse(/RESULTADO=(.*)/.exec(out)![1]);
    expect(r.login).toBe("login");
    expect(r.doisFatores).toBe("2fa");
    expect(r.normal).toBe("normal");
    expect(r.mascarado).toBe(true);
    expect(r.info.sensivel).toBe(true);
    expect([r.pdf, r.word, r.excel]).toEqual([true, true, true]);
  });
});
