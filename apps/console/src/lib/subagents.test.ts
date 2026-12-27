import { describe, it, expect } from "vitest";
import {
  countSubagentsByStatus,
  linkifyThreadReferences,
  orderSubagentTree,
  parseThreadLinkHref,
  subagentForkSourceLabel,
  type SubagentSummary,
} from "./subagents.js";

function makeSub(overrides: Partial<SubagentSummary> & { id: string }): SubagentSummary {
  return {
    parentThreadId: null,
    title: overrides.id,
    status: "idle",
    model: "claude-sonnet-4",
    profileId: "p1",
    harnessId: "claude",
    updatedAt: 1000,
    eventCount: 10,
    forkSourceJson: null,
    depth: 1,
    ...overrides,
  };
}

describe("subagents helpers", () => {
  it("counts subagents by normalized status", () => {
    const counts = countSubagentsByStatus([
      { status: "running" },
      { status: "working" },
      { status: "error" },
      { status: "failed" },
      { status: "idle" },
      { status: "completed" },
    ]);
    expect(counts).toEqual({ total: 6, running: 2, error: 2, idle: 2 });
  });

  it("orders nested subagent tree depth-first without losing orphans", () => {
    const ordered = orderSubagentTree([
      makeSub({ id: "child-a", parentThreadId: "root", depth: 1 }),
      makeSub({ id: "child-b", parentThreadId: "root", depth: 1 }),
      makeSub({ id: "grand-a1", parentThreadId: "child-a", depth: 2 }),
      makeSub({ id: "orphan", parentThreadId: "missing", depth: 2 }),
    ]);
    expect(ordered.map((s) => s.id)).toEqual(["child-a", "grand-a1", "child-b", "orphan"]);
  });

  it("parses forkSourceJson safely", () => {
    expect(subagentForkSourceLabel(JSON.stringify({ source: "bb", forkMode: true }))).toBe("Forked from BB");
    expect(subagentForkSourceLabel(JSON.stringify({ source: "t3", forkMode: false }))).toBe("Imported from T3 Code");
    expect(subagentForkSourceLabel("{broken")).toBeNull();
    expect(subagentForkSourceLabel(null)).toBeNull();
  });

  it("parses noodlecup-thread:// links", () => {
    expect(parseThreadLinkHref("noodlecup-thread://abc-123")).toBe("abc-123");
    expect(parseThreadLinkHref("noodlecup-thread://a/b")).toBeNull();
    expect(parseThreadLinkHref("https://example.com")).toBeNull();
  });

  it("linkifies legacy cloned subagent summary lines", () => {
    const md = [
      "Cloned 2 subagent threads from bb:",
      "- Research API (11111111-2222-3333-4444-555555555555)",
      "- [Already linked](noodlecup-thread://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)",
    ].join("\n");
    const out = linkifyThreadReferences(md);
    expect(out).toContain("- [Research API](noodlecup-thread://11111111-2222-3333-4444-555555555555)");
    expect(out).toContain("- [Already linked](noodlecup-thread://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)");
  });
});
