import { describe, it, expect } from "vitest";
import { NormalizedEventSchema, CreateProfileSchema, ProfileDiscoverySchema } from "./index.js";

describe("domain schemas", () => {
  it("validates normalized events", () => {
    expect(NormalizedEventSchema.parse({ type: "assistant_delta", text: "hi" }).type).toBe("assistant_delta");
    expect(() => NormalizedEventSchema.parse({ type: "bogus" })).toThrow();
  });
  it("validates profile + discovery", () => {
    expect(CreateProfileSchema.parse({ harnessId: "pi", name: "x", authMethod: "api_key" }).name).toBe("x");
    expect(ProfileDiscoverySchema.parse({ authenticated: false, models: [], quota: null }).quota).toBeNull();
    expect(ProfileDiscoverySchema.parse({ authenticated: false, models: [], quota: null, error: "not signed in" }).error).toBe("not signed in");
  });
  it("validates compaction lifecycle events", () => {
    const started = NormalizedEventSchema.parse({ type: "compaction", compactionId: "c1", status: "started" });
    expect(started).toMatchObject({ type: "compaction", status: "started" });
    expect(NormalizedEventSchema.parse({ type: "compaction", status: "completed" }).type).toBe("compaction");
    expect(NormalizedEventSchema.parse({ type: "compaction", status: "failed", error: "model unavailable" }).type).toBe("compaction");
    expect(NormalizedEventSchema.parse({ type: "compaction", status: "cancelled" }).type).toBe("compaction");
    expect(() => NormalizedEventSchema.parse({ type: "compaction", status: "exploded" })).toThrow();
    // The lifecycle schema carries only id/status/error: summary prose is
    // stripped by the bridge before an event is ever constructed.
    const strict = NormalizedEventSchema.safeParse({ type: "compaction", status: "completed", summary: "raw prose" });
    expect(strict.success && "summary" in strict.data).toBe(false);
  });
  it("validates context_usage events", () => {
    const u = NormalizedEventSchema.parse({ type: "context_usage", usedTokens: 512, limitTokens: 2048, usedPct: 25 });
    expect(u).toMatchObject({ type: "context_usage", usedPct: 25 });
    expect(() => NormalizedEventSchema.parse({ type: "context_usage", usedTokens: -1, limitTokens: 2048, usedPct: 0 })).toThrow();
    expect(() => NormalizedEventSchema.parse({ type: "context_usage", usedTokens: 1, limitTokens: 0, usedPct: 0 })).toThrow();
    expect(() => NormalizedEventSchema.parse({ type: "context_usage", usedTokens: 1, limitTokens: 2, usedPct: 101 })).toThrow();
  });
});
