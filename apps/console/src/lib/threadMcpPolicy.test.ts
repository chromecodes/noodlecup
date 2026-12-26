import { describe, expect, it } from "vitest";
import {
  chipToolNames,
  countActiveOverrides,
  DEFAULT_TOOL_FILTER,
  describeOverrideState,
  effectiveFilterForRow,
  isToolAllowed,
  resolveEffectiveMcpPolicy,
  toggleOverrideTool,
  toggleToolFilter,
} from "./threadMcpPolicy.js";
import type { ThreadMcpOverrideRow } from "./phaseT9Types.js";

function row(partial: Partial<ThreadMcpOverrideRow> & Pick<ThreadMcpOverrideRow, "serverId">): ThreadMcpOverrideRow {
  return {
    threadId: "t1",
    enabled: null,
    allowedTools: null,
    deniedTools: [],
    updatedAt: 0,
    ...partial,
  };
}

describe("resolveEffectiveMcpPolicy", () => {
  it("falls back to allow-all when nothing is defined", () => {
    const result = resolveEffectiveMcpPolicy({});
    expect(result.source).toBe("default");
    expect(result.overridden).toBe(false);
    expect(result.effective).toEqual({ allowedTools: null, deniedTools: [] });
  });

  it("uses the global policy when no other level is set", () => {
    const result = resolveEffectiveMcpPolicy({ global: { allowedTools: null, deniedTools: ["bash"] } });
    expect(result.source).toBe("global");
    expect(result.effective.deniedTools).toEqual(["bash"]);
  });

  it("project beats global", () => {
    const result = resolveEffectiveMcpPolicy({
      global: { allowedTools: null, deniedTools: ["bash"] },
      project: { allowedTools: ["read"], deniedTools: [] },
    });
    expect(result.source).toBe("project");
    expect(result.effective.allowedTools).toEqual(["read"]);
  });

  it("thread override beats project and global", () => {
    const result = resolveEffectiveMcpPolicy({
      global: { allowedTools: null, deniedTools: ["bash"] },
      project: { allowedTools: ["read"], deniedTools: [] },
      thread: { allowedTools: null, deniedTools: ["write"] },
    });
    expect(result.source).toBe("thread");
    expect(result.overridden).toBe(true);
    expect(result.effective.deniedTools).toEqual(["write"]);
  });

  it("does not mutate the input levels", () => {
    const global = { allowedTools: null, deniedTools: ["bash"] };
    resolveEffectiveMcpPolicy({ global });
    expect(global.deniedTools).toEqual(["bash"]);
  });
});

describe("describeOverrideState", () => {
  it("no row → inherited", () => {
    expect(describeOverrideState(null)).toBe("inherited");
    expect(describeOverrideState(undefined)).toBe("inherited");
  });

  it("forced on/off rows", () => {
    expect(describeOverrideState(row({ serverId: "s", enabled: true }))).toBe("on");
    expect(describeOverrideState(row({ serverId: "s", enabled: false }))).toBe("off");
  });

  it("a no-op row (inherit + empty lists) stays inherited", () => {
    expect(describeOverrideState(row({ serverId: "s" }))).toBe("inherited");
  });

  it("tool edits without forced state are custom", () => {
    expect(describeOverrideState(row({ serverId: "s", deniedTools: ["bash"] }))).toBe("custom");
    expect(
      describeOverrideState(row({ serverId: "s", allowedTools: ["read", "write"] })),
    ).toBe("custom");
  });

  it("compares against the inherited filter, not the default", () => {
    const inherited = { allowedTools: null, deniedTools: ["bash"] };
    expect(describeOverrideState(row({ serverId: "s", deniedTools: ["bash"] }), inherited)).toBe("inherited");
    expect(describeOverrideState(row({ serverId: "s", deniedTools: ["bash", "write"] }), inherited)).toBe("custom");
  });
});

describe("countActiveOverrides", () => {
  it("counts only rows that change behaviour", () => {
    const rows = [
      row({ serverId: "a" }), // inherited no-op
      row({ serverId: "b", enabled: false }),
      row({ serverId: "c", deniedTools: ["bash"] }),
      row({ serverId: "d", enabled: true }),
    ];
    expect(countActiveOverrides(rows)).toBe(3);
    expect(countActiveOverrides([])).toBe(0);
  });
});

describe("effectiveFilterForRow", () => {
  it("returns a copy of the inherited filter when no row exists", () => {
    const inherited = { allowedTools: null, deniedTools: ["bash"] };
    const result = effectiveFilterForRow(null, inherited);
    expect(result).toEqual(inherited);
    expect(result.deniedTools).not.toBe(inherited.deniedTools);
  });

  it("uses the row's own lists when present", () => {
    const result = effectiveFilterForRow(
      row({ serverId: "s", allowedTools: ["read"], deniedTools: ["write"] }),
      { allowedTools: null, deniedTools: [] },
    );
    expect(result).toEqual({ allowedTools: ["read"], deniedTools: ["write"] });
  });
});

describe("toggleOverrideTool (reuses mcpPresets.toggleToolFilter)", () => {
  it("denies a tool in allow-all mode", () => {
    const result = toggleOverrideTool({ allowedTools: null, deniedTools: [] }, "bash", false);
    expect(result).toEqual({ allowedTools: null, deniedTools: ["bash"] });
  });

  it("allows a denied tool back", () => {
    const result = toggleOverrideTool({ allowedTools: null, deniedTools: ["bash"] }, "bash", true);
    expect(result).toEqual({ allowedTools: null, deniedTools: [] });
  });

  it("adds to the allowlist in allowlist mode", () => {
    const result = toggleOverrideTool({ allowedTools: ["read"], deniedTools: [] }, "write", true);
    expect(result).toEqual({ allowedTools: ["read", "write"], deniedTools: [] });
  });

  it("collapses an exhaustive allowlist back to allow-all (same semantics as mcpPresets)", () => {
    const result = toggleOverrideTool({ allowedTools: ["read"], deniedTools: [] }, "write", true, ["read", "write"]);
    expect(result).toEqual({ allowedTools: null, deniedTools: [] });
  });

  it("re-exported toggleToolFilter behaves identically to the original", () => {
    expect(toggleToolFilter(null, [], "x", false, [])).toEqual({ allowedTools: null, deniedTools: ["x"] });
    expect(isToolAllowed(null, ["x"], "y")).toBe(true);
    expect(isToolAllowed(null, ["x"], "x")).toBe(false);
    expect(isToolAllowed(["a"], [], "b")).toBe(false);
  });
});

describe("chipToolNames", () => {
  it("lists allowlist tools then denied tools, deduped", () => {
    expect(chipToolNames({ allowedTools: ["read", "write"], deniedTools: ["write", "bash"] })).toEqual([
      { name: "read", denied: false },
      { name: "write", denied: false },
      { name: "bash", denied: true },
    ]);
  });

  it("allow-all mode shows only denies", () => {
    expect(chipToolNames({ allowedTools: null, deniedTools: ["bash"] })).toEqual([{ name: "bash", denied: true }]);
  });

  it("default filter shows no chips", () => {
    expect(chipToolNames(DEFAULT_TOOL_FILTER)).toEqual([]);
  });
});