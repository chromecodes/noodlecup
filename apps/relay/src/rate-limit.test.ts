import { describe, expect, it } from "vitest";
import { SlidingWindowRateLimiter } from "./rate-limit.js";

describe("SlidingWindowRateLimiter", () => {
  it("allows up to maxEvents per window, then blocks", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1_000, maxEvents: 3, now: () => now });
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(false);
    expect(limiter.size()).toBe(1);
  });

  it("slides the window: old events stop counting", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1_000, maxEvents: 2, now: () => now });
    limiter.tryConsume("k", now);
    limiter.tryConsume("k", now);
    expect(limiter.tryConsume("k", now)).toBe(false);
    now += 1_000; // both events have left the window
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(false);
  });

  it("slides partially: only expired events free capacity", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1_000, maxEvents: 3, now: () => now });
    limiter.tryConsume("k", now);
    now += 600;
    limiter.tryConsume("k", now);
    limiter.tryConsume("k", now);
    expect(limiter.tryConsume("k", now)).toBe(false);
    now += 450; // first event (t=1000) expired; the two at 1600 remain
    expect(limiter.tryConsume("k", now)).toBe(true);
    expect(limiter.tryConsume("k", now)).toBe(false);
  });

  it("tracks keys independently", () => {
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1_000, maxEvents: 1, now: () => 1_000 });
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);
    expect(limiter.tryConsume("b")).toBe(true);
    expect(limiter.tryConsume("b")).toBe(false);
  });

  it("prunes stale keys so the map stays bounded", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter({
      windowMs: 1_000,
      maxEvents: 1,
      now: () => now,
      pruneIntervalMs: 500,
    });
    for (let i = 0; i < 50; i++) {
      limiter.tryConsume(`key-${i}`, now);
      now += 10;
    }
    expect(limiter.size()).toBe(50);
    now += 2_000; // everything expired and a prune is due
    limiter.tryConsume("fresh", now);
    expect(limiter.size()).toBe(1);
  });

  it("reset clears one key or all keys", () => {
    const limiter = new SlidingWindowRateLimiter({ windowMs: 1_000, maxEvents: 1, now: () => 1_000 });
    limiter.tryConsume("a");
    limiter.tryConsume("b");
    limiter.reset("a");
    expect(limiter.size()).toBe(1);
    expect(limiter.tryConsume("a")).toBe(true);
    limiter.reset();
    expect(limiter.size()).toBe(0);
  });

  it("rejects invalid configuration", () => {
    expect(() => new SlidingWindowRateLimiter({ windowMs: 0, maxEvents: 1 })).toThrow();
    expect(() => new SlidingWindowRateLimiter({ windowMs: 100, maxEvents: 0 })).toThrow();
    expect(() => new SlidingWindowRateLimiter({ windowMs: 100, maxEvents: 1.5 })).toThrow();
  });
});
