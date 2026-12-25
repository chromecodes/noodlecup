import { describe, expect, it, vi } from "vitest";
import { BrowserDriverRegistry } from "./driver-registry.js";
import { ManagedCdpDriver, refToSelector, resolveProfileDir, sanitizeProfileKey } from "./managed-driver.js";
import type { BrowserDriver } from "./types.js";

function fakeDriver(): BrowserDriver & { close: ReturnType<typeof vi.fn> } {
  return {
    tabs: vi.fn(async () => []),
    open: vi.fn(async () => ({ id: "t", url: "https://example.com", title: "", active: true })),
    navigate: vi.fn(async () => ({ id: "t", url: "https://example.com", title: "", active: true })),
    closeTab: vi.fn(async () => {}),
    snapshot: vi.fn(async () => ({
      tab: { id: "t", url: "https://example.com", title: "", active: true },
      nodes: [],
      text: "",
    })),
    screenshot: vi.fn(async () => ({ data: "", mimeType: "image/png" as const })),
    readMarkdown: vi.fn(async () => ({ url: "https://example.com", title: "", markdown: "" })),
    extractTable: vi.fn(async () => ({ tables: [], lists: [], links: [], csv: "", json: "{}" })),
    click: vi.fn(async () => {}),
    type: vi.fn(async () => {}),
    select: vi.fn(async () => {}),
    scroll: vi.fn(async () => {}),
    pressKey: vi.fn(async () => {}),
    wait: vi.fn(async () => ({ matched: true })),
    evalJs: vi.fn(async () => undefined),
    requestTakeover: vi.fn(async () => ({ reason: "manual" as const, message: "", requestedAt: 0 })),
    close: vi.fn(async () => {}),
  };
}

describe("BrowserDriverRegistry", () => {
  it("creates drivers lazily per session and reuses them", async () => {
    const created: string[] = [];
    const drivers = new Map<string, BrowserDriver>();
    const registry = new BrowserDriverRegistry({
      idleTimeoutMs: 0,
      createDriver: (key) => {
        created.push(key);
        const driver = fakeDriver();
        drivers.set(key, driver);
        return driver;
      },
    });
    expect(registry.size).toBe(0);
    const first = registry.acquire("session-a");
    expect(registry.acquire("session-a")).toBe(first);
    expect(registry.acquire("session-b")).not.toBe(first);
    expect(created).toEqual(["session-a", "session-b"]);
    expect(registry.has("session-a")).toBe(true);
    expect(registry.get("missing")).toBeUndefined();
    expect(registry.sessionKeys().sort()).toEqual(["session-a", "session-b"]);
    await registry.closeAll();
    expect(drivers.get("session-a")!.close).toHaveBeenCalledTimes(1);
    expect(drivers.get("session-b")!.close).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(0);
  });

  it("keeps active drivers alive across the idle timeout and evicts idle ones", async () => {
    vi.useFakeTimers();
    try {
      const driver = fakeDriver();
      const registry = new BrowserDriverRegistry({
        createDriver: () => driver,
        idleTimeoutMs: 1000,
      });

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const running = registry.withDriver("s1", async (active) => {
        expect(active).toBe(driver);
        await gate;
        return "done";
      });

      await vi.advanceTimersByTimeAsync(5000);
      expect(driver.close).not.toHaveBeenCalled();
      expect(registry.has("s1")).toBe(true);

      release();
      await expect(running).resolves.toBe("done");
      expect(driver.close).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(999);
      expect(driver.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      expect(driver.close).toHaveBeenCalledTimes(1);
      expect(registry.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("evicts a single session without affecting others", async () => {
    const made: Array<BrowserDriver & { close: ReturnType<typeof vi.fn> }> = [];
    const registry = new BrowserDriverRegistry({
      idleTimeoutMs: 0,
      createDriver: () => {
        const driver = fakeDriver();
        made.push(driver);
        return driver;
      },
    });
    registry.acquire("one");
    registry.acquire("two");
    await registry.evict("one");
    expect(made[0]!.close).toHaveBeenCalledTimes(1);
    expect(made[1]!.close).not.toHaveBeenCalled();
    expect(registry.sessionKeys()).toEqual(["two"]);
    expect(registry.get("two")).toBe(made[1]);
    await registry.evict("missing");
    await registry.closeAll();
  });

  it("defaults to ManagedCdpDriver with a sanitized profile directory", async () => {
    const registry = new BrowserDriverRegistry({
      idleTimeoutMs: 0,
      driverOptions: { baseDir: "/tmp/noodlecup-test-profiles" },
    });
    const driver = registry.acquire("project/../../escape key");
    expect(driver).toBeInstanceOf(ManagedCdpDriver);
    expect((driver as ManagedCdpDriver).profileDir).toBe("/tmp/noodlecup-test-profiles/project_.._.._escape_key");
    expect(registry.get("project/../../escape key")).toBe(driver);
    await registry.closeAll();
  });

  it("exposes pure profile/snapshot selector helpers", () => {
    expect(sanitizeProfileKey("  ..weird key/../ ")).toBe("weird_key_.._");
    expect(sanitizeProfileKey("...")).toBe("default");
    expect(sanitizeProfileKey("abc")).toBe("abc");
    expect(resolveProfileDir({ profileKey: "k", baseDir: "/base" })).toBe("/base/k");
    expect(resolveProfileDir({ profileKey: "k", baseDir: "/base", profileDir: "/explicit" })).toBe("/explicit");
    expect(refToSelector("e12")).toBe('[data-noodlecup-ref="e12"]');
    expect(refToSelector("[e3]")).toBe('[data-noodlecup-ref="e3"]');
    expect(refToSelector("@e4")).toBe('[data-noodlecup-ref="e4"]');
    expect(refToSelector("#main button")).toBe("#main button");
    expect(refToSelector("  e1  ")).toBe('[data-noodlecup-ref="e1"]');
  });
});
