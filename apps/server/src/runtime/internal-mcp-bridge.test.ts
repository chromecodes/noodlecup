import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRepositories, openDb } from "@noodlecup/db";
import { forwardMcpMessageToBridge } from "@noodlecup/domain";
import type { BrowserDriver, BrowserTabInfo } from "@noodlecup/browser";
import { buildApp } from "../app.js";
import { startServer } from "../main.js";
import { createSecretStore } from "../secrets/store.js";
import { BrowserService } from "./browser-service.js";
import {
  BUILTIN_BROWSER_MCP_ID,
  BUILTIN_DEVTOOLS_MCP_ID,
  BUILTIN_ORCHESTRATION_MCP_ID,
  McpGateway,
} from "./mcp-gateway.js";

const dirs: string[] = [];

function tempDir(prefix = "nc-bridge-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function makeFakeBrowserDriver(): BrowserDriver {
  const tabs: BrowserTabInfo[] = [{ id: "tab-1", url: "https://example.test", title: "Example", active: true }];
  return {
    tabs: async () => tabs,
    open: async (url) => {
      const tab = { id: "tab-1", url, title: "Opened", active: true };
      tabs.splice(0, tabs.length, tab);
      return tab;
    },
    navigate: async (opts) => {
      const tab = { id: "tab-1", url: opts.url ?? tabs[0]!.url, title: "Navigated", active: true };
      tabs.splice(0, tabs.length, tab);
      return tab;
    },
    closeTab: async () => { tabs.length = 0; },
    snapshot: async () => ({ tab: tabs[0]!, nodes: [], text: "" }),
    screenshot: async () => ({ mimeType: "image/png", data: "" }),
    readMarkdown: async () => ({ url: tabs[0]?.url ?? "", title: tabs[0]?.title ?? "", markdown: "hello" }),
    extractTable: async () => ({ tables: [], lists: [], links: [], csv: "", json: "{}" }),
    click: async () => {},
    type: async () => {},
    select: async () => {},
    scroll: async () => {},
    pressKey: async () => {},
    wait: async () => ({ matched: true }),
    evalJs: async () => null,
    requestTakeover: async (req) => ({
      reason: req?.reason ?? "manual",
      message: req?.message ?? "Take over",
      requestedAt: Date.now(),
    }),
    close: async () => {},
  };
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("InternalMcpBridge & secret-free McpGateway", () => {
  it("enforces loopback-only (403), bearer token (401), unknown server (404), and works when exposeMcp=false", async () => {
    const home = tempDir();
    const db = openDb(join(home, "app.db"));
    const repos = createRepositories(db);
    const project = repos.projects.create({ name: "Demo", rootPath: home });
    const profile = repos.profiles.create({ harnessId: "mock", name: "Mock", authMethod: "api_key", credentialDir: home });
    const thread = repos.threads.create({ projectId: project.id, profileId: profile.id, title: "Bridge Test" });
    const browserService = new BrowserService({
      home,
      createDriver: () => makeFakeBrowserDriver(),
    });
    const built = await buildApp({
      repos,
      noodlecupHome: home,
      exposeMcp: false,
      browserService,
    });
    try {
      built.setInternalMcpUrl("http://127.0.0.1:4317");
      const envSecrets = await built.mcpGateway.resolveEnvSecretsForThread(thread);
      const token = envSecrets.NOODLECUP_INTERNAL_MCP_TOKEN;
      expect(token).toBeTruthy();
      expect(token!.length).toBeGreaterThanOrEqual(64);
      expect(envSecrets.NOODLECUP_SERVER_URL).toBe("http://127.0.0.1:4317");

      // Non-loopback caller is hard-blocked (403) even with the valid token.
      const nonLoopback = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/devtools",
        remoteAddress: "192.168.1.50",
        headers: { host: "127.0.0.1:4317", authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(nonLoopback.statusCode).toBe(403);

      // Missing / bad bearer token rejected (401).
      const noToken = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/devtools",
        remoteAddress: "127.0.0.1",
        headers: { host: "127.0.0.1:4317" },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(noToken.statusCode).toBe(401);

      const badToken = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/devtools",
        remoteAddress: "127.0.0.1",
        headers: { host: "127.0.0.1:4317", authorization: "Bearer wrong-token" },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(badToken.statusCode).toBe(401);

      // Unknown server rejected (404).
      const unknown = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/nope",
        remoteAddress: "127.0.0.1",
        headers: { host: "127.0.0.1:4317", authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(unknown.statusCode).toBe(404);

      // Public /mcp stays disabled while internal bridge works.
      const pubMcp = await built.app.inject({
        method: "POST",
        url: "/mcp",
        remoteAddress: "127.0.0.1",
        headers: { host: "127.0.0.1:4317", authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 1, method: "ping" },
      });
      expect(pubMcp.statusCode).toBe(404);

      // Browser bridge shares live BrowserService fake driver.
      const browserRes = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/browser",
        remoteAddress: "127.0.0.1",
        headers: {
          host: "127.0.0.1:4317",
          authorization: `Bearer ${token}`,
          "x-noodlecup-thread-id": thread.id,
          "x-noodlecup-project-id": project.id,
          "x-noodlecup-browser-session": "sess-a",
        },
        payload: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_tabs_list", arguments: {} } },
      });
      expect(browserRes.statusCode).toBe(200);
      const browserJson = browserRes.json();
      expect(browserJson.result.structuredContent).toBeUndefined();
      expect(JSON.parse(browserJson.result.content[0].text)).toEqual([
        { id: "tab-1", url: "https://example.test", title: "Example", active: true },
      ]);

      // Devtools bridge wires all live singletons & propagates NOODLECUP_THREAD_ID.
      const callDevtools = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await built.app.inject({
          method: "POST",
          url: "/internal/mcp/devtools",
          remoteAddress: "127.0.0.1",
          headers: {
            host: "127.0.0.1:4317",
            authorization: `Bearer ${token}`,
            "x-noodlecup-thread-id": thread.id,
            "x-noodlecup-project-id": project.id,
          },
          payload: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        return { isError: body.result.isError, data: JSON.parse(body.result.content[0].text) };
      };

      expect((await callDevtools("processes_list")).isError).toBe(false);
      expect((await callDevtools("list_watched_pull_requests")).data).toEqual({
        ok: true,
        watches: [],
        count: 0,
      });

      const preview = await callDevtools("html_preview", { html: "<h1>Hi</h1>", title: "Test" });
      expect(preview.isError).toBe(false);
      expect(preview.data.artifact.threadId).toBe(thread.id);

      const secretReq = await callDevtools("request_secret", {
        label: "Demo Token",
        reason: "Testing secret request bridge",
      });
      expect(secretReq.isError).toBe(false);
      expect(secretReq.data.label).toBe("Demo Token");

      const scaffold = await callDevtools("plugin_scaffold", {
        id: "demo-plugin",
        name: "Demo Plugin",
      });
      expect(scaffold.isError).toBe(false);
      expect(scaffold.data.ok).toBe(true);

      // Orchestration bridge exposes all 10 tools including subagent tools.
      const orchList = await built.app.inject({
        method: "POST",
        url: "/internal/mcp/orchestration",
        remoteAddress: "127.0.0.1",
        headers: {
          host: "127.0.0.1:4317",
          authorization: `Bearer ${token}`,
          "x-noodlecup-thread-id": thread.id,
        },
        payload: { jsonrpc: "2.0", id: 4, method: "tools/list", params: {} },
      });
      expect(orchList.statusCode).toBe(200);
      const toolNames = orchList.json().result.tools.map((t: { name: string }) => t.name);
      expect(toolNames).toContain("spawn_subagent");
      expect(toolNames).toContain("subagent_status");
      expect(toolNames).toContain("subagent_list");
      expect(toolNames).toContain("subagent_cancel");
    } finally {
      await built.close();
      db.close();
    }
  });

  it("never writes NOODLECUP_INTERNAL_MCP_TOKEN or raw secret value into session-*.json", async () => {
    const d = tempDir();
    const db = openDb(join(d, "app.db"));
    try {
      const repos = createRepositories(db);
      const ss = await createSecretStore({ backend: "encrypted-file", homeDir: d });
      const fakeCli = join(d, "fake-cli.js");
      writeFileSync(fakeCli, "#!/usr/bin/env node\n");
      const proj = repos.projects.create({ name: "P", rootPath: d });
      const prof = repos.profiles.create({ harnessId: "mock", name: "M", authMethod: "api_key", credentialDir: d });
      const thr = repos.threads.create({ projectId: proj.id, profileId: prof.id });
      const secretBridgeToken = "ephemeral-token-value-must-never-hit-disk-0123456789";

      const gw = new McpGateway(repos, ss, {
        home: d,
        dbPath: join(d, "app.db"),
        browserMcp: { enabled: true, cliPath: fakeCli },
        devtoolsMcp: { enabled: true, cliPath: fakeCli },
        orchestrationMcp: { enabled: true, cliPath: fakeCli },
        internalBridge: {
          getUrl: () => "http://127.0.0.1:49999",
          getToken: () => secretBridgeToken,
        },
      });

      const built = gw.buildSessionConfig(thr);
      expect(built.mcpConfigPath).toBeTruthy();
      expect(built.serverNames.sort()).toEqual([
        BUILTIN_BROWSER_MCP_ID,
        BUILTIN_DEVTOOLS_MCP_ID,
        BUILTIN_ORCHESTRATION_MCP_ID,
      ]);
      const rawJson = readFileSync(built.mcpConfigPath!, "utf8");
      expect(rawJson).not.toContain("NOODLECUP_INTERNAL_MCP_TOKEN");
      expect(rawJson).not.toContain(secretBridgeToken);

      const env = await gw.resolveEnvSecretsForThread(thr);
      expect(env.NOODLECUP_SERVER_URL).toBe("http://127.0.0.1:49999");
      expect(env.NOODLECUP_INTERNAL_MCP_TOKEN).toBe(secretBridgeToken);
    } finally {
      db.close();
    }
  });

  it("supports ephemeral port 0 end-to-end via forwardMcpMessageToBridge", async () => {
    const home = tempDir();
    const running = await startServer({
      port: 0,
      host: "127.0.0.1",
      home,
      dbPath: join(home, "ephemeral.db"),
      logger: false,
      appOptions: { exposeMcp: false },
    });
    try {
      expect(running.attached).toBe(false);
      expect(running.port).toBeGreaterThan(0);
      const tokenEnv = await running.built!.mcpGateway.resolveEnvSecretsForThread({
        id: "t-ephemeral",
        actorId: "local-user",
        projectId: null,
        profileId: "p-1",
        title: "Ephemeral",
        permissionMode: "prompt",
        status: "idle",
        createdAt: 0,
        updatedAt: 0,
      });
      expect(tokenEnv.NOODLECUP_SERVER_URL).toBe(running.url);
      const res = (await forwardMcpMessageToBridge(
        "devtools",
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "time_now", arguments: {} } },
        tokenEnv,
      )) as any;
      expect(res.result.isError).toBe(false);
      const parsed = JSON.parse(res.result.content[0].text);
      expect(parsed.ok).toBe(true);
    } finally {
      await running.close();
    }
  });
});
