import { describe, expect, it } from "vitest";
import { paraOverrides, toml } from "../src/servidor/cerebro/codex-exec.js";
import { configTravada } from "../src/servidor/cerebro/codex.js";

describe("configuração do Codex em --config", () => {
  it("serializa TOML com aspas e barras escapadas", () => {
    expect(toml('node "C:/a b/x.mjs"')).toBe('"node \\"C:/a b/x.mjs\\""');
    expect(toml([{ matcher: "*", n: 1, ok: true }])).toBe('[{ matcher = "*", n = 1, ok = true }]');
  });

  it("achata objetos e mantém o hook como tabela inline", () => {
    const o = paraOverrides(configTravada("http://127.0.0.1:9/mcp/x", ["ler_pagina", "concluir"]));
    expect(o).toContain("features.shell_tool=false");
    expect(o).toContain('mcp_servers.allauto.url="http://127.0.0.1:9/mcp/x"');
    expect(o).toContain('mcp_servers.allauto.enabled_tools=["ler_pagina", "concluir"]');
    expect(o).toContain('mcp_servers.allauto.default_tools_approval_mode="approve"');
    const hook = o.find((x) => x.startsWith("hooks.PreToolUse="))!;
    expect(hook).toMatch(/^hooks\.PreToolUse=\[\{ matcher = "\*", hooks = \[\{ type = "command", command = "node \\".*codex-gancho\.mjs\\"", timeout = 15 \}\] \}\]$/);
  });
});
