import http from "node:http";

/**
 * Site falso para testes: login (usuário+senha) → 2FA (código 123456) → início com formulário.
 * Sessão por cookie em memória.
 */
export const USUARIO = "fulano@exemplo.com";
export const SENHA = "SENHA-SECRETA-123";
export const CODIGO = "123456";

const pagina = (titulo: string, corpo: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${titulo}</title></head><body>${corpo}</body></html>`;

export function iniciarMiniJira(): Promise<{ url: string; host: string; fechar: () => Promise<void> }> {
  const sessoes = new Map<string, "senha_ok" | "logado">();
  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const sid = /sid=([a-z0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    const estado = sid ? sessoes.get(sid) : undefined;
    const html = (s: string) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(s);
    };
    const ir = (destino: string, cookie?: string) => {
      res.writeHead(302, { location: destino, ...(cookie ? { "set-cookie": cookie } : {}) });
      res.end();
    };
    let corpo = "";
    req.on("data", (c) => (corpo += c));
    req.on("end", () => {
      const form = new URLSearchParams(corpo);
      if (url.pathname === "/login" && req.method === "POST") {
        if (form.get("email") === USUARIO && form.get("senha") === SENHA) {
          const novo = Math.random().toString(36).slice(2);
          sessoes.set(novo, "senha_ok");
          return ir("/verificar", `sid=${novo}; Path=/; HttpOnly`);
        }
        return ir("/login?erro=1");
      }
      if (url.pathname === "/login") {
        return html(pagina("Entrar", `<h1>Entrar no Mini Jira</h1><form method="post" action="/login">
          <label>E-mail <input name="email" type="email" autocomplete="username"></label>
          <label>Senha <input name="senha" type="password" autocomplete="current-password"></label>
          <button type="submit">Entrar</button></form>`));
      }
      if (url.pathname === "/verificar" && req.method === "POST" && sid && estado === "senha_ok") {
        if (form.get("codigo") === CODIGO) {
          sessoes.set(sid, "logado");
          return ir("/projetos");
        }
        return ir("/verificar?erro=1");
      }
      if (url.pathname === "/verificar" && estado === "senha_ok") {
        return html(pagina("Verificação", `<h1>Verificação em duas etapas</h1><p>Digite o código de verificação do seu aplicativo autenticador.</p>
          <form method="post" action="/verificar"><input name="codigo" autocomplete="one-time-code" inputmode="numeric" maxlength="6">
          <button type="submit">Verificar</button></form>`));
      }
      if (estado !== "logado") return ir("/login");
      if (url.pathname === "/projetos") {
        return html(pagina("Projetos", `<h1>Projetos</h1><a href="/criar">Criar item</a>
          <a href="https://site-externo.invalid/roubo">Link externo</a><p>Bem-vindo.</p>`));
      }
      if (url.pathname === "/criar") {
        return html(pagina("Criar item", `<h1>Criar item</h1><form method="post" action="/criar">
          <label>Resumo <input name="resumo"></label><label>Descrição <textarea name="descricao"></textarea></label>
          <button type="submit">Criar</button></form>`));
      }
      return html(pagina("404", "<p>não encontrado</p>"));
    });
  });
  return new Promise((ok) =>
    servidor.listen(0, "127.0.0.1", () => {
      const { port } = servidor.address() as { port: number };
      ok({
        url: `http://127.0.0.1:${port}`,
        host: `127.0.0.1:${port}`,
        fechar: () => new Promise((f) => { servidor.closeAllConnections(); servidor.close(() => f()); }),
      });
    }),
  );
}
