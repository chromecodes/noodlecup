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
});
