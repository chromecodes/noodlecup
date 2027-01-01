import { describe, expect, it } from "vitest";
import {
  DEFAULT_IMMEDIATE_KINDS,
  StreamCoalescer,
  WINDOW_MAX_MS,
  WINDOW_MIN_MS,
  createManualClock,
  type CoalescedBatch,
  type CoalescerItem,
} from "./coalescer.js";
import { utf8ToBytes } from "./encoding.js";

function item(kind: string, streamId: string, text: string, ts?: number): CoalescerItem {
  return { kind, streamId, payload: utf8ToBytes(text), ...(ts === undefined ? {} : { ts }) };
}

function collect(): { batches: CoalescedBatch[][]; onFlush: (b: CoalescedBatch[]) => void } {
  const batches: CoalescedBatch[][] = [];
  return { batches, onFlush: (b) => batches.push(b) };
}

describe("createManualClock", () => {
  it("fires due timers in deterministic order on advance", () => {
    const clock = createManualClock(1000);
    const fired: string[] = [];
    clock.setTimer(() => fired.push("late"), 50);
    clock.setTimer(() => fired.push("early"), 10);
    clock.setTimer(() => fired.push("mid"), 10);
    expect(clock.pendingTimerCount()).toBe(3);
    clock.advance(10);
    expect(fired).toEqual(["early", "mid"]);
    expect(clock.currentTime).toBe(1010);
    clock.advance(40);
    expect(fired).toEqual(["early", "mid", "late"]);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("rejects negative advance", () => {
    const clock = createManualClock();
    expect(() => clock.advance(-1)).toThrow(RangeError);
  });
});

describe("StreamCoalescer window batching", () => {
  it("flushes delta items after the configured window (deterministic)", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.push(item("delta", "chat-1", "Hello"));
    coalescer.push(item("delta", "chat-1", " world"));
    expect(coalescer.pendingItemCount).toBe(2);
    expect(batches).toHaveLength(0); // nothing before the window elapses
    clock.advance(199);
    expect(batches).toHaveLength(0);
    clock.advance(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.[0]?.items.map((i) => i.payload)).toEqual([
      utf8ToBytes("Hello"),
      utf8ToBytes(" world"),
    ]);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("flushes immediately on non-delta kinds, preserving arrival order", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.push(item("delta", "chat-1", "partial"));
    coalescer.push(item("permission", "chat-1", "approve?"));
    expect(batches).toHaveLength(1);
    expect(batches[0]?.[0]?.items.map((i) => i.kind)).toEqual(["delta", "permission"]);
    // Timer was cleared — advancing the window triggers no second flush.
    clock.advance(1000);
    expect(batches).toHaveLength(1);
  });

  it("flushes each immediate kind in DEFAULT_IMMEDIATE_KINDS", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    for (const kind of DEFAULT_IMMEDIATE_KINDS) {
      coalescer.push(item(kind, "s", kind));
    }
    expect(batches).toHaveLength(DEFAULT_IMMEDIATE_KINDS.length);
  });

  it("flushes custom immediate kinds when configured", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({
      clock,
      onFlush,
      immediateKinds: ["alert"],
    });
    coalescer.push(item("delta", "s", "x"));
    coalescer.push(item("alert", "s", "y"));
    expect(batches).toHaveLength(1);
    expect(batches[0]?.[0]?.items).toHaveLength(2);
  });

  it("groups batches per stream without mixing", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.push(item("delta", "s1", "a"));
    coalescer.push(item("delta", "s2", "b"));
    coalescer.push(item("delta", "s1", "c"));
    coalescer.flush();
    expect(batches).toHaveLength(1);
    const flushed = batches[0] ?? [];
    expect(flushed.map((b) => b.streamId)).toEqual(["s1", "s2"]);
    expect(flushed[0]?.items.map((i) => i.payload)).toEqual([utf8ToBytes("a"), utf8ToBytes("c")]);
    expect(flushed[1]?.items.map((i) => i.payload)).toEqual([utf8ToBytes("b")]);
    expect(flushed[0]?.bytes).toBe(2);
  });

  it("splits at item boundaries when maxBytes would overflow", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush, maxBytes: 100 });
    coalescer.push(item("delta", "s", "a".repeat(60)));
    coalescer.push(item("delta", "s", "b".repeat(60))); // 60+60 > 100 → flush first
    expect(batches).toHaveLength(1);
    expect((batches[0]?.[0]?.items ?? []).length).toBe(1);
    expect(coalescer.pendingByteCount).toBe(60);
    clock.advance(200);
    expect(batches).toHaveLength(2);
    expect((batches[1]?.[0]?.items ?? []).length).toBe(1);
  });

  it("flushes oversized single items alone and immediately", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush, maxBytes: 100 });
    coalescer.push(item("delta", "s", "x".repeat(150)));
    expect(batches).toHaveLength(1);
    expect((batches[0]?.[0]?.items ?? []).length).toBe(1);
    expect(coalescer.pendingItemCount).toBe(0);
  });

  it("flushes at the maxItems cap", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush, maxItems: 2 });
    coalescer.push(item("delta", "s", "1"));
    coalescer.push(item("delta", "s", "2"));
    expect(batches).toHaveLength(0); // cap hit only when ADDING would overflow
    coalescer.push(item("delta", "s", "3"));
    expect(batches).toHaveLength(1);
    expect((batches[0]?.[0]?.items ?? []).length).toBe(2);
    expect(coalescer.pendingItemCount).toBe(1);
  });

  it("dispose flushes remaining items and rejects further pushes", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.push(item("delta", "s", "pending"));
    coalescer.dispose();
    expect(batches).toHaveLength(1);
    expect(coalescer.isDisposed).toBe(true);
    expect(() => coalescer.push(item("delta", "s", "late"))).toThrow(/disposed/);
    expect(() => coalescer.dispose()).not.toThrow(); // idempotent
    clock.advance(1000);
    expect(batches).toHaveLength(1);
  });

  it("manual flush emits nothing when idle", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.flush();
    expect(batches).toHaveLength(0);
  });

  it("clamps the window into the 150–250ms budget", () => {
    const clock = createManualClock();
    const { batches, onFlush } = collect();
    const tight = new StreamCoalescer({ clock, onFlush, windowMs: 5 });
    expect(tight.window).toBe(WINDOW_MIN_MS);
    const loose = new StreamCoalescer({ clock, onFlush, windowMs: 10_000 });
    expect(loose.window).toBe(WINDOW_MAX_MS);
    const pushed = new StreamCoalescer({ clock, onFlush });
    pushed.push(item("delta", "s", "x"));
    clock.advance(WINDOW_MIN_MS);
    // The default coalescer (200ms window) hasn't fired at 150ms.
    expect(batches).toHaveLength(0);
  });

  it("validates constructor and push inputs", () => {
    const clock = createManualClock();
    const { onFlush } = collect();
    expect(() => new StreamCoalescer({ clock, onFlush: undefined as never })).toThrow(TypeError);
    const coalescer = new StreamCoalescer({ clock, onFlush });
    expect(() => coalescer.push(item("delta", "", "x"))).toThrow(TypeError);
    expect(() =>
      coalescer.push({ kind: "delta", streamId: "s", payload: "nope" as never }),
    ).toThrow(TypeError);
  });

  it("records batch timestamps from item ts when provided", () => {
    const clock = createManualClock(5000);
    const { batches, onFlush } = collect();
    const coalescer = new StreamCoalescer({ clock, onFlush });
    coalescer.push(item("delta", "s", "a", 100));
    coalescer.push(item("delta", "s", "b", 300));
    coalescer.flush();
    const batch = batches[0]?.[0];
    expect(batch?.startedAt).toBe(100);
    expect(batch?.endedAt).toBe(300);
  });
});
