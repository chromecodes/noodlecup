import { describe, expect, it } from "vitest";
import { formatRedactedDiagnostics, redactSecrets, redactValue } from "./diagnostics.js";

describe("redactSecrets", () => {
  it("strips pairCode/hostPub/sas and bearer tokens", () => {
    const out = redactSecrets("pairCode=abc123&hostPub=xyz sas=123456 Bearer tok-999");
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("xyz");
    expect(out).not.toContain("tok-999");
    expect(out).toContain("<redacted>");
  });
  it("redacts a pairing link wholesale", () => {
    const out = redactSecrets("see noodlecup-mobile://pair?relay=wss://x#pairCode=shh");
    expect(out).not.toContain("pairCode=shh");
  });
});

describe("formatRedactedDiagnostics", () => {
  it("redacts sensitive keys and nulls honestly", () => {
    const out = formatRedactedDiagnostics({ token: "abc", rttMs: null, state: "connected" });
    expect(out).toContain("token: <redacted>");
    expect(out).toContain("rttMs: —");
    expect(out).toContain("state: connected");
    expect(redactValue({ nested: { apiKey: "k" } })).toEqual({ nested: { apiKey: "<redacted>" } });
  });
});
