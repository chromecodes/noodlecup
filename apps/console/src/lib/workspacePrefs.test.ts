import { describe, expect, it } from "vitest";
import {
  ACTIVE_THREAD_STORAGE_KEY,
  readLastActiveThreadId,
  resolveRestoredThreadId,
  writeLastActiveThreadId,
  type WorkspaceStorage,
} from "./workspacePrefs.js";

function memoryStorage(initial: Record<string, string> = {}): WorkspaceStorage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe("workspacePrefs", () => {
  it("persists and restores the last active thread id", () => {
    const store = memoryStorage();
    expect(readLastActiveThreadId(store)).toBeNull();
    writeLastActiveThreadId("thr_abc", store);
    expect(readLastActiveThreadId(store)).toBe("thr_abc");
    writeLastActiveThreadId(null, store);
    expect(readLastActiveThreadId(store)).toBeNull();
  });

  it("handles blank strings, null storage, and throwing storage safely", () => {
    expect(readLastActiveThreadId(null)).toBeNull();
    expect(readLastActiveThreadId(memoryStorage({ [ACTIVE_THREAD_STORAGE_KEY]: "   " }))).toBeNull();
    const broken: WorkspaceStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("denied"); },
    };
    expect(readLastActiveThreadId(broken)).toBeNull();
    expect(() => writeLastActiveThreadId("thr_1", broken)).not.toThrow();
    expect(() => writeLastActiveThreadId(null, broken)).not.toThrow();
  });

  it("keeps the saved thread when present and falls back cleanly when deleted", () => {
    const threads = [{ id: "thr_1" }, { id: "thr_2" }];
    expect(resolveRestoredThreadId("thr_2", threads)).toBe("thr_2");
    expect(resolveRestoredThreadId("thr_missing", threads)).toBe("thr_1");
    expect(resolveRestoredThreadId(null, threads)).toBe("thr_1");
    expect(resolveRestoredThreadId("thr_1", [])).toBeNull();
  });
});
