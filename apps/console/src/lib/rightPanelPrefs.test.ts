import { describe, expect, it } from "vitest";
import {
  addPanelTab,
  clampPanelWidth,
  closePanelTab,
  defaultRightPanelState,
  newTabId,
  parseRightPanelState,
  readRightPanelState,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
  RIGHT_PANEL_STORAGE_KEY,
  updatePanelTab,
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
