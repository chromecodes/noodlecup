import { describe, expect, it } from "vitest";
import {
  SnapshotRefRegistry,
  buildCompactSnapshot,
  compactRef,
  formatCompactSnapshotNode,
  isElementRef,
  stripCompactRef,
} from "./snapshot-refs.js";
import type { SnapshotNode, SnapshotResult } from "./types.js";

function node(overrides: Partial<SnapshotNode> = {}): SnapshotNode {
  return { ref: "e1", role: "button", name: "Go", depth: 1, ...overrides };
}

function snapshot(nodes: SnapshotNode[] = [node()]): SnapshotResult {
  return {
    tab: { id: "t1", url: "https://example.com/", title: "Example", active: true },
    nodes,
    text: "raw snapshot text",
  };
}

describe("snapshot ref helpers", () => {
  it("normalizes raw, compact, and bracketed element refs", () => {
    expect(isElementRef("e1")).toBe(true);
    expect(isElementRef("@e12")).toBe(true);
    expect(isElementRef("[e3]")).toBe(true);
    expect(isElementRef("@e1 ")).toBe(true);
    expect(isElementRef("#main button")).toBe(false);
    expect(isElementRef("@foo")).toBe(false);

    expect(stripCompactRef("@e1")).toBe("e1");
    expect(stripCompactRef("[e2]")).toBe("e2");
    expect(stripCompactRef(" e3 ")).toBe("e3");
    expect(stripCompactRef("#main")).toBe("#main");

    expect(compactRef("e1")).toBe("@e1");
    expect(compactRef("@e1")).toBe("@e1");
    expect(compactRef("[e2]")).toBe("@e2");
  });

  it("builds compact snapshots with @eN refs and tight accessible lines", () => {
    const built = buildCompactSnapshot(
      snapshot([
        node({ ref: "e1", role: "heading", name: "Welcome", depth: 1 }),
        node({ ref: "e2", role: "textbox", name: "Search", value: "cats", depth: 2 }),
        node({ ref: "e3", role: "checkbox", name: "Remember me", checked: true, depth: 2 }),
        node({ ref: "e4", role: "button", name: "Delete", disabled: true, depth: 3 }),
        node({ ref: "e5", role: "link", name: "Docs", href: "https://example.com/docs", depth: 1 }),
      ]),
    );
    expect(built.url).toBe("https://example.com/");
    expect(built.title).toBe("Example");
    expect(built.nodeCount).toBe(5);
    expect(built.nodes[0]).toMatchObject({ ref: "@e1", role: "heading", name: "Welcome" });
    expect(built.text).toBe(
      [
        '@e1 heading "Welcome"',
        '  @e2 textbox "Search" value="cats"',
        '  @e3 checkbox "Remember me" [checked]',
        '    @e4 button "Delete" [disabled]',
        '@e5 link "Docs" https://example.com/docs',
      ].join("\n"),
    );
    expect(formatCompactSnapshotNode(node({ ref: "e9", role: "", name: undefined, depth: 0 }))).toBe(
      "@e9 element",
    );
  });

  it("records, looks up, invalidates, and revives refs", () => {
    const registry = new SnapshotRefRegistry();
    registry.record(snapshot([node({ ref: "e1" }), node({ ref: "e2", name: "Two" })]));
    expect(registry.size()).toBe(2);
    expect(registry.lookup("e1")?.name).toBe("Go");
    expect(registry.lookup("@e2")?.name).toBe("Two");
    expect(registry.lookup("[e2]")?.name).toBe("Two");
    expect(registry.lookup("#selector")).toBeUndefined();
    expect(registry.isStale("e1")).toBe(false);

    registry.invalidate();
    expect(registry.size()).toBe(0);
    expect(registry.lookup("e1")).toBeUndefined();
    expect(registry.isStale("e1")).toBe(true);
    expect(registry.isStale("@e2")).toBe(true);
    expect(registry.isStale("e9")).toBe(false);

    registry.record(snapshot([node({ ref: "e1" })]));
    expect(registry.isStale("e1")).toBe(false);
    expect(registry.lookup("e1")?.ref).toBe("e1");
    // e2 was not re-recorded, so it remains stale.
    expect(registry.isStale("e2")).toBe(true);
  });

  it("keeps per-tab snapshots isolated while reporting stale refs globally", () => {
    const registry = new SnapshotRefRegistry();
    registry.record(snapshot([node({ ref: "e1" })]), "tab-a");
    registry.record(snapshot([node({ ref: "e1" }), node({ ref: "e2" })], ), "tab-b");
    expect(registry.lookup("e1", "tab-a")?.name).toBe("Go");
    expect(registry.lookup("e2", "tab-a")).toBeUndefined();
    expect(registry.lookup("e2", "tab-b")?.ref).toBe("e2");
    expect(registry.isStale("e2", "tab-a")).toBe(false);

    // Replacing tab-a with fewer nodes marks its dropped ref stale.
    const shrunken: SnapshotResult = {
      ...snapshot([node({ ref: "e3" })]),
      nodes: [node({ ref: "e3" })],
    };
    registry.record(shrunken, "tab-a");
    expect(registry.isStale("e1", "tab-a")).toBe(true);
    expect(registry.lookup("e1", "tab-b")?.ref).toBe("e1");
    expect(registry.lookup("e3", "tab-a")?.ref).toBe("e3");
    expect(registry.size()).toBe(3);
  });
});
