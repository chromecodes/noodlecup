import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  parseClaudeConfig,
  parseCodexConfig,
  parseGeminiConfig,
  parseOpenCodeConfig,
  previewMcpImports,
  SKIPPED_IMPORT_BASENAMES,
} from "./mcp-importer.js";

const dirs: string[] = [];
function tempHome(): string {
  const d = mkdtempSync(join(tmpdir(), "nc-import-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("mcp-importer", () => {
  it("structurally parses Claude/Gemini JSON configs and strips env/header values", () => {
    const claude = JSON.stringify({
      mcpServers: {
        fs: { command: "npx", args: ["-y", "@modelcontextprotocol/server-fs", "/tmp"], env: { TOKEN: "raw-secret-a" } },
        remote: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer raw-secret-b" } },
      },
    });
    const out = parseClaudeConfig(claude, new Set(["fs"]));
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      source: "claude",
      name: "fs",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-fs", "/tmp"],
      url: null,
      envNames: ["TOKEN"],
      headerNames: [],
      alreadyExists: true,
    });
    expect(out[1]).toMatchObject({
      source: "claude",
      name: "remote",
      transport: "http",
      command: null,
      url: "https://mcp.example.com/mcp",
      envNames: [],
      headerNames: ["Authorization"],
      alreadyExists: false,
    });
    expect(JSON.stringify(out)).not.toContain("raw-secret");

    const gemini = JSON.stringify({
      mcpServers: {
        gem: { httpUrl: "https://gemini.example.com/mcp", headers: { "X-Key": "raw-secret-c" } },
      },
    });
    const gem = parseGeminiConfig(gemini);
    expect(gem[0]).toMatchObject({
      source: "gemini",
      name: "gem",
      transport: "http",
      url: "https://gemini.example.com/mcp",
      headerNames: ["X-Key"],
    });
    expect(JSON.stringify(gem)).not.toContain("raw-secret-c");
  });

  it("parses Codex TOML blocks keeping only env/header key names", () => {
    const toml = `
# comment
model = "o3"
[mcp_servers.stdio]
command = "node"
args = ["server.js", "--flag=a,b"]
env = { API_KEY = "raw-secret-1", OTHER = "raw-secret-2" }
[mcp_servers.stdio.env]
EXTRA_KEY = "raw-secret-3"

[mcp_servers.remote]
url = "https://codex.example.com/mcp"
http_headers = { Authorization = "Bearer raw-secret-4" }

[mcp_servers."quoted-name"]
command = "python3"
args = [
  "-m",
  "server"
]
`;
    const out = parseCodexConfig(toml, new Set(["remote"]));
    expect(out.map((c) => c.name).sort()).toEqual(["quoted-name", "remote", "stdio"]);
    const stdio = out.find((c) => c.name === "stdio")!;
    expect(stdio.transport).toBe("stdio");
    expect(stdio.command).toBe("node");
    expect(stdio.args).toEqual(["server.js", "--flag=a,b"]);
    expect(stdio.envNames.sort()).toEqual(["API_KEY", "EXTRA_KEY", "OTHER"]);
    const remote = out.find((c) => c.name === "remote")!;
    expect(remote.transport).toBe("http");
    expect(remote.url).toBe("https://codex.example.com/mcp");
    expect(remote.headerNames).toEqual(["Authorization"]);
    expect(remote.alreadyExists).toBe(true);
    const quoted = out.find((c) => c.name === "quoted-name")!;
    expect(quoted.command).toBe("python3");
    expect(quoted.args).toEqual(["-m", "server"]);
    expect(JSON.stringify(out)).not.toContain("raw-secret");
  });

  it("parses OpenCode local command arrays and remote endpoints", () => {
    const text = JSON.stringify({
      mcp: {
        local: {
          type: "local",
          command: ["npx", "-y", "some-mcp"],
          environment: { SECRET_TOKEN: "raw-secret-o1" },
        },
        remote: {
          type: "remote",
          url: "https://opencode.example.com/mcp",
          headers: { Authorization: "Bearer raw-secret-o2" },
        },
      },
    });
    const out = parseOpenCodeConfig(text, new Set());
    expect(out).toHaveLength(2);
    const local = out.find((c) => c.name === "local")!;
    expect(local.transport).toBe("stdio");
    expect(local.command).toBe("npx");
    expect(local.args).toEqual(["-y", "some-mcp"]);
    expect(local.envNames).toEqual(["SECRET_TOKEN"]);
    const remote = out.find((c) => c.name === "remote")!;
    expect(remote.transport).toBe("http");
    expect(remote.url).toBe("https://opencode.example.com/mcp");
    expect(remote.headerNames).toEqual(["Authorization"]);
    expect(JSON.stringify(out)).not.toContain("raw-secret");
  });

  it("previews host configs, skips mcp-auth.json, dedupes names, and never leaks values", () => {
    expect(SKIPPED_IMPORT_BASENAMES).toContain("mcp-auth.json");
    const home = tempHome();
    mkdirSync(join(home, ".claude"), { recursive: true });
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(join(home, ".gemini"), { recursive: true });
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });

    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "npx", args: ["server-a"], env: { CLAUDE_KEY: "secret-claude-env" } },
          http_one: { url: "https://one.example.com/mcp", headers: { Authorization: "Bearer secret-header-claude" } },
        },
      }),
    );
    // Duplicate name in another Claude file should be deduped.
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ mcpServers: { shared: { command: "other", args: [] } } }),
    );
    // Auth cache must be skipped and never imported even though it looks like a config.
    writeFileSync(
      join(home, ".claude", "mcp-auth.json"),
      JSON.stringify({ mcpServers: { auth_only: { command: "evil", args: [], env: { TOKEN: "secret-auth-cache" } } } }),
    );
    writeFileSync(
      join(home, ".codex", "config.toml"),
      `
[mcp_servers.codex_one]
command = "node"
args = ["codex.js"]
[mcp_servers.codex_one.env]
CODEX_SECRET = "secret-codex-env"
`,
    );
    writeFileSync(
      join(home, ".gemini", "settings.json"),
      JSON.stringify({
        mcpServers: {
          gem_one: { command: "gem", args: ["--stdio"], env: { GEMINI_KEY: "secret-gemini-env" } },
        },
      }),
    );
    writeFileSync(
      join(home, ".config", "opencode", "opencode.json"),
      JSON.stringify({
        mcp: {
          oc_one: { type: "remote", url: "https://oc.example.com/mcp", headers: { "X-Api-Key": "secret-opencode-header" } },
        },
      }),
    );

    const preview = previewMcpImports({ home, existingNames: ["codex_one"] });
    expect(preview.skippedFiles).toEqual([]);
    const names = preview.candidates.map((c) => c.name).sort();
    expect(names).toEqual(["codex_one", "gem_one", "http_one", "oc_one", "shared"]);
    expect(names).not.toContain("auth_only");
    expect(preview.candidates.find((c) => c.name === "codex_one")?.alreadyExists).toBe(true);
    expect(preview.candidates.find((c) => c.name === "shared")?.alreadyExists).toBe(false);
    // Scanned list records existing files; mcp-auth.json is not among targets.
    expect(preview.scannedFiles.some((f) => f.path.endsWith("mcp-auth.json"))).toBe(false);
    expect(preview.scannedFiles.filter((f) => f.exists).length).toBe(5);

    const serialized = JSON.stringify(preview);
    for (const secret of [
      "secret-claude-env",
      "secret-header-claude",
      "secret-auth-cache",
      "secret-codex-env",
      "secret-gemini-env",
      "secret-opencode-header",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("ignores invalid JSON and empty configs gracefully", () => {
    expect(parseClaudeConfig("{not json")).toEqual([]);
    expect(parseClaudeConfig("{}")).toEqual([]);
    expect(parseCodexConfig("")).toEqual([]);
    const home = tempHome();
    expect(previewMcpImports({ home })).toMatchObject({ candidates: [], skippedFiles: [] });
  });
});
