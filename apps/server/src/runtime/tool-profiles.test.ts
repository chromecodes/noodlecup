import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// (Catalog verification lives below — a runtime read of the console's
// uiGuideHarness.ts, the single source of real built-in tool names.) — zero invented tools, zero drift.
import {
  filterToolsByProfile,
  formatTokenEstimate,
  mergeProfileOverrides,
  resolveToolProfile,
  summarizeToolProfiles,
  TOOL_PROFILE_DEFS,
  TOOL_PROFILE_IDS,
  estimateToolSchemaTokens,
  type ProfileToolLike,
} from "./tool-profiles.js";

// ---------------------------------------------------------------------------
// Catalog cross-check — zero invented tool names
// ---------------------------------------------------------------------------

// Verified catalog: read from the console's uiGuideHarness.ts at runtime (the
// single source of real built-in tool names, each documented as verified
// against the actual MCP server sources). A runtime read (not an import) keeps
// the server build's rootDir clean while still pinning profiles to real names —
// zero invented tools, zero drift.
const HARNESS_URL = new URL("../../../console/src/lib/uiGuideHarness.ts", import.meta.url);
const harnessSource = readFileSync(HARNESS_URL, "utf8");
const catalogSource = harnessSource.slice(harnessSource.indexOf("BUILTIN_TOOL_CATALOG"));
const CATALOG_ROW_RE = /\{\s*server:\s*"([a-z_]+)",\s*name:\s*"([a-z0-9_]+)"/g;

function verifiedCatalog(): Array<{ server: string; name: string }> {
  const rows: Array<{ server: string; name: string }> = [];
  for (const match of catalogSource.matchAll(CATALOG_ROW_RE)) {
    rows.push({ server: match[1]!, name: match[2]! });
  }
  return rows;
}

describe("tool profile definitions vs real tool catalog", () => {
  const realNames = new Set(verifiedCatalog().map((t) => t.name));
  expect(realNames.size).toBeGreaterThan(50); // parse actually found the catalog

  it("every explicit profile tool name exists in the verified built-in catalog", () => {
    for (const def of Object.values(TOOL_PROFILE_DEFS)) {
      for (const name of def.tools) {
        expect(realNames.has(name), `${def.id} references unknown tool "${name}"`).toBe(true);
      }
    }
  });

  it("every profile server id is a real built-in MCP server id", () => {
    const realServers = new Set(verifiedCatalog().map((t) => t.server));
    for (const def of Object.values(TOOL_PROFILE_DEFS)) {
      for (const server of def.servers) {
        expect(realServers.has(server as never), `${def.id} references unknown server "${server}"`).toBe(true);
      }
    }
  });

  it("minimal's explicit names all exist; frontend/backend include their whole servers", () => {
    expect(TOOL_PROFILE_DEFS.minimal.tools.length).toBeGreaterThan(0);
    expect(TOOL_PROFILE_DEFS.frontend.servers).toContain("browser");
    expect(TOOL_PROFILE_DEFS.backend_infra.servers).toEqual(["devtools", "orchestration"]);
    expect(TOOL_PROFILE_DEFS.full.servers).toEqual(["browser", "devtools", "orchestration"]);
  });

  it("exposes exactly the four documented profile ids in order", () => {
    expect(TOOL_PROFILE_IDS).toEqual(["minimal", "frontend", "backend_infra", "full"]);
  });
});

// ---------------------------------------------------------------------------
// resolveToolProfile
// ---------------------------------------------------------------------------

describe("resolveToolProfile", () => {
  it("resolves known ids and returns null for unknown ones", () => {
    expect(resolveToolProfile("minimal")?.id).toBe("minimal");
    expect(resolveToolProfile("frontend")?.id).toBe("frontend");
    expect(resolveToolProfile("backend_infra")?.id).toBe("backend_infra");
    expect(resolveToolProfile("full")?.id).toBe("full");
    expect(resolveToolProfile("turbo")).toBeNull();
    expect(resolveToolProfile("")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// filterToolsByProfile
// ---------------------------------------------------------------------------

/** Live-shaped fixture list mirroring the real built-in catalog. */
function fixtureTools(): ProfileToolLike[] {
  return verifiedCatalog().map((t) => ({
    name: t.name,
    server: t.server,
    description: `Verified ${t.server} tool.`,
  }));
}

describe("filterToolsByProfile", () => {
  it("minimal keeps only the small explicit set", () => {
    const tools = fixtureTools();
    const kept = filterToolsByProfile(tools, "minimal");
    expect(kept.length).toBe(TOOL_PROFILE_DEFS.minimal.tools.length);
    expect(kept.map((t) => t.name).sort()).toEqual([...TOOL_PROFILE_DEFS.minimal.tools].sort());
  });

  it("frontend keeps the whole browser server plus its explicit extras", () => {
    const tools = fixtureTools();
    const kept = filterToolsByProfile(tools, "frontend");
    const keptNames = new Set(kept.map((t) => t.name));
    const browserCount = tools.filter((t) => t.server === "browser").length;
    expect(kept.length).toBe(browserCount + TOOL_PROFILE_DEFS.frontend.tools.length);
    expect(keptNames.has("browser_click")).toBe(true);
    expect(keptNames.has("run_checks")).toBe(true);
    expect(keptNames.has("graph_overview")).toBe(true);
    expect(keptNames.has("docker_status")).toBe(false); // devtools server excluded
    expect(keptNames.has("spawn_subagent")).toBe(false); // orchestration excluded
  });

  it("backend_infra keeps devtools + orchestration servers and drops browser-only tools", () => {
    const tools = fixtureTools();
    const kept = filterToolsByProfile(tools, "backend_infra");
    const keptNames = new Set(kept.map((t) => t.name));
    expect(keptNames.has("run_checks")).toBe(true);
    expect(keptNames.has("docker_status")).toBe(true);
    expect(keptNames.has("spawn_subagent")).toBe(true);
    expect(keptNames.has("memory_save")).toBe(true); // inside devtools server
    expect(keptNames.has("browser_click")).toBe(false);
    expect(keptNames.has("web_search")).toBe(false); // browser server
  });

  it("full keeps everything", () => {
    const tools = fixtureTools();
    expect(filterToolsByProfile(tools, "full").length).toBe(tools.length);
  });

  it("include overrides add tools; exclude overrides remove them; exclude wins", () => {
    const tools = fixtureTools();

    const withInclude = filterToolsByProfile(tools, "minimal", { include: ["docker_status"] });
    expect(withInclude.map((t) => t.name)).toContain("docker_status");

    const withExclude = filterToolsByProfile(tools, "minimal", { exclude: ["time_now"] });
    expect(withExclude.map((t) => t.name)).not.toContain("time_now");

    const both = filterToolsByProfile(tools, "minimal", {
      include: ["docker_status"],
      exclude: ["docker_status", "web_search"],
    });
    const names = both.map((t) => t.name);
    expect(names).not.toContain("docker_status");
    expect(names).not.toContain("web_search");
  });

  it("merges override layers global → project → thread with dedupe", () => {
    const merged = mergeProfileOverrides(
      { include: ["docker_status", "k8s_pods"], exclude: ["time_now"] },
      { include: ["docker_status"] }, // duplicate include — deduped
      { exclude: ["k8s_pods"] }, // thread excludes what global included
    );
    expect(merged.include).toEqual(["docker_status"]);
    expect(merged.exclude).toEqual(["time_now", "k8s_pods"]);
  });

  it("merged layers feed filtering; unknown profile id degrades honestly to all tools", () => {
    const tools = fixtureTools();
    const overrides = mergeProfileOverrides({ include: ["web_search"] }, { exclude: ["web_search"] });
    expect(filterToolsByProfile(tools, "minimal", overrides).map((t) => t.name)).not.toContain("web_search");
    expect(filterToolsByProfile(tools, "nope", overrides).length).toBe(tools.length);
  });

  it("passes extra tool fields through untouched (live MCP tool lists)", () => {
    const tools = [{ name: "run_checks", server: "devtools", extra: { nested: true } }];
    const kept = filterToolsByProfile(tools, "backend_infra");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toEqual(tools[0]);
  });
});

// ---------------------------------------------------------------------------
// Honest token estimation & summaries
// ---------------------------------------------------------------------------

describe("estimateToolSchemaTokens", () => {
  it("approximates Math.ceil(chars / 4) over name + description + schema", () => {
    const tools: ProfileToolLike[] = [
      { name: "run_checks", description: "Run checks.", inputSchema: { type: "object" } },
    ];
    const chars = JSON.stringify({ name: "run_checks", description: "Run checks.", inputSchema: { type: "object" } }).length;
    expect(estimateToolSchemaTokens(tools)).toBe(Math.ceil(chars / 4));
  });

  it("returns 0 for an empty list and grows with the list", () => {
    expect(estimateToolSchemaTokens([])).toBe(0);
    const one = estimateToolSchemaTokens([{ name: "time_now" }]);
    expect(one).toBeGreaterThan(0);
    expect(estimateToolSchemaTokens([{ name: "time_now" }, { name: "run_checks" }])).toBeGreaterThan(one);
  });
});

describe("formatTokenEstimate", () => {
  it("always prefixes the honest ~ marker and groups digits", () => {
    expect(formatTokenEstimate(1400)).toBe("~1,400");
    expect(formatTokenEstimate(0)).toBe("~0");
  });
});

describe("summarizeToolProfiles", () => {
  it("summarizes live counts and honest reductions vs full", () => {
    const tools = fixtureTools();
    const summaries = summarizeToolProfiles(tools);
    expect(summaries.map((s) => s.id)).toEqual(["minimal", "frontend", "backend_infra", "full"]);

    const minimal = summaries[0]!;
    expect(minimal.count).toBe(TOOL_PROFILE_DEFS.minimal.tools.length);
    expect(minimal.total).toBe(tools.length);
    expect(minimal.estTokens).toBeLessThan(minimal.fullEstTokens);
    expect(minimal.reductionPct).toBeGreaterThan(50); // tiny footprint claim holds
    expect(minimal.fullEstTokens).toBe(summaries[3]!.fullEstTokens);

    const full = summaries[3]!;
    expect(full.count).toBe(tools.length);
    expect(full.estTokens).toBe(full.fullEstTokens);
    expect(full.reductionPct).toBe(0);
  });

  it("never overstates: full is the largest estimate", () => {
    const tools = fixtureTools();
    const summaries = summarizeToolProfiles(tools);
    for (const s of summaries) {
      expect(s.estTokens).toBeLessThanOrEqual(s.fullEstTokens);
    }
  });
});
