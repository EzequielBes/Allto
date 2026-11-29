import type { Page } from "playwright";
import type { Bot } from "../bots/registro.js";
import { JS_DETECCAO, JS_VALORES_SENSIVEIS } from "./scripts.js";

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

/** A página principal não pôde ser inspecionada (navegando, travada…). Quem chama deve tratar como "não seguro". */
export class ErroInspecao extends Error {}

type ResultadoDeteccao = { senha: boolean; otpAuto: boolean; otpCampo: boolean; textoMfa: boolean };

/**
 * Inspeção do DOM feita pelo servidor (nunca exposta à IA), em todos os frames.
 * Falha FECHADO: se o frame principal não puder ser inspecionado, lança ErroInspecao.
 */
export async function detectar(page: Page, bot: Bot): Promise<Deteccao> {
  const motivos: string[] = [];
  let senha = false, otp = false, textoMfa = false;
  for (const frame of page.frames()) {
    let r: ResultadoDeteccao;
    try {
      r = await frame.evaluate(JS_DETECCAO);
    } catch (e) {
      if (frame === page.mainFrame()) throw new ErroInspecao(`não foi possível inspecionar a página: ${(e as Error).message?.slice(0, 200)}`);
      continue; // iframe sendo removido/recarregado
    }
    senha ||= r.senha;
    otp ||= r.otpAuto || r.otpCampo;
    textoMfa ||= r.textoMfa;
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

/** Valores atuais de campos sensíveis. Falha FECHADO no frame principal (sem lista, sem snapshot). */
export async function valoresSensiveis(page: Page): Promise<string[]> {
  const valores: string[] = [];
  for (const frame of page.frames()) {
    try {
      valores.push(...((await frame.evaluate(JS_VALORES_SENSIVEIS)) as string[]));
    } catch (e) {
      if (frame === page.mainFrame()) throw new ErroInspecao(`não foi possível ler os campos sensíveis: ${(e as Error).message?.slice(0, 200)}`);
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
