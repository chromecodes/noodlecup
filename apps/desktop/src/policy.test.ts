import { describe, expect, it } from "vitest";
import { guardNavigationUrl } from "./policy.js";

describe("desktop policy SSRF guard", () => {
  it("uses normalizeNavigationUrl and shared evaluateUrl policy", () => {
    expect(guardNavigationUrl("example.com/path?q=1")).toEqual({
      ok: true,
      url: "https://example.com/path?q=1",
    });
    expect(guardNavigationUrl("http://192.168.1.5:8080/", { allowPrivateNetworks: false })).toMatchObject({
      ok: false,
      code: "blocked_private",
    });
    expect(guardNavigationUrl("http://10.0.0.1/")).toMatchObject({ ok: true });
  });
});
