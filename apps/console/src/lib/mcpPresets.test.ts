import { describe, expect, it } from "vitest";
import type { McpExposeStatus, McpImportCandidate, McpPresetRecord } from "./connectionsTypes.js";
import {
  filterImportableCandidates,
  formatMcpExposeUrl,
  filterPresetsByCategory,
  importCandidateKey,
  isToolAllowed,
  keyValueNames,
  parseKeyValueRows,
  toggleToolFilter,
} from "./mcpPresets.js";

describe("parseKeyValueRows", () => {
  it("trims keys and skips blank-key rows", () => {
    const rows = [
      { key: " GITHUB_TOKEN ", value: "ghp_x" },
      { key: "", value: "orphan" },
      { key: "   ", value: "also orphan" },
      { key: "LINEAR_API_KEY", value: "lin_x" },
    ];
    expect(parseKeyValueRows(rows)).toEqual([
      { key: "GITHUB_TOKEN", value: "ghp_x" },
      { key: "LINEAR_API_KEY", value: "lin_x" },
    ]);
  });

  it("keeps the last row when a key repeats (users fixing typos)", () => {
    const rows = [
      { key: "API_KEY", value: "first" },
      { key: "API_KEY", value: "second" },
    ];
    expect(parseKeyValueRows(rows)).toEqual([{ key: "API_KEY", value: "second" }]);
  });

  it("preserves values verbatim (never trims, never drops) and handles empty input", () => {
    expect(parseKeyValueRows([{ key: "K", value: "  spaced value  " }])).toEqual([
      { key: "K", value: "  spaced value  " },
    ]);
    expect(parseKeyValueRows([])).toEqual([]);
  });

  it("allows rows with empty values (key declared, value supplied later)", () => {
    expect(parseKeyValueRows([{ key: "TOKEN", value: "" }])).toEqual([{ key: "TOKEN", value: "" }]);
  });
});

describe("keyValueNames", () => {
  it("returns deduped trimmed key names only — values never appear", () => {
    const rows = [
      { key: " A ", value: "secret-a" },
      { key: "A", value: "secret-a-2" },
      { key: "", value: "orphan" },
      { key: "B", value: "" },
    ];
    expect(keyValueNames(rows)).toEqual(["A", "B"]);
    expect(JSON.stringify(keyValueNames(rows))).not.toContain("secret");
  });
});

describe("isToolAllowed", () => {
  it("treats null allowlist as allow-all", () => {
    expect(isToolAllowed(null, [], "read_file")).toBe(true);
    expect(isToolAllowed(null, ["read_file"], "read_file")).toBe(false);
  });

  it("requires membership in an explicit allowlist and no deny", () => {
    expect(isToolAllowed(["a", "b"], [], "a")).toBe(true);
    expect(isToolAllowed(["a", "b"], [], "c")).toBe(false);
    expect(isToolAllowed(["a"], ["a"], "a")).toBe(false);
  });
});

describe("toggleToolFilter", () => {
  it("deny path in allow-all mode appends to deniedTools", () => {
    expect(toggleToolFilter(null, [], "rm", false, ["ls", "rm"])).toEqual({
      allowedTools: null,
      deniedTools: ["rm"],
    });
  });

  it("allow path in allow-all mode clears a stale deny", () => {
    expect(toggleToolFilter(null, ["rm"], "rm", true, ["ls", "rm"])).toEqual({
      allowedTools: null,
      deniedTools: [],
    });
  });

  it("deny path in allowlist mode removes from allowedTools", () => {
    expect(toggleToolFilter(["a", "b"], [], "a", false, ["a", "b"])).toEqual({
      allowedTools: ["b"],
      deniedTools: [],
    });
  });

  it("allow path in allowlist mode adds to allowedTools and clears the tool's own deny", () => {
    expect(toggleToolFilter(["a"], ["b"], "b", true, ["a", "b", "c"])).toEqual({
      allowedTools: ["a", "b"],
      deniedTools: [],
    });
  });

  it("allow path leaves denies of OTHER tools untouched", () => {
    expect(toggleToolFilter(["a"], ["x"], "b", true, ["a", "b"])).toEqual({
      allowedTools: ["a", "b"],
      deniedTools: ["x"],
    });
  });

  it("collapses an exhaustive allowlist back to allow-all (null)", () => {
    const result = toggleToolFilter(["a", "b"], [], "c", true, ["a", "b", "c"]);
    expect(result).toEqual({ allowedTools: null, deniedTools: [] });
  });

  it("does not collapse when the denylist is non-empty or allTools unknown", () => {
    // deny non-empty (other tool still denied) → not exhaustive
    expect(toggleToolFilter(["a"], ["x"], "b", true, ["a", "b"])).toEqual({
      allowedTools: ["a", "b"],
      deniedTools: ["x"],
    });
    // allTools empty → nothing to be exhaustive about
    expect(toggleToolFilter([], [], "a", true, [])).toEqual({
      allowedTools: ["a"],
      deniedTools: [],
    });
  });

  it("is idempotent for duplicate denies", () => {
    expect(toggleToolFilter(null, ["rm"], "rm", false, ["rm"])).toEqual({
      allowedTools: null,
      deniedTools: ["rm"],
    });
  });
});

function candidate(overrides: Partial<McpImportCandidate> = {}): McpImportCandidate {
  return {
    source: "claude",
    name: "github",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    url: null,
    envNames: ["GITHUB_TOKEN"],
    headerNames: [],
    alreadyExists: false,
    ...overrides,
  };
}

describe("importCandidateKey", () => {
  it("is source:name", () => {
    expect(importCandidateKey(candidate({ source: "codex", name: "gh" }))).toBe("codex:gh");
  });
});

describe("filterImportableCandidates", () => {
  it("keeps only explicitly selected candidates", () => {
    const list = [candidate({ name: "a" }), candidate({ name: "b" })];
    const result = filterImportableCandidates(list, new Set(["claude:a"]));
    expect(result.map((c) => c.name)).toEqual(["a"]);
  });

  it("accepts a plain array of keys too", () => {
    const list = [candidate({ name: "a" }), candidate({ name: "b" })];
    const result = filterImportableCandidates(list, ["claude:b"]);
    expect(result.map((c) => c.name)).toEqual(["b"]);
  });

  it("dedupes structurally identical candidates from different sources (first wins)", () => {
    const list = [
      candidate({ source: "claude", name: "github" }),
      candidate({ source: "codex", name: "github" }), // same command/args
      candidate({ source: "gemini", name: "other", command: "uvx", args: ["mcp-other"] }),
    ];
    const result = filterImportableCandidates(list, new Set(["claude:github", "codex:github", "gemini:other"]));
    expect(result.map((c) => `${c.source}:${c.name}`)).toEqual(["claude:github", "gemini:other"]);
  });

  it("excludes alreadyExists candidates by default", () => {
    const list = [candidate({ name: "dup", alreadyExists: true }), candidate({ name: "fresh" })];
    const result = filterImportableCandidates(list, new Set(["claude:dup", "claude:fresh"]));
    expect(result.map((c) => c.name)).toEqual(["fresh"]);
  });

  it("includes alreadyExists candidates only when explicitly opted in", () => {
    const list = [candidate({ name: "dup", alreadyExists: true })];
    const result = filterImportableCandidates(list, new Set(["claude:dup"]), { includeExisting: true });
    expect(result.map((c) => c.name)).toEqual(["dup"]);
  });

  it("returns candidates in original preview order", () => {
    const list = [
      candidate({ source: "claude", name: "z" }),
      candidate({ source: "claude", name: "a" }),
      candidate({ source: "claude", name: "m" }),
    ];
    const result = filterImportableCandidates(list, new Set(["claude:z", "claude:a", "claude:m"]));
    expect(result.map((c) => c.name)).toEqual(["z", "a", "m"]);
  });
});

describe("formatMcpExposeUrl", () => {
  const base: McpExposeStatus = { enabled: true, url: "http://127.0.0.1:4317/mcp", toolCount: 3, tokenConfigured: true };

  it("returns the url trimmed of whitespace and trailing slashes", () => {
    expect(formatMcpExposeUrl({ ...base, url: "  http://127.0.0.1:4317/mcp///  " })).toBe(
      "http://127.0.0.1:4317/mcp",
    );
  });

  it("returns an em dash when no url is reported (never fabricates a link)", () => {
    expect(formatMcpExposeUrl({ ...base, url: "" })).toBe("—");
    expect(formatMcpExposeUrl({ ...base, url: "   " })).toBe("—");
  });

  it("works regardless of the enabled flag (display helper)", () => {
    expect(formatMcpExposeUrl({ ...base, enabled: false })).toBe("http://127.0.0.1:4317/mcp");
  });
});

describe("filterPresetsByCategory (Phase T9 D5)", () => {
  const preset = (id: string, name: string, category: string): McpPresetRecord => ({
    id,
    name,
    description: "",
    category,
    transport: "stdio",
    command: "npx",
    args: [],
    url: null,
    envNames: [],
    headerNames: [],
    docsUrl: null,
  });

  const presets = [
    preset("github", "GitHub", "Dev"),
    preset("postgres-mcp", "Postgres", "Database"),
    preset("kubernetes", "Kubernetes", "Infra & Observability"),
    preset("prometheus-grafana", "Prometheus & Grafana", "Infra & Observability"),
    preset("slack", "Slack", "Comms & Productivity"),
    preset("notion", "Notion", "Comms & Productivity"),
    preset("gmail", "Gmail", "Comms & Productivity"),
    preset("mystery", "Mystery Tool", "Uncategorized"),
  ];

  it("\"all\" returns everything in order", () => {
    expect(filterPresetsByCategory(presets, "all")).toHaveLength(presets.length);
  });

  it("buckets dev presets", () => {
    expect(filterPresetsByCategory(presets, "dev").map((p) => p.id)).toEqual(["github"]);
  });

  it("buckets database presets", () => {
    expect(filterPresetsByCategory(presets, "database").map((p) => p.id)).toEqual(["postgres-mcp"]);
  });

  it("buckets deploy & infra presets (kubernetes lands via name/id)", () => {
    const ids = filterPresetsByCategory(presets, "deploy-infra").map((p) => p.id);
    expect(ids).toContain("kubernetes");
  });

  it("buckets observability presets (prometheus/grafana via name)", () => {
    const ids = filterPresetsByCategory(presets, "observability").map((p) => p.id);
    expect(ids).toContain("prometheus-grafana");
  });

  it("buckets comms & productivity presets", () => {
    const ids = filterPresetsByCategory(presets, "comms-productivity").map((p) => p.id);
    expect(ids.sort()).toEqual(["gmail", "notion", "slack"]);
  });

  it("never hides unmatched presets from \"all\" (honest degradation)", () => {
    expect(filterPresetsByCategory(presets, "dev")).not.toContainEqual(presets[7]);
    expect(filterPresetsByCategory(presets, "all")).toContainEqual(presets[7]);
  });

  it("returns a fresh array (never mutates the input)", () => {
    const result = filterPresetsByCategory(presets, "all");
    expect(result).not.toBe(presets);
  });
});
