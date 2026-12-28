import { describe, it, expect } from "vitest";
import {
  buildSubagentTree,
  collectSubagentTreeExpandableIds,
  countSubagentsByStatus,
  flattenVisibleSubagentTree,
  linkifyThreadReferences,
  orderSubagentTree,
  parseThreadLinkHref,
  splitNoticeThreadLinks,
  subagentForkSourceLabel,
  subagentOriginBadgeLabel,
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

  describe("buildSubagentTree", () => {
    it("builds multi-level nesting with honest descendant counts", () => {
      const tree = buildSubagentTree([
        makeSub({ id: "root-a", parentThreadId: "top", updatedAt: 100 }),
        makeSub({ id: "root-b", parentThreadId: "top", updatedAt: 200 }),
        makeSub({ id: "mid", parentThreadId: "root-a", updatedAt: 300 }),
        makeSub({ id: "leaf", parentThreadId: "mid", updatedAt: 400 }),
      ]);
      expect(tree.map((n) => n.item.id)).toEqual(["root-a", "root-b"]);
      const rootA = tree[0]!;
      expect(rootA.hasChildren).toBe(true);
      expect(rootA.descendantCount).toBe(2); // mid + leaf
      const mid = rootA.children[0]!;
      expect(mid.item.id).toBe("mid");
      expect(mid.descendantCount).toBe(1);
      expect(mid.children[0]!.item.id).toBe("leaf");
      expect(mid.children[0]!.hasChildren).toBe(false);
      expect(mid.children[0]!.descendantCount).toBe(0);
      expect(tree[1]!.hasChildren).toBe(false);
    });

    it("promotes orphans whose parentThreadId is missing to top level", () => {
      const tree = buildSubagentTree([
        makeSub({ id: "kid", parentThreadId: "ghost-parent" }),
        makeSub({ id: "solo" }),
      ]);
      expect(tree.map((n) => n.item.id)).toEqual(["kid", "solo"]);
    });

    it("guards against parent cycles by promoting cycle members to top level", () => {
      const tree = buildSubagentTree([
        makeSub({ id: "a", parentThreadId: "b" }),
        makeSub({ id: "b", parentThreadId: "a" }),
      ]);
      expect(tree).toHaveLength(1);
      expect(tree[0]!.item.id).toBe("a");
      expect(tree[0]!.children.map((n) => n.item.id)).toEqual(["b"]);
      expect(tree[0]!.children[0]!.children).toHaveLength(0);
    });

    it("orders siblings deterministically by updatedAt then insertion order", () => {
      const tree = buildSubagentTree([
        makeSub({ id: "late", parentThreadId: "p", updatedAt: 300 }),
        makeSub({ id: "first", parentThreadId: "p", updatedAt: 100 }),
        makeSub({ id: "tie-2", parentThreadId: "p", updatedAt: 200 }),
        makeSub({ id: "tie-1", parentThreadId: "p", updatedAt: 200 }),
      ]);
      // `updatedAt` ascending; ties keep insertion order (tie-2 was inserted first).
      expect(tree.map((n) => n.item.id)).toEqual(["first", "tie-2", "tie-1", "late"]);
    });

    it("handles empty input and self-parents", () => {
      expect(buildSubagentTree([])).toEqual([]);
      const tree = buildSubagentTree([makeSub({ id: "self", parentThreadId: "self" })]);
      expect(tree.map((n) => n.item.id)).toEqual(["self"]);
      expect(tree[0]!.hasChildren).toBe(false);
    });

    it("collects every expandable id for Expand all / Collapse all", () => {
      const tree = buildSubagentTree([
        makeSub({ id: "r", parentThreadId: "top" }),
        makeSub({ id: "c1", parentThreadId: "r" }),
        makeSub({ id: "c2", parentThreadId: "r" }),
        makeSub({ id: "g1", parentThreadId: "c1" }),
      ]);
      expect(collectSubagentTreeExpandableIds(tree)).toEqual(["r", "c1"]);
    });
  });

  describe("flattenVisibleSubagentTree", () => {
    const tree = buildSubagentTree([
      makeSub({ id: "r", parentThreadId: "top", updatedAt: 100 }),
      makeSub({ id: "a", parentThreadId: "r", updatedAt: 200 }),
      makeSub({ id: "b", parentThreadId: "r", updatedAt: 300 }),
      makeSub({ id: "c", parentThreadId: "b", updatedAt: 400 }),
    ]);

    it("flattens fully expanded trees with connector booleans", () => {
      const rows = flattenVisibleSubagentTree(tree, new Set());
      expect(rows.map((r) => [r.node.item.id, r.depth, r.isLast])).toEqual([
        ["r", 0, true],
        ["a", 1, false],
        ["b", 1, true],
        ["c", 2, true],
      ]);
      // Depth-0 rows have no ancestor guides.
      expect(rows[0]!.ancestorContinues).toEqual([]);
      // `a` keeps the root's guide alive below it; `b` (last child) does not.
      expect(rows[1]!.ancestorContinues).toEqual([true]);
      expect(rows[2]!.ancestorContinues).toEqual([false]);
      // `c`: root's guide stops at b's subtree; b's guide stops at c.
      expect(rows[3]!.ancestorContinues).toEqual([false, false]);
    });

    it("hides the whole subtree of collapsed nodes and keeps guides crisp", () => {
      const rows = flattenVisibleSubagentTree(tree, new Set(["b"]));
      expect(rows.map((r) => r.node.item.id)).toEqual(["r", "a", "b"]);
      expect(rows[1]!.ancestorContinues).toEqual([true]);
      expect(rows[2]!.isLast).toBe(true);
    });

    it("hides descendants of deep nodes when a mid-level node is collapsed", () => {
      const deep = buildSubagentTree([
        makeSub({ id: "r", parentThreadId: "top" }),
        makeSub({ id: "m", parentThreadId: "r" }),
        makeSub({ id: "leaf", parentThreadId: "m" }),
      ]);
      const rows = flattenVisibleSubagentTree(deep, new Set(["m"]));
      expect(rows.map((r) => r.node.item.id)).toEqual(["r", "m"]);
      // Collapsing the root hides its whole subtree (m + leaf) too.
      expect(flattenVisibleSubagentTree(deep, new Set(["m", "r"]))).toHaveLength(1);
    });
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

  it("derives honest monochrome origin badge labels and splits notice thread links", () => {
    expect(subagentOriginBadgeLabel({ originKind: "spawn", forkSourceJson: null })).toBe("Spawned");
    expect(subagentOriginBadgeLabel({ originKind: "import", forkSourceJson: null })).toBe("Imported");
    expect(
      subagentOriginBadgeLabel({ originKind: "import", forkSourceJson: JSON.stringify({ source: "bb", forkMode: true }) }),
    ).toBeNull();
    expect(subagentOriginBadgeLabel({ originKind: "manual", forkSourceJson: null })).toBeNull();

    const segments = splitNoticeThreadLinks("[Subagent completed] [Verify](noodlecup-thread://sub-42) — Done.");
    expect(segments).toEqual([
      { kind: "text", text: "[Subagent completed] " },
      { kind: "thread_link", label: "Verify", threadId: "sub-42" },
      { kind: "text", text: " — Done." },
    ]);
  });
});
