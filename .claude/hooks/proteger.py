"""Proteção de credenciais do allAuto — hook único para Claude Code e Codex.

Barreiras (todas falham fechado: na dúvida, bloqueia/oculta):
  PreToolUse
    - navegador: só ferramentas da lista permitida; navegação só http/https;
    - shell: bloqueia leitura de cofres/perfis de navegador, envio para remoto
      e alteração das próprias proteções;
    - arquivos: bloqueia caminhos de perfis de navegador, .env e proteções.
  PostToolUse (navegador)
    - tela de login detectada -> resposta inteira substituída por um aviso;
    - campo de senha preenchido em qualquer página -> valor mascarado.
  UserPromptSubmit
    - mensagem que parece conter senha/credencial é barrada antes do modelo.
  Stop
    - apaga qualquer pasta .playwright-mcp que tenha sido criada.

Só biblioteca padrão. Rodar com `python -I`.
"""
from __future__ import annotations

import json
import re
import shutil
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
SITES = RAIZ / "sites"

# ---------------------------------------------------------------- navegador
PERMITIDAS = {
    "browser_navigate", "browser_navigate_back", "browser_navigate_forward",
    "browser_snapshot", "browser_click", "browser_type", "browser_fill_form",
    "browser_press_key", "browser_select_option", "browser_hover",
    "browser_wait_for", "browser_tabs", "browser_file_upload",
    "browser_handle_dialog", "browser_close", "browser_find", "browser_resize",
    "browser_drag", "browser_drop",
}
# Fora da lista (exemplos): evaluate, run_code_unsafe, cookies, storage,
# network, console, screenshot, pdf, tracing, video, set_storage_state.

PADROES_LOGIN_PADRAO = [
    r"login\.microsoftonline\.com", r"login\.live\.com", r"id\.atlassian\.com",
    r"accounts\.google\.com", r"okta\.com", r"auth0\.com", r"/adfs/",
    r"/(log-?in|sign-?in|signin|entrar|logon|auth|sso|saml|oauth2?|cas)(\b|/|\?|\.|$)",
]

NOMES_SENHA = r"(senha|password|passwd|passcode|pass\b|pwd|pin\b|token|segredo|secret|otp|c[oó]digo de verifica|verification code|2fa|mfa)"

# ---------------------------------------------------------------- shell / arquivos
CAMINHOS_PROIBIDOS = [
    r"AppData[\\/]+Local[\\/]+(Google|Microsoft[\\/]+Edge|BraveSoftware|Chromium|ms-playwright[\\/]+mcp)",
    r"AppData[\\/]+Roaming[\\/]+(Mozilla|Opera)",
    r"Microsoft[\\/]+(Credentials|Protect|Vault)",
    r"Login Data", r"\bCookies\b", r"Local State",
    r"(^|[\\/\s\"'])\.env(\.|\b|$)",
    r"\.playwright-mcp",
    r"\.claude[\\/]+(settings[^\\/]*\.json|hooks)",
    r"\.codex[\\/]+(config\.toml|hooks\.json)",
    r"\.credentials\.json",
]
COMANDOS_PROIBIDOS = [
    r"\bcmdkey\b", r"\bvaultcmd\b", r"\bCredRead", r"\bkeyring\b",
    r"Get-StoredCredential", r"\bCredentialManager\b", r"PasswordVault",
    r"ProtectedData", r"\bdpapi\b", r"\bmimikatz\b",
    r"\bgit\s+(remote\s+(add|set-url)|push)\b",
    r"--remote-debugging-port", r"\bplaywright-mcp\b.*--(user-data-dir|extension|cdp)",
]
CAMPOS_CAMINHO = ("file_path", "path", "notebook_path", "pattern", "glob", "filePath", "paths")

# ---------------------------------------------------------------- prompt
CREDENCIAL_NO_PROMPT = re.compile(
    r"(senha|password|passwd|pwd|token|api[_ -]?key|segredo|secret)\s*(do\s+\w+\s*)?[:=]\s*\S+",
    re.IGNORECASE,
)


def ler_padroes_login() -> list[str]:
    """Lê url_login e padroes_login de sites/*/site.yaml (parser mínimo)."""
    padroes = list(PADROES_LOGIN_PADRAO)
    if not SITES.is_dir():
        return padroes
    for arq in SITES.glob("*/site.yaml"):
        dentro_lista = False
        for linha in arq.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*url_login\s*:\s*['\"]?([^'\"#\s]+)", linha)
            if m:
                padroes.append(re.escape(m.group(1).split("?")[0].rstrip("/")))
                dentro_lista = False
                continue
            if re.match(r"\s*padroes_login\s*:", linha):
                dentro_lista = True
                continue
            if dentro_lista:
                item = re.match(r"\s*-\s*['\"]?([^'\"#]+?)['\"]?\s*$", linha)
                if item:
                    padroes.append(item.group(1))
                elif linha.strip() and not linha.startswith((" ", "\t")):
                    dentro_lista = False
    return padroes


def eh_ferramenta_navegador(nome: str) -> str | None:
    """Devolve o nome curto (browser_x) se for ferramenta do Playwright MCP."""
    m = re.search(r"(browser_[a-z_]+)$", nome or "")
    if m and ("playwright" in nome or nome.startswith("browser_")):
        return m.group(1)
    return None


def urls_na_resposta(texto: str) -> list[str]:
    urls = re.findall(r"Page URL:\s*(\S+)", texto)
    urls += re.findall(r"\(current\)\s*\[[^\]]*\]\(([^)\s]+)\)", texto)
    return urls


def eh_tela_login(texto: str, padroes: list[str]) -> bool:
    for url in urls_na_resposta(texto):
        for p in padroes:
            try:
                if re.search(p, url, re.IGNORECASE):
                    return True
            except re.error:
                if p.lower() in url.lower():
                    return True
    return False


def mascarar_senhas(texto: str) -> tuple[str, bool]:
    """Mascara valores de campos cujo nome indica senha/código."""
    padrao = re.compile(
        r'((?:textbox|searchbox|spinbutton|combobox)\s+"[^"]*' + NOMES_SENHA + r'[^"]*"[^:\n]*:)\s*[^\n]+',
        re.IGNORECASE,
    )
    novo, n = padrao.subn(r"\1 [OCULTADO pelo allAuto]", texto)
    return novo, n > 0


def textos(resp) -> list[str]:
    """Todas as strings dentro da resposta (lista de blocos, objeto ou texto)."""
    if isinstance(resp, str):
        return [resp]
    if isinstance(resp, list):
        return [t for item in resp for t in textos(item)]
    if isinstance(resp, dict):
        return [t for v in resp.values() for t in textos(v)]
    return []


def texto_da_resposta(resp) -> str:
    return "\n".join(textos(resp))


def mapear_textos(resp, fn):
    if isinstance(resp, str):
        return fn(resp)
    if isinstance(resp, list):
        return [mapear_textos(i, fn) for i in resp]
    if isinstance(resp, dict):
        return {k: mapear_textos(v, fn) for k, v in resp.items()}
    return resp


# ---------------------------------------------------------------- saídas
def eh_codex(evento: dict) -> bool:
    return "turn_id" in evento


def negar(evento: dict, motivo: str) -> dict:
    return {"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": f"[allAuto] {motivo}",
    }}


def substituir_saida(evento: dict, novo_texto: str) -> dict:
    if eh_codex(evento):
        # Codex: com decision=block o modelo vê só o "reason" no lugar da saída.
        return {"decision": "block", "reason": novo_texto}
    # Claude Code: updatedMCPToolOutput substitui a saída da ferramenta MCP.
    # Espelha o formato recebido em tool_response (lista de blocos, objeto com
    # "content" ou texto puro).
    original = evento.get("tool_response")
    blocos = [{"type": "text", "text": novo_texto}]
    if isinstance(original, list):
        substituto = blocos
    elif isinstance(original, dict):
        substituto = {**{k: v for k, v in original.items() if k != "structuredContent"}, "content": blocos}
    else:
        substituto = novo_texto
    return {"hookSpecificOutput": {
        "hookEventName": "PostToolUse",
        "updatedMCPToolOutput": substituto,
    }}


# ---------------------------------------------------------------- regras
def pre_tool_use(evento: dict) -> dict | None:
    nome = evento.get("tool_name", "")
    entrada = evento.get("tool_input") or {}
    curto = eh_ferramenta_navegador(nome)
    if curto:
        if curto not in PERMITIDAS:
            return negar(evento, f"Ferramenta '{curto}' não é permitida (pode expor sessão, cookies ou dados da página fora do fluxo).")
        if curto == "browser_navigate":
            url = str(entrada.get("url", ""))
            if not re.match(r"^https?://", url, re.IGNORECASE):
                return negar(evento, "Só é permitido navegar para endereços http/https.")
        return None

    comando = entrada.get("command") if isinstance(entrada, dict) else None
    if isinstance(comando, list):
        comando = " ".join(map(str, comando))
    if isinstance(comando, str) and comando:
        for p in COMANDOS_PROIBIDOS + CAMINHOS_PROIBIDOS:
            if re.search(p, comando, re.IGNORECASE):
                return negar(evento, "Comando bloqueado: toca em credenciais, perfis de navegador, envio remoto ou nas proteções do allAuto.")

    if isinstance(entrada, dict):
        for campo in CAMPOS_CAMINHO:
            valor = entrada.get(campo)
            valores = valor if isinstance(valor, list) else [valor]
            for v in valores:
                if isinstance(v, str):
                    for p in CAMINHOS_PROIBIDOS:
                        if re.search(p, v, re.IGNORECASE):
                            return negar(evento, "Acesso bloqueado: caminho de credenciais, perfil de navegador ou das proteções do allAuto.")
    return None


def post_tool_use(evento: dict) -> dict | None:
    curto = eh_ferramenta_navegador(evento.get("tool_name", ""))
    if not curto:
        return None
    texto = texto_da_resposta(evento.get("tool_response"))
    if curto != "browser_tabs" and eh_tela_login(texto, ler_padroes_login()):
        return substituir_saida(evento, (
            "[allAuto] Tela de login detectada. O conteúdo desta página foi ocultado para proteger as credenciais. "
            "Pare agora: peça ao usuário para fazer o login diretamente na janela do navegador e responder 'pronto'. "
            "Não digite nada nos campos de login. Depois do 'pronto', use browser_tabs para conferir a URL e então browser_snapshot."
        ))
    _, mudou = mascarar_senhas(texto)
    if not mudou:
        return None
    if eh_codex(evento):
        return {"decision": "block", "reason": mascarar_senhas(texto)[0]}
    original = evento.get("tool_response")
    return {"hookSpecificOutput": {
        "hookEventName": "PostToolUse",
        "updatedMCPToolOutput": mapear_textos(original, lambda s: mascarar_senhas(s)[0]),
    }}


def user_prompt_submit(evento: dict) -> dict | None:
    prompt = evento.get("prompt", "") or ""
    if CREDENCIAL_NO_PROMPT.search(prompt):
        return {"decision": "block", "reason": (
            "[allAuto] Sua mensagem parece conter uma senha ou credencial e NÃO foi enviada ao modelo. "
            "Nunca escreva credenciais no chat: faça o login direto na janela do navegador. "
            "Se era uma senha real, troque-a: o texto pode ter ficado no histórico local do terminal."
        ), "hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "suppressOriginalPrompt": True}}
    return None


def stop(evento: dict) -> dict | None:
    for pasta in RAIZ.rglob(".playwright-mcp"):
        if pasta.is_dir() and "node_modules" not in pasta.parts:
            shutil.rmtree(pasta, ignore_errors=True)
    return None


EVENTOS = {
    "PreToolUse": pre_tool_use,
    "PostToolUse": post_tool_use,
    "UserPromptSubmit": user_prompt_submit,
    "Stop": stop,
    "SessionEnd": stop,
}


def main() -> int:
    try:
        evento = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    except Exception:
        # Entrada ilegível: falha fechado em ferramentas, sem travar o resto.
        print(json.dumps({"decision": "block", "reason": "[allAuto] hook recebeu entrada inválida."}))
        return 0
    tratar = EVENTOS.get(evento.get("hook_event_name", ""))
    try:
        saida = tratar(evento) if tratar else None
    except Exception as erro:  # falha fechado
        nome = evento.get("hook_event_name")
        if nome == "PreToolUse":
            saida = negar(evento, f"Erro interno da proteção ({type(erro).__name__}); bloqueado por segurança.")
        elif nome == "PostToolUse" and eh_ferramenta_navegador(evento.get("tool_name", "")):
            saida = substituir_saida(evento, "[allAuto] Erro interno da proteção; resposta do navegador ocultada por segurança.")
        else:
            saida = None
    if saida:
        sys.stdout.buffer.write(json.dumps(saida, ensure_ascii=False).encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
