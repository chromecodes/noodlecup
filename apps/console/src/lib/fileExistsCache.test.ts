import { describe, expect, it, vi } from "vitest";
import { FileExistsCache } from "./fileExistsCache.js";

describe("FileExistsCache", () => {
  it("coalesces concurrent checks into one batched fetch and notifies subscribers", async () => {
    const fetcher = vi.fn(async (_projectId: string, paths: readonly string[]) =>
      Object.fromEntries(paths.map((p) => [p, p === "README.md"])),
    );
    let now = 1000;
    const cache = new FileExistsCache(fetcher, {
      ttlMs: 5000,
      now: () => now,
      schedule: (fn) => queueMicrotask(fn),
    });

    const updates: string[] = [];
    const unsub1 = cache.subscribe("p1", "README.md", () => updates.push("README.md"));
    const unsub2 = cache.subscribe("p1", "Next.js", () => updates.push("Next.js"));

    expect(cache.ensure("p1", "README.md")).toBeNull();
    expect(cache.ensure("p1", "Next.js")).toBeNull();
    expect(cache.ensure("p1", "README.md")).toBeNull(); // deduped

    await new Promise((r) => setTimeout(r, 0));

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("p1", ["README.md", "Next.js"]);
    expect(cache.get("p1", "README.md")).toBe(true);
    expect(cache.get("p1", "Next.js")).toBe(false);
    expect(updates.sort()).toEqual(["Next.js", "README.md"]);

    // Subsequent reads are instant cache hits (no refetch).
    expect(cache.ensure("p1", "README.md")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // After TTL expires, entry re-validates.
    now = 7000;
    expect(cache.get("p1", "README.md")).toBeNull();

    unsub1();
    unsub2();
  });

  it("chunks requests above batchSize", async () => {
    const fetcher = vi.fn(async (_projectId: string, paths: readonly string[]) =>
      Object.fromEntries(paths.map((p) => [p, true])),
    );
    const cache = new FileExistsCache(fetcher, {
      batchSize: 2,
      schedule: () => {}, // manual flush
    });
    cache.ensure("p1", "a.ts");
    cache.ensure("p1", "b.ts");
    cache.ensure("p1", "c.ts");
    await cache.flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]?.[1]).toEqual(["a.ts", "b.ts"]);
    expect(fetcher.mock.calls[1]?.[1]).toEqual(["c.ts"]);
  });

  it("degrades safely to false on fetcher failure without throwing", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("network down");
    });
    const cache = new FileExistsCache(fetcher, { schedule: () => {} });
    cache.ensure("p1", "Next.js");
    await cache.flush();
    expect(cache.get("p1", "Next.js")).toBe(false);
  });
});
