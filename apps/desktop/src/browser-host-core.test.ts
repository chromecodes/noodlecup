import { describe, expect, it } from "vitest";
import {
  LruMap,
  MAX_WARM_VIEWS,
  MOBILE_VIEWPORT,
  computeViewBounds,
  guardNavigationUrl,
  matchAppShortcut,
  mobileEmulationParams,
  normalizePartition,
  partitionLabel,
} from "./browser-host-core.js";

describe("desktop BrowserHost pure helpers", () => {
  it("LruMap evicts the least-recently-used entry beyond capacity and touches on get", () => {
    const lru = new LruMap<string, number>(3);
    expect(lru.set("a", 1)).toEqual([]);
    expect(lru.set("b", 2)).toEqual([]);
    expect(lru.set("c", 3)).toEqual([]);
    expect(lru.size).toBe(3);
    expect(lru.oldestKey()).toBe("a");

    // Reading refreshes recency.
    expect(lru.get("a")).toBe(1);
    expect(lru.oldestKey()).toBe("b");

    const evicted = lru.set("d", 4);
    expect(evicted).toEqual([["b", 2]]);
    expect(lru.has("b")).toBe(false);
    expect(lru.has("a")).toBe(true);
    expect(lru.keys()).toEqual(["c", "a", "d"]);

    // Updating an existing key does not evict and refreshes recency.
    expect(lru.set("c", 30)).toEqual([]);
    expect(lru.keys()).toEqual(["a", "d", "c"]);
    expect(lru.peek("c")).toBe(30);
    expect(lru.oldestKey()).toBe("a");

    // peek does not refresh recency.
    lru.peek("a");
    expect(lru.oldestKey()).toBe("a");

    expect(lru.touch("missing")).toBe(false);
    expect(lru.delete("a")).toBe(1);
    expect(lru.clear().sort((a, b) => a - b)).toEqual([4, 30]);
    expect(lru.size).toBe(0);
    expect(lru.oldestKey()).toBeNull();
  });

  it("rejects invalid LRU capacities", () => {
    expect(() => new LruMap(0)).toThrow();
    expect(() => new LruMap(-2)).toThrow();
    expect(() => new LruMap(1.5)).toThrow();
  });

  it("keeps the warm-view cap at 6", () => {
    expect(MAX_WARM_VIEWS).toBe(6);
  });

  it("computeViewBounds: desktop fills slot, fullscreen fills content, mobile centers 390x844 frame", () => {
    const slot = { x: 100, y: 50, width: 800, height: 600 };
    const content = { width: 1440, height: 900 };
    expect(computeViewBounds("fullscreen", slot, content)).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(computeViewBounds("desktop", slot, content)).toEqual(slot);
    expect(computeViewBounds("desktop", null, content)).toBeNull();
    expect(computeViewBounds("desktop", { x: 0, y: 0, width: 0, height: 100 }, content)).toBeNull();

    // Tall slot: mobile fittable by height at full 390:844 aspect, centered.
    const tall = computeViewBounds("mobile", { x: 0, y: 0, width: 800, height: 1200 }, content);
    expect(tall).not.toBeNull();
    expect(tall!.height).toBe(1200);
    expect(tall!.width).toBe(Math.round((1200 * MOBILE_VIEWPORT.width) / MOBILE_VIEWPORT.height));
    expect(tall!.x).toBe(Math.round((800 - tall!.width) / 2));
    expect(tall!.y).toBe(0);
    expect(tall!.width / tall!.height).toBeCloseTo(390 / 844, 2);

    // Wide/short slot: height constrained, width fits aspect, centered.
    const short = computeViewBounds("mobile", slot, content);
    expect(short!.height).toBe(600);
    expect(short!.width).toBe(Math.round((600 * 390) / 844));
    expect(short!.x).toBe(100 + Math.round((800 - short!.width) / 2));
    expect(short!.y).toBe(50);
    // Mobile view never exceeds the slot.
    expect(short!.width).toBeLessThanOrEqual(slot.width);
    expect(short!.height).toBeLessThanOrEqual(slot.height);
  });

  it("mobileEmulationParams matches 390x844 @2x mobile", () => {
    expect(mobileEmulationParams()).toEqual({
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
      screenWidth: 390,
      screenHeight: 844,
    });
  });

  it("normalizePartition sanitizes user names and namespace prefix", () => {
    expect(normalizePartition(undefined)).toBe("persist:noodlecup-default");
    expect(normalizePartition("")).toBe("persist:noodlecup-default");
    expect(normalizePartition("  Work Account  ")).toBe("persist:noodlecup-Work_Account");
    expect(normalizePartition("persist:github")).toBe("persist:noodlecup-github");
    expect(normalizePartition("../../etc/passwd")).toBe("persist:noodlecup-_.._etc_passwd");
    expect(normalizePartition("persist:noodlecup-default")).toBe("persist:noodlecup-default");
    expect(partitionLabel("persist:noodlecup-work")).toBe("work");
    expect(partitionLabel("persist:noodlecup-default")).toBe("default");
  });

  it("guardNavigationUrl allows http(s)+localhost, normalizes bare hosts, blocks SSRF/dangerous schemes", () => {
    expect(guardNavigationUrl("google.com")).toEqual({ ok: true, url: "https://google.com/" });
    expect(guardNavigationUrl("http://127.0.0.1:5173/")).toMatchObject({ ok: true });
    expect(guardNavigationUrl("http://localhost:4317/app")).toMatchObject({ ok: true });
    expect(guardNavigationUrl("about:blank")).toEqual({ ok: true, url: "about:blank" });
    expect(guardNavigationUrl("")).toMatchObject({ ok: false, code: "invalid_url" });

    expect(guardNavigationUrl("file:///etc/passwd")).toMatchObject({ ok: false, code: "blocked_scheme" });
    expect(guardNavigationUrl("javascript:alert(1)")).toMatchObject({ ok: false, code: "blocked_scheme" });
    expect(guardNavigationUrl("http://169.254.169.254/latest/meta-data")).toMatchObject({
      ok: false,
      code: "blocked_ssrf",
    });
    expect(guardNavigationUrl("http://metadata.google.internal/")).toMatchObject({ ok: false, code: "blocked_ssrf" });
    expect(guardNavigationUrl("https://blocked.example/", { deniedDomains: ["blocked.example"] })).toMatchObject({
      ok: false,
      code: "blocked_domain",
    });
    // Explicit policy wins over desktop loopback defaults.
    expect(guardNavigationUrl("http://localhost:3000/", { allowLoopback: false })).toMatchObject({
      ok: false,
      code: "blocked_loopback",
    });
    // Control characters are rejected before parsing.
    expect(guardNavigationUrl("https://example.com/\nHeader")).toMatchObject({ ok: false, code: "invalid_url" });
  });

  it("matchAppShortcut maps Ctrl/Cmd+B/J/1..9 only", () => {
    expect(matchAppShortcut({ type: "keyDown", key: "b", control: true })).toBe("toggle-sidebar");
    expect(matchAppShortcut({ type: "keyDown", key: "B", meta: true })).toBe("toggle-sidebar");
    expect(matchAppShortcut({ type: "keyDown", key: "j", control: true })).toBe("toggle-right-panel");
    expect(matchAppShortcut({ type: "keyDown", key: "3", control: true })).toBe("module-3");
    expect(matchAppShortcut({ type: "keyDown", key: "5", meta: true })).toBe("module-5");
    expect(matchAppShortcut({ type: "keyDown", key: "6", control: true })).toBe("module-6");
    expect(matchAppShortcut({ type: "keyDown", key: "9", meta: true })).toBe("module-9");
    expect(matchAppShortcut({ type: "keyDown", key: "0", control: true })).toBeNull();
    expect(matchAppShortcut({ type: "keyDown", key: "b" })).toBeNull();
    expect(matchAppShortcut({ type: "keyDown", key: "b", control: true, alt: true })).toBeNull();
    expect(matchAppShortcut({ type: "keyUp", key: "b", control: true })).toBeNull();
  });
});
