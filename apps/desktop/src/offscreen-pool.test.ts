import { describe, expect, it } from "vitest";
import { OFFSCREEN_MAX_CONCURRENT, OffscreenPool } from "./offscreen-pool.js";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("OffscreenPool (parallel scraping cap 4 + auto-close)", () => {
  it("defaults to 4 concurrent workers and queues excess tasks FIFO", async () => {
    expect(OFFSCREEN_MAX_CONCURRENT).toBe(4);
    const pool = new OffscreenPool();
    expect(pool.maxConcurrent).toBe(4);
    let active = 0;
    let peak = 0;
    const gates = Array.from({ length: 7 }, () => deferred());
    const runs = gates.map((gate, i) =>
      pool.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await gate.promise;
        active -= 1;
        return i;
      }),
    );
    expect(pool.activeCount).toBe(4);
    expect(pool.pendingCount).toBe(3);
    // Release one at a time; queued work starts as slots free up.
    gates[0]!.resolve();
    await expect(runs[0]!).resolves.toBe(0);
    expect(pool.activeCount).toBe(4);
    expect(pool.pendingCount).toBe(2);
    for (const gate of gates) gate.resolve();
    await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(4);
    expect(pool.activeCount).toBe(0);
    expect(pool.pendingCount).toBe(0);
  });

  it("aborts timed-out tasks so hidden workers can be destroyed", async () => {
    const pool = new OffscreenPool({ maxConcurrent: 1, taskTimeoutMs: 30 });
    let aborted = false;
    const result = pool.run(
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error(String(signal.reason ?? "aborted")));
          });
        }),
    );
    await expect(result).rejects.toThrow(/timed out/);
    expect(aborted).toBe(true);
    expect(pool.activeCount).toBe(0);
    // Pool remains usable after a timeout.
    await expect(pool.run(async () => "ok", { timeoutMs: 1000 })).resolves.toBe("ok");
  });

  it("close rejects queued work, aborts active work, and is idempotent", async () => {
    const pool = new OffscreenPool({ maxConcurrent: 1, taskTimeoutMs: 5000 });
    let aborted = false;
    const active = pool.run((signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise<void>(() => {});
    });
    const queued = pool.run(async () => "never");
    const queuedSettled = queued.then(
      () => null,
      (error: unknown) => error,
    );
    const activeSettled = active.then(
      () => null,
      (error: unknown) => error,
    );
    await pool.close();
    expect(aborted).toBe(true);
    expect(String(await queuedSettled)).toMatch(/closed/);
    expect(String(await activeSettled)).toMatch(/closed/);
    await expect(pool.run(async () => 1)).rejects.toThrow(/closed/);
    await expect(pool.close()).resolves.toBeUndefined();
    expect(pool.isClosed).toBe(true);
  });

  it("caps concurrency across real async delays", async () => {
    const pool = new OffscreenPool({ maxConcurrent: 4 });
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        pool.run(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await sleep(5);
          active -= 1;
          return i;
        }),
      ),
    );
    expect(results).toHaveLength(12);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
});
