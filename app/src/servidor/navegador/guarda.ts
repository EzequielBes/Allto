import type { Page } from "playwright";
import type { Bot } from "../bots/registro.js";

/** Provedores de identidade conhecidos: sempre tratados como tela de login e liberados para navegação. */
export const PROVEDORES_LOGIN = [
  "login.microsoftonline.com", "login.live.com", "login.microsoft.com", "aadcdn.msauth.net",
  "id.atlassian.com", "accounts.google.com", "*.okta.com", "*.auth0.com",
];

const CAMINHO_LOGIN = /\/(log-?in|sign-?in|signin|entrar|logon|sso|saml|oauth2?|adfs|cas)(\/|\?|\.|$)/i;

export type EstadoPagina = "login" | "2fa" | "normal";

export interface Deteccao {
  estado: EstadoPagina;
  motivos: string[];
}

/** host casa com padrão (aceita curinga "*.dominio.com"). */
export function hostCasa(host: string, padrao: string): boolean {
  const h = host.toLowerCase();
  const p = padrao.toLowerCase().trim();
  if (p.startsWith("*.")) return h === p.slice(2) || h.endsWith(p.slice(1));
  return h === p;
}

export function hostsPermitidos(bot: Bot): string[] {
  const hosts = new Set<string>(bot.dominios);
  for (const u of Object.values(bot.urls)) hosts.add(new URL(u).host);
  if (bot.url_login) hosts.add(new URL(bot.url_login).host);
  for (const p of PROVEDORES_LOGIN) hosts.add(p);
  return [...hosts];
}

export function urlPermitida(url: string, bot: Bot): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === "about:" && url === "about:blank") return true;
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  return hostsPermitidos(bot).some((p) => hostCasa(u.host, p));
}

export function urlEhLogin(url: string, bot: Bot): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (PROVEDORES_LOGIN.some((p) => hostCasa(u.host, p))) return true;
  if (bot.url_login) {
    const l = new URL(bot.url_login);
    if (u.host === l.host && u.pathname.replace(/\/$/, "") === l.pathname.replace(/\/$/, "")) return true;
  }
  for (const p of bot.padroes_login) {
    try {
      if (new RegExp(p, "i").test(url)) return true;
    } catch {
      if (url.toLowerCase().includes(p.toLowerCase())) return true;
    }
  }
  return CAMINHO_LOGIN.test(u.pathname);
}

/**
 * Inspeção do DOM feita pelo servidor (nunca exposta à IA).
 * Detecta campos de senha e de código 2FA visíveis em todos os frames.
 */
const SCRIPT_DETECCAO = () => {
  const visivel = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const s = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const textoPagina = (document.body?.innerText || "").slice(0, 5000).toLowerCase();
  const inputs = Array.from(document.querySelectorAll("input")).filter(visivel) as HTMLInputElement[];
  const senha = inputs.some((i) => i.type === "password" || /current-password|new-password/.test(i.autocomplete));
  const otpAuto = inputs.some((i) => /one-time-code/.test(i.autocomplete));
  const otpCampo = inputs.some((i) => {
    const nome = `${i.name} ${i.id} ${i.placeholder} ${i.getAttribute("aria-label") || ""}`.toLowerCase();
    const curto = (i.maxLength > 0 && i.maxLength <= 8) || i.inputMode === "numeric";
    return /otp|totp|mfa|2fa|code|c[oó]digo|token|verifica/.test(nome) || (curto && /c[oó]digo|code|verifica|autentica/.test(textoPagina));
  });
  const textoMfa = /(c[oó]digo de verifica|verification code|two-factor|2fa|autentica[cç][aã]o de dois|authenticator|aprove a solicita|approve sign in|enter code|digite o c[oó]digo)/.test(textoPagina);
  return { senha, otpAuto, otpCampo, textoMfa };
};

export async function detectar(page: Page, bot: Bot): Promise<Deteccao> {
  const motivos: string[] = [];
  let senha = false, otp = false, textoMfa = false;
  for (const frame of page.frames()) {
    try {
      const r = await frame.evaluate(SCRIPT_DETECCAO);
      senha ||= r.senha;
      otp ||= r.otpAuto || r.otpCampo;
      textoMfa ||= r.textoMfa;
    } catch {
      /* frame de outra origem ainda carregando: ignora */
    }
  }
  const url = page.url();
  if (otp || (textoMfa && !senha)) {
    motivos.push(otp ? "campo de código 2FA" : "texto de verificação em duas etapas");
    return { estado: "2fa", motivos };
  }
  if (senha) motivos.push("campo de senha visível");
  if (urlEhLogin(url, bot)) motivos.push("endereço de login");
  return { estado: motivos.length ? "login" : "normal", motivos };
}

/** Valores atuais de campos sensíveis (lidos pelo servidor) — para mascarar qualquer texto antes de sair dele. */
const SCRIPT_VALORES_SENSIVEIS = () =>
  Array.from(document.querySelectorAll("input"))
    .filter((i) => {
      const nome = `${i.name} ${i.id} ${i.autocomplete} ${i.getAttribute("aria-label") || ""}`.toLowerCase();
      return i.type === "password" || /password|one-time-code|senha|otp|token|secret|pin\b/.test(nome);
    })
    .map((i) => i.value)
    .filter((v) => v && v.length >= 1);

export async function valoresSensiveis(page: Page): Promise<string[]> {
  const valores: string[] = [];
  for (const frame of page.frames()) {
    try {
      valores.push(...(await frame.evaluate(SCRIPT_VALORES_SENSIVEIS)));
    } catch {
      /* ignora frames inacessíveis */
    }
  }
  return valores;
}

/** Substitui cada valor sensível exato por [OCULTO]. Valores maiores primeiro, para não sobrar pedaço. */
export function mascarar(texto: string, valores: string[]): string {
  let saida = texto;
  for (const v of [...new Set(valores)].sort((a, b) => b.length - a.length)) {
    if (!v) continue;
    saida = saida.split(v).join("[OCULTO]");
  }
  return saida;
}

/** URL sem query nem fragmento (podem conter tokens) — para exibir e registrar. */
export function urlSegura(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return "";
  }
}
