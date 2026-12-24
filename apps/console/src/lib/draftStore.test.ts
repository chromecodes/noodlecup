import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearAllDrafts,
  clearDraft,
  DRAFT_STORE_KEY,
  DRAFT_STORE_VERSION,
  loadAllDrafts,
  loadDraft,
  MAX_DRAFT_CHARS,
  MAX_DRAFT_ENTRIES,
  NEW_THREAD_DRAFT_KEY,
  saveDraft,
} from "./draftStore.js";

function makeStorage(): Map<string, string> & { getItem(k: string): string | null } {
  const map = new Map<string, string>();
  return Object.assign(map, {
    getItem: (k: string) => map.get(k) ?? null,
  });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.has(k) ? store.get(k)! : null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const store = makeStorage();

describe("draftStore", () => {
  it("round-trips a draft under the versioned key", () => {
    expect(saveDraft("thr-1", "hello world")).toBe(true);
    const draft = loadDraft("thr-1");
    expect(draft?.text).toBe("hello world");
    expect(typeof draft?.savedAt).toBe("number");
    const raw = JSON.parse(store.get(DRAFT_STORE_KEY) ?? "{}") as { version: number };
    expect(raw.version).toBe(DRAFT_STORE_VERSION);
  });

  it("supports the __new__ start-page key independently", () => {
    saveDraft(NEW_THREAD_DRAFT_KEY, "fresh thread draft");
    saveDraft("thr-9", "existing thread draft");
    expect(loadDraft(NEW_THREAD_DRAFT_KEY)?.text).toBe("fresh thread draft");
    expect(loadDraft("thr-9")?.text).toBe("existing thread draft");
  });

  it("returns null for missing or empty keys", () => {
    expect(loadDraft("nope")).toBeNull();
    expect(loadDraft("")).toBeNull();
  });

  it("clears the entry when saving whitespace-only text", () => {
    saveDraft("thr-1", "text");
    expect(saveDraft("thr-1", "   \n  ")).toBe(true);
    expect(loadDraft("thr-1")).toBeNull();
  });

  it("clearDraft removes a single entry and is a no-op for unknown keys", () => {
    saveDraft("a", "x");
    saveDraft("b", "y");
    clearDraft("a");
    expect(loadDraft("a")).toBeNull();
    expect(loadDraft("b")?.text).toBe("y");
    clearDraft("missing");
    expect(loadDraft("b")?.text).toBe("y");
  });

  it("clearAllDrafts empties everything", () => {
    saveDraft("a", "x");
    saveDraft("b", "y");
    clearAllDrafts();
    expect(loadAllDrafts()).toEqual({});
  });

  it("rejects drafts over the size cap", () => {
    expect(saveDraft("big", "x".repeat(MAX_DRAFT_CHARS + 1))).toBe(false);
    expect(loadDraft("big")).toBeNull();
    expect(saveDraft("big", "x".repeat(MAX_DRAFT_CHARS))).toBe(true);
    expect(loadDraft("big")?.text.length).toBe(MAX_DRAFT_CHARS);
  });

  it("rejects empty thread keys", () => {
    expect(saveDraft("", "text")).toBe(false);
  });

  it("evicts the oldest entries beyond MAX_DRAFT_ENTRIES", () => {
    let now = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      for (let i = 0; i < MAX_DRAFT_ENTRIES + 5; i += 1) {
        now += 10;
        expect(saveDraft(`thr-${i}`, `draft ${i}`)).toBe(true);
      }
      const all = loadAllDrafts();
      expect(Object.keys(all).length).toBe(MAX_DRAFT_ENTRIES);
      // Oldest five were evicted; newest survive.
      expect(all["thr-0"]).toBeUndefined();
      expect(all["thr-4"]).toBeUndefined();
      expect(all[`thr-${MAX_DRAFT_ENTRIES + 4}`]).toBeDefined();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("degrades to empty state on corrupt JSON", () => {
    store.set(DRAFT_STORE_KEY, "{not json");
    expect(loadDraft("thr-1")).toBeNull();
    expect(loadAllDrafts()).toEqual({});
    // A fresh save overwrites the corrupt blob cleanly.
    expect(saveDraft("thr-1", "recovered")).toBe(true);
    expect(loadDraft("thr-1")?.text).toBe("recovered");
  });

  it("degrades to empty state on a version mismatch", () => {
    store.set(DRAFT_STORE_KEY, JSON.stringify({ version: DRAFT_STORE_VERSION + 1, drafts: { "thr-1": { text: "old", savedAt: 1 } } }));
    expect(loadDraft("thr-1")).toBeNull();
  });

  it("ignores malformed entries inside an otherwise valid file", () => {
    store.set(
      DRAFT_STORE_KEY,
      JSON.stringify({
        version: DRAFT_STORE_VERSION,
        drafts: { good: { text: "ok", savedAt: 5 }, bad: { text: 42 }, worse: "nope" },
      }),
    );
    const all = loadAllDrafts();
    expect(Object.keys(all)).toEqual(["good"]);
  });

  it("survives a throwing localStorage (quota exceeded on write)", () => {
    const isolated = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => isolated.get(k) ?? null,
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("quota"); },
    });
    expect(saveDraft("thr-1", "text")).toBe(false); // write failed → false, no throw
    clearDraft("thr-1"); // no throw
    expect(loadAllDrafts()).toEqual({});
  });

  it("survives a fully disabled localStorage (reads throw)", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("disabled"); },
      setItem: () => { throw new Error("disabled"); },
      removeItem: () => { throw new Error("disabled"); },
    });
    expect(loadDraft("thr-1")).toBeNull();
    expect(loadAllDrafts()).toEqual({});
    clearDraft("thr-1"); // no throw
  });

  it("returns false when saving empty text over an already-empty store", () => {
    expect(saveDraft("thr-1", "   ")).toBe(false);
  });
});