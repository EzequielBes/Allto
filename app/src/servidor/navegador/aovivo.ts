import { z } from "zod";
import type { SessaoBot } from "./pool.js";

/**
 * Entrada vinda da tela ao vivo ("assumir controle"). Coordenadas normalizadas (0..1).
 * IMPORTANTE: nada aqui é registrado em log nem repassado à IA.
 */
export const EsquemaEntrada = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("mouse"),
    acao: z.enum(["move", "down", "up", "wheel"]),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    botao: z.enum(["left", "middle", "right"]).default("left"),
    dx: z.number().default(0),
    dy: z.number().default(0),
  }),
  z.object({
    t: z.literal("tecla"),
    acao: z.enum(["down", "up"]),
    key: z.string().min(1).max(32),
    ctrl: z.boolean().default(false),
    alt: z.boolean().default(false),
    meta: z.boolean().default(false),
  }),
  z.object({ t: z.literal("texto"), texto: z.string().min(1).max(4096) }),
]);
export type Entrada = z.infer<typeof EsquemaEntrada>;

const TECLAS_MODIFICADORAS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

export async function aplicarEntrada(sessao: SessaoBot, entrada: Entrada): Promise<void> {
  if (sessao.controle !== "usuario") return; // robô no controle: entrada humana ignorada
  const p = sessao.pagina;
  if (!p || p.isClosed()) return;
  sessao.ultimoUso = Date.now();
  const vp = p.viewportSize() ?? { width: 1366, height: 800 };

  if (entrada.t === "mouse") {
    const x = entrada.x * vp.width;
    const y = entrada.y * vp.height;
    if (entrada.acao === "move") await p.mouse.move(x, y);
    else if (entrada.acao === "down") {
      await p.mouse.move(x, y);
      await p.mouse.down({ button: entrada.botao });
    } else if (entrada.acao === "up") await p.mouse.up({ button: entrada.botao });
    else await p.mouse.wheel(entrada.dx, entrada.dy);
    return;
  }

  if (entrada.t === "texto") {
    await p.keyboard.insertText(entrada.texto);
    return;
  }

  // Teclas
  const { key } = entrada;
  if (key === "Dead" || key === "Unidentified" || key === "Process") return;
  const atalho = entrada.ctrl || entrada.alt || entrada.meta;
  if (key.length === 1 && !atalho) {
    // Caractere imprimível (inclui acentos do teclado ABNT): digita no keydown, ignora keyup.
    if (entrada.acao === "down") await p.keyboard.type(key);
    return;
  }
  if (TECLAS_MODIFICADORAS.has(key) && key !== "Control" && key !== "Alt" && key !== "Meta") {
    // Shift/CapsLock já refletidos no caractere enviado.
    return;
  }
  try {
    if (entrada.acao === "down") await p.keyboard.down(key);
    else await p.keyboard.up(key);
  } catch {
    /* tecla desconhecida para o Playwright: ignora */
  }
}
