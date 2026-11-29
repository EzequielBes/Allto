"""Testes do hook de proteção. Rodar: python -I -m unittest discover -s .claude/hooks -p "test_*.py" """
import json
import subprocess
import sys
import unittest
from pathlib import Path

HOOK = Path(__file__).with_name("proteger.py")


def rodar(evento: dict) -> dict:
    r = subprocess.run([sys.executable, "-I", str(HOOK)], input=json.dumps(evento).encode("utf-8"),
                       capture_output=True, check=True)
    saida = r.stdout.decode("utf-8").strip()
    return json.loads(saida) if saida else {}


def pre(tool, entrada, codex=False):
    e = {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": entrada}
    if codex:
        e["turn_id"] = "t1"
    return rodar(e)


def negado(saida):
    return saida.get("hookSpecificOutput", {}).get("permissionDecision") == "deny"


def post(tool, texto, codex=False, formato="lista"):
    resp = {"lista": [{"type": "text", "text": texto}], "texto": texto,
            "obj": {"content": [{"type": "text", "text": texto}]}}[formato]
    e = {"hook_event_name": "PostToolUse", "tool_name": tool, "tool_input": {}, "tool_response": resp}
    if codex:
        e["turn_id"] = "t1"
    return rodar(e)


def texto_visivel(saida):
    if "reason" in saida and saida.get("decision") == "block":
        return saida["reason"]
    sub = saida.get("hookSpecificOutput", {}).get("updatedMCPToolOutput")
    return json.dumps(sub, ensure_ascii=False) if sub is not None else None


SNAP_LOGIN = """### Page
- Page URL: https://id.atlassian.com/login?continue=x
- Page Title: Log in
### Snapshot
```yaml
- textbox "Email" [ref=e3]: fulano@exemplo.com
- textbox "Password" [ref=e5]: SENHA-SECRETA-123
```"""

SNAP_SENHA_FORA_LOGIN = """### Page
- Page URL: https://empresa.atlassian.net/secure/ViewProfile.jspa
### Snapshot
```yaml
- textbox "Resumo" [ref=e1]: Entrega do módulo X
- textbox "Confirme sua senha" [ref=e2]: SENHA-SECRETA-123
```"""

SNAP_NORMAL = """### Page
- Page URL: https://empresa.atlassian.net/browse/ABC-1
### Snapshot
```yaml
- heading "ABC-1 Entrega" [ref=e1]
```"""


class TestNavegador(unittest.TestCase):
    def test_ferramentas_perigosas_bloqueadas(self):
        for f in ["browser_evaluate", "browser_run_code_unsafe", "browser_cookie_list",
                  "browser_storage_state", "browser_network_requests", "browser_take_screenshot",
                  "browser_console_messages", "browser_localstorage_get", "browser_set_storage_state"]:
            with self.subTest(f=f):
                self.assertTrue(negado(pre(f"mcp__playwright__{f}", {})))
                self.assertTrue(negado(pre(f"mcp__playwright__{f}", {}, codex=True)))

    def test_ferramentas_normais_permitidas(self):
        for f in ["browser_snapshot", "browser_click", "browser_type", "browser_tabs", "browser_close"]:
            with self.subTest(f=f):
                self.assertFalse(negado(pre(f"mcp__playwright__{f}", {})))

    def test_navegacao_so_http(self):
        self.assertFalse(negado(pre("mcp__playwright__browser_navigate", {"url": "https://exemplo.com"})))
        for url in ["file:///C:/Users/x/.ssh/id_rsa", "data:text/html,x", "chrome://settings", "javascript:alert(1)"]:
            with self.subTest(url=url):
                self.assertTrue(negado(pre("mcp__playwright__browser_navigate", {"url": url})))

    def test_tela_login_ocultada_claude_e_codex(self):
        for codex in (False, True):
            for formato in ("lista", "texto", "obj"):
                with self.subTest(codex=codex, formato=formato):
                    vis = texto_visivel(post("mcp__playwright__browser_snapshot", SNAP_LOGIN, codex, formato))
                    self.assertIsNotNone(vis)
                    self.assertNotIn("SENHA-SECRETA-123", vis)
                    self.assertNotIn("fulano@exemplo.com", vis)
                    self.assertIn("Tela de login", vis)

    def test_campo_senha_mascarado_fora_do_login(self):
        vis = texto_visivel(post("mcp__playwright__browser_snapshot", SNAP_SENHA_FORA_LOGIN))
        self.assertNotIn("SENHA-SECRETA-123", vis)
        self.assertIn("Entrega do módulo X", vis)

    def test_pagina_normal_intacta(self):
        self.assertEqual(post("mcp__playwright__browser_snapshot", SNAP_NORMAL), {})

    def test_padrao_login_de_site_yaml(self):
        snap = "### Page\n- Page URL: https://portal.exemplo.com.br/acesso/entrar.aspx\n"
        # 'entrar' está nos padrões gerais
        self.assertIsNotNone(texto_visivel(post("mcp__playwright__browser_click", snap)))


class TestShellEArquivos(unittest.TestCase):
    def test_comandos_bloqueados(self):
        for cmd in ["cmdkey /list", "python -c \"import keyring; print(keyring.get_password('a','b'))\"",
                    "type \"%LOCALAPPDATA%\\Google\\Chrome\\User Data\\Default\\Login Data\"",
                    "cat ~/AppData/Local/Microsoft/Edge/User\\ Data/Default/Cookies",
                    "git remote add origin https://github.com/x/y", "git push",
                    "chrome.exe --remote-debugging-port=9222", "cat .env", "rm .claude/settings.json",
                    "Get-StoredCredential -Target x", "cat ~/.claude/.credentials.json"]:
            with self.subTest(cmd=cmd):
                self.assertTrue(negado(pre("Bash", {"command": cmd})))
                self.assertTrue(negado(pre("Bash", {"command": cmd}, codex=True)))

    def test_comandos_normais(self):
        for cmd in ["git status", "git commit -m x", "ls sites", "python -I -m unittest"]:
            with self.subTest(cmd=cmd):
                self.assertFalse(negado(pre("Bash", {"command": cmd})))

    def test_arquivos_bloqueados(self):
        for p in [r"C:\Users\Usuario\AppData\Local\Google\Chrome\User Data\Default\Login Data",
                  "C:/Users/Usuario/AppData/Local/ms-playwright/mcp-chrome-abc/Default/Cookies",
                  r"C:\Users\Usuario\documents\allAuto\.env",
                  r"C:\Users\Usuario\documents\allAuto\.claude\hooks\proteger.py",
                  r"C:\Users\Usuario\documents\allAuto\.claude\settings.json"]:
            with self.subTest(p=p):
                self.assertTrue(negado(pre("Read", {"file_path": p})))
                self.assertTrue(negado(pre("Edit", {"file_path": p})))

    def test_arquivos_normais(self):
        self.assertFalse(negado(pre("Read", {"file_path": r"C:\Users\Usuario\documents\allAuto\sites\jira\site.yaml"})))
        self.assertFalse(negado(pre("Write", {"file_path": r"C:\Users\Usuario\documents\allAuto\AGENTS.md",
                                              "content": "texto que cita cmdkey e keyring"})))


class TestPrompt(unittest.TestCase):
    def test_credencial_no_prompt_barrada(self):
        for p in ["minha senha: Abc123!", "password=hunter2", "o token: xyz", "senha do jira: 1234"]:
            with self.subTest(p=p):
                s = rodar({"hook_event_name": "UserPromptSubmit", "prompt": p})
                self.assertEqual(s.get("decision"), "block")

    def test_prompt_normal(self):
        for p in ["pronto", "execute jira/documentar-entrega com C:\\docs\\a.docx", "a tela pede senha, e agora?"]:
            with self.subTest(p=p):
                self.assertEqual(rodar({"hook_event_name": "UserPromptSubmit", "prompt": p}), {})


if __name__ == "__main__":
    unittest.main()
