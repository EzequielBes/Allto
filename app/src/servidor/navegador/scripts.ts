/**
 * Scripts executados DENTRO do navegador pelo servidor (nunca pela IA).
 *
 * São TEXTO de propósito: se fossem funções TypeScript, o transformador (esbuild/tsx)
 * poderia injetar auxiliares como `__name(...)`, que não existem na página — e a
 * detecção/máscara falharia em silêncio. Bug real encontrado no teste com Claude.
 * Por isso o código fica em texto e vira função em tempo de execução (new Function): o
 * Playwright serializa essa função sem que nenhum transformador a tenha tocado.
 * Mantenha JavaScript puro aqui, sem imports.
 */

// eslint-disable-next-line @typescript-eslint/no-implied-eval
const funcao = (params: string[], corpo: string) => new Function(...params, corpo) as (...a: any[]) => any;

/** Detecta campos de senha e de código 2FA visíveis no documento. */
export const JS_DETECCAO = funcao([], String.raw`
  const visivel = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const textoPagina = ((document.body && document.body.innerText) || "").slice(0, 5000).toLowerCase();
  const inputs = Array.from(document.querySelectorAll("input")).filter(visivel);
  const senha = inputs.some((i) => i.type === "password" || /current-password|new-password/.test(i.autocomplete || ""));
  const otpAuto = inputs.some((i) => /one-time-code/.test(i.autocomplete || ""));
  const otpCampo = inputs.some((i) => {
    const nome = (i.name + " " + i.id + " " + (i.placeholder || "") + " " + (i.getAttribute("aria-label") || "")).toLowerCase();
    const curto = (i.maxLength > 0 && i.maxLength <= 8) || i.inputMode === "numeric";
    return /otp|totp|mfa|2fa|code|c[oó]digo|token|verifica/.test(nome) || (curto && /c[oó]digo|code|verifica|autentica/.test(textoPagina));
  });
  const textoMfa = /(c[oó]digo de verifica|verification code|two-factor|2fa|autentica[cç][aã]o de dois|authenticator|aprove a solicita|approve sign in|enter code|digite o c[oó]digo)/.test(textoPagina);
  return { senha, otpAuto, otpCampo, textoMfa };
`);

/** Valores atuais de campos sensíveis (para mascarar qualquer texto antes de sair do servidor). */
export const JS_VALORES_SENSIVEIS = funcao([], String.raw`
  return Array.from(document.querySelectorAll("input"))
    .filter((i) => {
      const nome = (i.name + " " + i.id + " " + (i.autocomplete || "") + " " + (i.getAttribute("aria-label") || "")).toLowerCase();
      return i.type === "password" || /password|one-time-code|senha|otp|token|secret|pin\b/.test(nome);
    })
    .map((i) => i.value)
    .filter((v) => v && v.length >= 1);
`);

/** Chamada com o elemento: informações para as travas de gravação. */
export const JS_INFO_ELEMENTO = funcao(["el"], String.raw`
  const tag = el.tagName.toLowerCase();
  const tipo = (el.type || "").toLowerCase();
  const papel = el.getAttribute("role") || "";
  const nome = ((el.name || "") + " " + el.id + " " + (el.autocomplete || "") + " " + (el.getAttribute("aria-label") || "")).toLowerCase();
  const texto = (el.innerText || el.value || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim().slice(0, 120);
  const form = el.closest("form");
  return {
    tag,
    tipo,
    papel,
    texto,
    sensivel: tipo === "password" || /password|one-time-code|senha|otp|token|secret/.test(nome),
    emFormularioPost: !!form && (form.getAttribute("method") || "get").toLowerCase() === "post",
    emFormularioOuDialogo: !!el.closest("form, dialog, [role=dialog], [role=alertdialog], [aria-modal=true]"),
    link: tag === "a" && el.hasAttribute("href"),
    busca: tipo === "search" || papel === "searchbox" || papel === "combobox" || /search|busca|pesquis|filtr/.test(nome),
  };
`);
