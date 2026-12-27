import { describe, expect, it } from "vitest";
import { apiErrorMessage, isMissingRouteFailure } from "./apiErrors.js";

class FakeApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly json: Record<string, unknown> | null,
    message = "API failed",
  ) {
    super(message);
  }
}

describe("apiErrorMessage", () => {
  it("prefers the server { error } message", () => {
    expect(apiErrorMessage(new FakeApiError(404, { error: "file not found" }), "fallback")).toBe("file not found");
  });

  it("falls back to the Error message, then the provided fallback", () => {
    expect(apiErrorMessage(new Error("network down"), "fallback")).toBe("network down");
    expect(apiErrorMessage("weird", "fallback")).toBe("fallback");
    expect(apiErrorMessage(new FakeApiError(500, { error: "   " }), "fallback")).toBe("API failed");
  });
});

describe("isMissingRouteFailure", () => {
  it("treats 501, generic not-found 404s, and blank 404 bodies as missing routes", () => {
    expect(isMissingRouteFailure(501, { error: "not implemented" })).toBe(true);
    expect(isMissingRouteFailure(404, { error: "not found" })).toBe(true);
    expect(isMissingRouteFailure(404, { error: "Not Found" })).toBe(true);
    expect(isMissingRouteFailure(404, {})).toBe(true);
    expect(isMissingRouteFailure(404, null)).toBe(true);
  });

  it("does not treat real resource 404/400/500 responses as missing routes", () => {
    expect(isMissingRouteFailure(404, { error: "file not found" })).toBe(false);
    expect(isMissingRouteFailure(404, { error: "project not found" })).toBe(false);
    expect(isMissingRouteFailure(400, { error: "path is required" })).toBe(false);
    expect(isMissingRouteFailure(500, { error: "not found" })).toBe(false);
  });
});
