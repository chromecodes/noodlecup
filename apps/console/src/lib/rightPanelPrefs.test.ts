import { describe, expect, it } from "vitest";
import {
  addPanelTab,
  clampPanelWidth,
  closePanelTab,
  defaultRightPanelState,
  defaultThreadPanelTabs,
  deletePerThreadRightPanelState,
  filterRightPanelTabOptions,
  newTabId,
  parsePerThreadRightPanelStates,
  parseRightPanelState,
  readPerThreadRightPanelStates,
  readRightPanelState,
  resolveActiveTabId,
  resolveThreadPanelState,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_STORAGE_KEY,
  RIGHT_PANEL_TAB_GROUPS,
  RIGHT_PANEL_THREADS_STORAGE_KEY,
  updatePanelTab,
  writePerThreadRightPanelState,
  writeRightPanelState,
  type RightPanelState,
  type RightPanelStorage,
  type RightPanelTab,
} from "./rightPanelPrefs.js";

function memoryStorage(initial: Record<string, string> = {}): RightPanelStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

const tab = (id: string, kind: RightPanelTab["kind"] = "info", extra: Partial<RightPanelTab> = {}): RightPanelTab => ({
  id,
  kind,
  title: `Tab ${id}`,
  ...extra,
});

const twoTabs: RightPanelState = {
  open: true,
  width: 500,
  activeTabId: "b",
  tabs: [tab("a"), tab("b")],
};

describe("clampPanelWidth", () => {
  it("keeps in-range widths and rounds fractional ones", () => {
    expect(clampPanelWidth(440)).toBe(440);
    expect(clampPanelWidth(440.6)).toBe(441);
  });

  it("clamps to the 320..760 resize range", () => {
    expect(clampPanelWidth(10)).toBe(RIGHT_PANEL_MIN_WIDTH);
    expect(clampPanelWidth(-100)).toBe(RIGHT_PANEL_MIN_WIDTH);
    expect(clampPanelWidth(5000)).toBe(RIGHT_PANEL_MAX_WIDTH);
  });

  it("falls back to the default for non-finite input", () => {
    expect(clampPanelWidth(Number.NaN)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(clampPanelWidth(Number.POSITIVE_INFINITY)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });
});

describe("addPanelTab", () => {
  it("appends, activates, and opens the panel", () => {
    const next = addPanelTab(defaultRightPanelState(), tab("t1", "diff"));
    expect(next.open).toBe(true);
    expect(next.tabs).toHaveLength(1);
    expect(next.activeTabId).toBe("t1");
  });

  it("re-activates an existing id without duplicating it", () => {
    const next = addPanelTab(twoTabs, tab("a", "browser"));
    expect(next.tabs).toHaveLength(2);
    expect(next.activeTabId).toBe("a");
  });
});

describe("closePanelTab", () => {
  it("removes the tab and keeps another active one untouched", () => {
    const next = closePanelTab(twoTabs, "a");
    expect(next.tabs.map((t) => t.id)).toEqual(["b"]);
    expect(next.activeTabId).toBe("b");
  });

  it("picks a neighbor when the active tab closes", () => {
    const next = closePanelTab(twoTabs, "b");
    expect(next.tabs.map((t) => t.id)).toEqual(["a"]);
    expect(next.activeTabId).toBe("a");
  });

  it("returns null active id when the last tab closes", () => {
    const one: RightPanelState = { open: true, width: 440, activeTabId: "solo", tabs: [tab("solo")] };
    const next = closePanelTab(one, "solo");
    expect(next.tabs).toHaveLength(0);
    expect(next.activeTabId).toBeNull();
  });

  it("is a no-op for unknown ids", () => {
    const next = closePanelTab(twoTabs, "ghost");
    expect(next).toBe(twoTabs);
  });
});

describe("updatePanelTab", () => {
  it("patches fields but never the id", () => {
    const next = updatePanelTab(twoTabs, "b", { url: "https://example.com", title: "Docs" });
    const updated = next.tabs.find((t) => t.id === "b");
    expect(updated).toMatchObject({ id: "b", url: "https://example.com", title: "Docs" });
  });

  it("is a no-op for unknown ids", () => {
    const next = updatePanelTab(twoTabs, "ghost", { title: "x" });
    expect(next).toBe(twoTabs);
  });
});

describe("parseRightPanelState", () => {
  it("defaults for null, garbage, and wrong shapes", () => {
    expect(parseRightPanelState(null)).toEqual(defaultRightPanelState());
    expect(parseRightPanelState("{not json")).toEqual(defaultRightPanelState());
    expect(parseRightPanelState('"a string"')).toEqual(defaultRightPanelState());
    expect(parseRightPanelState("42")).toEqual(defaultRightPanelState());
  });

  it("round-trips a valid state", () => {
    const state: RightPanelState = {
      open: true,
      width: 620,
      activeTabId: "t2",
      tabs: [tab("t1", "terminal"), tab("t2", "module", { moduleId: "git" })],
    };
    expect(parseRightPanelState(JSON.stringify(state))).toEqual(state);
  });

  it("drops invalid tabs, duplicate ids, and dangling active ids", () => {
    const raw = JSON.stringify({
      open: "yes",
      width: 99999,
      activeTabId: "ghost",
      tabs: [
        { id: "ok", kind: "browser", title: "Ok" },
        { id: "ok", kind: "browser", title: "Dupe" },
        { id: "bad-kind", kind: "hack", title: "Nope" },
        { id: "", kind: "info", title: "No id" },
        null,
        42,
      ],
    });
    const parsed = parseRightPanelState(raw);
    expect(parsed.open).toBe(false);
    expect(parsed.width).toBe(RIGHT_PANEL_MAX_WIDTH);
    expect(parsed.tabs).toHaveLength(1);
    expect(parsed.tabs[0]!.id).toBe("ok");
    expect(parsed.activeTabId).toBe("ok");
  });

  it("accepts the Phase T9 D2 developer tab kinds and still rejects unknown ones", () => {
    const raw = JSON.stringify({
      open: true,
      width: 440,
      activeTabId: "files",
      tabs: [
        { id: "files", kind: "files", title: "Files" },
        { id: "logs", kind: "logs", title: "Logs" },
        { id: "api", kind: "api", title: "API" },
        { id: "db", kind: "db", title: "DB" },
        { id: "tests", kind: "tests", title: "Tests" },
        { id: "brainstorm", kind: "brainstorm", title: "Brainstorm" },
        { id: "nope", kind: " hologram", title: "Nope" },
      ],
    });
    const parsed = parseRightPanelState(raw);
    expect(parsed.tabs.map((t) => t.kind)).toEqual(["files", "logs", "api", "db", "tests", "brainstorm"]);
    expect(parsed.activeTabId).toBe("files");
  });
});

describe("read/writeRightPanelState", () => {
  it("round-trips through the storage seam under the noodlecup key", () => {
    const storage = memoryStorage();
    const state: RightPanelState = { open: true, width: 380, activeTabId: "t1", tabs: [tab("t1", "chat", { threadId: "thr_x" })] };
    writeRightPanelState(state, storage);
    expect(storage.data.has(RIGHT_PANEL_STORAGE_KEY)).toBe(true);
    expect(readRightPanelState(storage)).toEqual(state);
  });

  it("degrades to the default when storage throws", () => {
    const hostile: RightPanelStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    };
    expect(readRightPanelState(hostile)).toEqual(defaultRightPanelState());
    expect(() => writeRightPanelState(defaultRightPanelState(), hostile)).not.toThrow();
  });

  it("uses globalThis.localStorage when no storage is injected", () => {
    const storage = memoryStorage();
    (globalThis as { localStorage?: RightPanelStorage }).localStorage = storage;
    try {
      writeRightPanelState({ ...defaultRightPanelState(), open: true });
      expect(readRightPanelState()).toMatchObject({ open: true });
    } finally {
      delete (globalThis as { localStorage?: RightPanelStorage }).localStorage;
    }
  });
});

describe("newTabId", () => {
  it("produces unique non-empty ids", () => {
    const ids = new Set(Array.from({ length: 200 }, () => newTabId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id.length).toBeGreaterThan(0);
  });
});

describe("per-thread right-panel layouts", () => {
  it("defaultThreadPanelTabs seeds a fresh Info + Browser layout", () => {
    const tabs = defaultThreadPanelTabs();
    expect(tabs.map((t) => t.kind)).toEqual(["info", "browser"]);
    expect(new Set(tabs.map((t) => t.id)).size).toBe(2);
    // Every call produces fresh ids (no shared state between threads).
    expect(defaultThreadPanelTabs()[0]!.id).not.toBe(tabs[0]!.id);
  });

  it("resolveActiveTabId keeps valid ids and falls back to the last tab", () => {
    const tabs = [tab("a"), tab("b")];
    expect(resolveActiveTabId(tabs, "b")).toBe("b");
    expect(resolveActiveTabId(tabs, "missing")).toBe("b");
    expect(resolveActiveTabId(tabs, null)).toBe("b");
    expect(resolveActiveTabId([], null)).toBeNull();
  });

  it("parsePerThreadRightPanelStates is defensive about garbage", () => {
    expect(parsePerThreadRightPanelStates(null)).toEqual({});
    expect(parsePerThreadRightPanelStates("{not json")).toEqual({});
    expect(parsePerThreadRightPanelStates("[]")).toEqual({});
    const raw = JSON.stringify({
      "thr_a": { tabs: [tab("t1", "terminal")], activeTabId: "t1" },
      "thr_b": { tabs: "nope" },
      "": { tabs: [] },
      42: { tabs: [] },
    });
    const parsed = parsePerThreadRightPanelStates(raw);
    expect(Object.keys(parsed)).toEqual(["thr_a"]);
    expect(parsed.thr_a!.tabs).toHaveLength(1);
  });

  it("read/write/delete round-trip through the storage seam and merge", () => {
    const storage = memoryStorage();
    expect(readPerThreadRightPanelStates(storage)).toEqual({});

    writePerThreadRightPanelState("thr_a", { tabs: [tab("a1", "info")], activeTabId: "a1" }, storage);
    writePerThreadRightPanelState("thr_b", { tabs: [tab("b1", "browser"), tab("b2", "chat")], activeTabId: "b2" }, storage);
    expect(storage.data.has(RIGHT_PANEL_THREADS_STORAGE_KEY)).toBe(true);

    const all = readPerThreadRightPanelStates(storage);
    expect(Object.keys(all).sort()).toEqual(["thr_a", "thr_b"]);
    expect(all.thr_b!.activeTabId).toBe("b2");

    // Updating one thread preserves the other.
    writePerThreadRightPanelState("thr_a", { tabs: [tab("a2", "diff")], activeTabId: null }, storage);
    const after = readPerThreadRightPanelStates(storage);
    expect(after.thr_a!.tabs.map((t) => t.id)).toEqual(["a2"]);
    expect(after.thr_b!.activeTabId).toBe("b2");

    deletePerThreadRightPanelState("thr_a", storage);
    expect(readPerThreadRightPanelStates(storage)).toEqual({ thr_b: all.thr_b });
    // Deleting an unknown thread is a harmless no-op.
    expect(() => deletePerThreadRightPanelState("thr_gone", storage)).not.toThrow();
  });

  it("degrades to an empty map when storage throws", () => {
    const hostile: RightPanelStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
    };
    expect(readPerThreadRightPanelStates(hostile)).toEqual({});
    expect(() => writePerThreadRightPanelState("t", { tabs: [], activeTabId: null }, hostile)).not.toThrow();
    expect(() => deletePerThreadRightPanelState("t", hostile)).not.toThrow();
  });

  it("resolveThreadPanelState swaps state per thread and restores it", () => {
    const globalState: RightPanelState = { open: true, width: 620, activeTabId: "g", tabs: [tab("g")] };
    const terminalTab = tab("thr_x_t1", "terminal");
    const perThread = {
      thr_x: { tabs: [tab("thr_x_a", "info"), terminalTab], activeTabId: terminalTab.id },
    };

    // No active thread → the global layout as-is.
    expect(resolveThreadPanelState(null, globalState, perThread)).toEqual(globalState);

    // Thread with preserved state → global open/width + that thread's tabs.
    const x = resolveThreadPanelState("thr_x", globalState, perThread);
    expect(x).toMatchObject({ open: true, width: 620, activeTabId: terminalTab.id });
    expect(x.tabs.map((t) => t.id)).toEqual(["thr_x_a", terminalTab.id]);

    // Brand-new thread → sensible default layout, still global open/width.
    const fresh = resolveThreadPanelState("thr_new", globalState, perThread);
    expect(fresh).toMatchObject({ open: true, width: 620 });
    expect(fresh.tabs.map((t) => t.kind)).toEqual(["info", "browser"]);
    expect(fresh.activeTabId).toBe(fresh.tabs[1]!.id);

    // Switching away and back restores the preserved layout exactly.
    const away = resolveThreadPanelState("thr_other", globalState, perThread);
    expect(away.tabs.map((t) => t.kind)).toEqual(["info", "browser"]);
    const back = resolveThreadPanelState("thr_x", globalState, perThread);
    expect(back.tabs).toEqual(x.tabs);
    expect(back.activeTabId).toBe(terminalTab.id);
  });

  it("subagents tab kind round-trips with its focused thread id", () => {
    const subTab: RightPanelTab = { id: "sub1", kind: "subagents", title: "Subagents", threadId: "thr_child" };
    const state: RightPanelState = { open: true, width: 440, activeTabId: "sub1", tabs: [subTab] };

    // Persist + parse through the same JSON round-trip used by localStorage.
    const storage = memoryStorage();
    writeRightPanelState(state, storage);
    const parsed = parseRightPanelState(storage.data.get(RIGHT_PANEL_STORAGE_KEY) ?? null);
    expect(parsed.tabs[0]).toEqual(subTab);
    expect(parsed.tabs[0]?.kind).toBe("subagents");
    expect(parsed.tabs[0]?.threadId).toBe("thr_child");

    // Per-thread preservation keeps the focused subagent too.
    const perThread = { thr_p: { tabs: [subTab], activeTabId: "sub1" } };
    const resolved = resolveThreadPanelState("thr_p", defaultRightPanelState(), perThread);
    expect(resolved.tabs[0]?.kind).toBe("subagents");
    expect(resolved.tabs[0]?.threadId).toBe("thr_child");

    // Focusing a different subagent patches the tab cleanly.
    const updated = updatePanelTab(parsed, "sub1", { threadId: "thr_grandchild" });
    expect(updated.tabs[0]?.threadId).toBe("thr_grandchild");
  });

  it("resolveThreadPanelState repairs dangling active ids", () => {
    const globalState = defaultRightPanelState();
    const perThread = { thr_x: { tabs: [tab("only")], activeTabId: "deleted-tab" } };
    const resolved = resolveThreadPanelState("thr_x", globalState, perThread);
    expect(resolved.activeTabId).toBe("only");
  });

  it("global width stays the shared layout default across threads", () => {
    const wide: RightPanelState = { open: true, width: 700, activeTabId: null, tabs: [] };
    const perThread = { thr_x: { tabs: [tab("x1")], activeTabId: "x1" } };
    expect(resolveThreadPanelState("thr_x", wide, perThread).width).toBe(700);
    expect(resolveThreadPanelState("thr_y", wide, perThread).width).toBe(700);
  });
});

describe("Right panel tab picker grouping & filtering", () => {
  it("groups all built-in tab kinds under Workspace, Dev & Preview, and Tools & Knowledge", () => {
    expect(RIGHT_PANEL_TAB_GROUPS.map((g) => g.label)).toEqual([
      "Workspace",
      "Dev & Preview",
      "Tools & Knowledge",
    ]);
    const allKinds = RIGHT_PANEL_TAB_GROUPS.flatMap((g) => g.options.map((o) => o.kind));
    expect(new Set(allKinds)).toEqual(
      new Set(["info", "chat", "subagents", "brainstorm", "browser", "diff", "terminal", "files", "logs", "tests", "api", "db"]),
    );
  });

  it("merges dynamic module options into Tools & Knowledge and filters case-insensitively", () => {
    const modules = [{ moduleId: "notes", label: "Notes", description: "Quick keep-style notes" }];
    const all = filterRightPanelTabOptions("", modules);
    expect(all.find((g) => g.id === "tools_knowledge")?.options.some((o) => o.moduleId === "notes")).toBe(true);

    const byLabel = filterRightPanelTabOptions("notes", modules);
    expect(byLabel).toHaveLength(1);
    expect(byLabel[0]?.options.map((o) => o.label)).toEqual(["Notes"]);

    const byDesc = filterRightPanelTabOptions("cdp", modules);
    expect(byDesc.flatMap((g) => g.options.map((o) => o.kind))).toEqual(["browser"]);

    const byGroup = filterRightPanelTabOptions("workspace", modules);
    expect(byGroup).toHaveLength(1);
    expect(byGroup[0]?.id).toBe("workspace");
    expect(byGroup[0]?.options.length).toBeGreaterThanOrEqual(4);

    expect(filterRightPanelTabOptions("nonexistent-xyz", modules)).toEqual([]);
  });
});
