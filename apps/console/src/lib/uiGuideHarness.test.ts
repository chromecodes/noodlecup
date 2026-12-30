import { describe, expect, it } from "vitest";
import type { HarnessInfo } from "../api.js";
import type { ProfileRecord } from "@noodlecup/domain";
import type { McpServerRecordExtended } from "./connectionsTypes.js";
import {
  AGENT_PLAYBOOK_TOPICS,
  BUILTIN_TOOL_CATALOG,
  RUNTIME_ENV_VARS,
  buildHarnessGuideMarkdown,
  countToolsByServer,
  deriveSnapshotStatuses,
  filterToolCatalog,
  formatBuiltinId,
  formatHarnessStatusSummary,
  formatMcpScope,
  formatToolCount,
  summarizeHarnessCapabilities,
  summarizeProfileStatuses,
} from "./uiGuideHarness.js";

function profile(overrides: Partial<ProfileRecord>): ProfileRecord {
  return {
    id: "p1",
    actorId: "a1",
    harnessId: "pi",
    name: "Main",
    authMethod: "api_key",
    credentialDir: "/home/u/.pi",
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as ProfileRecord;
}

const harness = (harnessId: string, over: Partial<HarnessInfo> = {}): HarnessInfo => ({
  harnessId,
  displayName: harnessId,
  capabilities: { manualCompaction: true, contextUsage: true, fork: true, editMessage: false },
  authMethods: [],
  ...over,
});

function server(over: Partial<McpServerRecordExtended>): McpServerRecordExtended {
  return {
    id: "s1",
    actorId: "a1",
    name: "srv",
    transport: "stdio",
    command: "node",
    args: [],
    url: null,
    envNames: [],
    enabled: true,
    scope: "global",
    projectId: null,
    builtinId: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  } as McpServerRecordExtended;
}

describe("summarizeProfileStatuses", () => {
  it("counts honest status buckets", () => {
    const counts = summarizeProfileStatuses([
      profile({ id: "1", status: "ready" }),
      profile({ id: "2", status: "ready" }),
      profile({ id: "3", status: "needs_auth" }),
      profile({ id: "4", status: "error" }),
      profile({ id: "5", status: "rate_limited" }),
    ]);
    expect(counts).toEqual({ ready: 2, needs_auth: 1, error: 1, other: 1, total: 5 });
  });

  it("scopes by harness id", () => {
    const counts = summarizeProfileStatuses(
      [profile({ harnessId: "pi" }), profile({ harnessId: "opencode", status: "error" })],
      "opencode",
    );
    expect(counts.total).toBe(1);
    expect(counts.error).toBe(1);
  });

  it("returns zeros for an empty list", () => {
    expect(summarizeProfileStatuses([])).toEqual({ ready: 0, needs_auth: 0, error: 0, other: 0, total: 0 });
  });
});

describe("formatHarnessStatusSummary", () => {
  it("formats buckets and the empty case honestly", () => {
    expect(formatHarnessStatusSummary({ ready: 3, needs_auth: 1, error: 0, other: 0, total: 4 })).toBe(
      "3 ready · 1 needs auth",
    );
    expect(formatHarnessStatusSummary({ ready: 1, needs_auth: 0, error: 0, other: 0, total: 1 })).toBe("1 ready");
    expect(formatHarnessStatusSummary({ ready: 0, needs_auth: 0, error: 0, other: 0, total: 0 })).toBe("No profiles");
    expect(formatHarnessStatusSummary({ ready: 0, needs_auth: 0, error: 0, other: 2, total: 2 })).toBe("2 other");
  });
});

describe("summarizeHarnessCapabilities", () => {
  it("maps live capability flags to labels", () => {
    expect(summarizeHarnessCapabilities(harness("pi"))).toEqual(["fork", "context usage", "manual compaction"]);
    expect(summarizeHarnessCapabilities(harness("x", { capabilities: { manualCompaction: false, contextUsage: false, fork: false, editMessage: false } }))).toEqual([]);
  });
});

describe("RUNTIME_ENV_VARS", () => {
  it("documents the expected runtime variables with no values", () => {
    const names = RUNTIME_ENV_VARS.map((v) => v.name);
    expect(names).toEqual([
      "NOODLECUP_HOME",
      "NOODLECUP_DB",
      "NOODLECUP_PROJECT_ID",
      "NOODLECUP_THREAD_ID",
      "NOODLECUP_CWD",
      "NOODLECUP_BROWSER_SESSION",
      "NOODLECUP_SERVER_URL",
      "NOODLECUP_INTERNAL_MCP_TOKEN",
      "ELECTRON_RUN_AS_NODE",
    ]);
    for (const v of RUNTIME_ENV_VARS) {
      expect(v.purpose.length).toBeGreaterThan(10);
      expect(v.injectedBy.length).toBeGreaterThan(3);
      // Values never appear — a `=` assignment or hex token would leak one.
      expect(v.purpose).not.toMatch(/=\s*\S/);
      expect(v.purpose).not.toMatch(/\b[0-9a-f]{16,}\b/i);
    }
    expect(RUNTIME_ENV_VARS.find((v) => v.name === "NOODLECUP_INTERNAL_MCP_TOKEN")?.isSecret).toBe(true);
  });
});

describe("BUILTIN_TOOL_CATALOG", () => {
  it("has unique, verified tool names per server", () => {
    const seen = new Set<string>();
    for (const t of BUILTIN_TOOL_CATALOG) {
      const key = `${t.server}:${t.name}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(t.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(t.usage.length).toBeGreaterThan(10);
      expect(t.exampleArgs.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("covers the verified built-in server tool sets", () => {
    expect(countToolsByServer(BUILTIN_TOOL_CATALOG)).toEqual({ browser: 27, devtools: 56, orchestration: 10 });
    expect(BUILTIN_TOOL_CATALOG).toHaveLength(93);
  });
});

describe("filterToolCatalog", () => {
  it("filters by server and query across name and usage", () => {
    expect(filterToolCatalog(BUILTIN_TOOL_CATALOG, "", "orchestration").every((t) => t.server === "orchestration")).toBe(true);
    // "snapshot" matches both the tool name and usages mentioning snapshot refs.
    expect(filterToolCatalog(BUILTIN_TOOL_CATALOG, "snapshot", null).map((t) => t.name)).toEqual([
      "browser_snapshot",
      "browser_click",
    ]);
    expect(filterToolCatalog(BUILTIN_TOOL_CATALOG, "GRAPH", null).map((t) => t.name)).toEqual(["graph_overview", "graph_context"]);
    expect(filterToolCatalog(BUILTIN_TOOL_CATALOG, "  ", null).length).toBe(BUILTIN_TOOL_CATALOG.length);
  });
});

describe("live server display helpers", () => {
  it("keeps unknown tool counts honest", () => {
    expect(formatToolCount(null)).toBe("—");
    expect(formatToolCount(undefined)).toBe("—");
    expect(formatToolCount(0)).toBe("0");
    expect(formatToolCount(12)).toBe("12");
  });

  it("labels scope and builtin ids", () => {
    expect(formatMcpScope(server({ scope: "global", projectId: null }))).toBe("global");
    expect(formatMcpScope(server({ scope: "project", projectId: "p1" }))).toBe("project");
    expect(formatBuiltinId(null)).toBeNull();
    expect(formatBuiltinId("noodlecup-browser")).toBe("noodlecup-browser");
    expect(formatBuiltinId("builtin:noodlecup-browser")).toBe("noodlecup-browser");
  });
});

describe("AGENT_PLAYBOOK_TOPICS", () => {
  it("ships six copy-ready topics with snippets", () => {
    expect(AGENT_PLAYBOOK_TOPICS.length).toBe(6);
    for (const topic of AGENT_PLAYBOOK_TOPICS) {
      expect(topic.points.length).toBeGreaterThanOrEqual(3);
      expect(topic.snippet.length).toBeGreaterThan(20);
      expect(topic.snippet).not.toMatch(/sk-[a-z0-9]|ghp_[A-Za-z0-9]/);
    }
    const ids = AGENT_PLAYBOOK_TOPICS.map((t) => t.id);
    expect(ids).toEqual(["workspace-files", "browser-web", "subagents", "dev-git-infra", "memory-time-secrets", "safety-guardrails"]);
  });
});

describe("buildHarnessGuideMarkdown", () => {
  it("renders live data with counts and honest tool counts", () => {
    const md = buildHarnessGuideMarkdown({
      harnesses: [harness("pi", { displayName: "Pi", authMethods: [{ id: "api_key", label: "API Key", kind: "api_key" }] })],
      profiles: [profile({ status: "ready" }), profile({ status: "needs_auth", id: "p2" })],
      servers: [server({ name: "noodlecup-browser", builtinId: "builtin:noodlecup-browser", lastToolCount: null })],
      presets: [],
      generatedAt: 0,
    });
    expect(md).toContain("**Pi** (`pi`)");
    expect(md).toContain("profiles: 1 ready · 1 needs auth");
    expect(md).toContain("tools: —");
    expect(md).toContain("No curated presets available.");
    expect(md).toContain("`NOODLECUP_INTERNAL_MCP_TOKEN` *(ephemeral secret, env-only)*");
  });

  it("degrades honestly when sources are unavailable", () => {
    const md = buildHarnessGuideMarkdown({ harnesses: null, profiles: null, servers: null, presets: null, generatedAt: null });
    expect(md).toContain("Harness catalog unavailable");
    expect(md).toContain("MCP server list unavailable");
    expect(md).toContain("Preset catalog unavailable");
    expect(md).toContain("timestamp unavailable");
    expect(deriveSnapshotStatuses({ harnesses: null, profiles: null, servers: null, presets: null, generatedAt: null }).every((s) => !s.loaded)).toBe(true);
  });

  it("never emits secret-looking values", () => {
    const md = buildHarnessGuideMarkdown({
      harnesses: [harness("pi")],
      profiles: [profile({})],
      servers: [server({ name: "srv", lastToolCount: 7 })],
      presets: null,
      generatedAt: 1_700_000_000_000,
    });
    expect(md).not.toMatch(/\b[0-9a-f]{32,}\b/i);
    expect(md).not.toMatch(/sk-[A-Za-z0-9]/);
  });
});
