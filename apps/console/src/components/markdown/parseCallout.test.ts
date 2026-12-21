import { describe, expect, it } from "vitest";
import { parseCallout } from "./parseCallout.js";

describe("parseCallout", () => {
  it("parses a NOTE alert", () => {
    expect(parseCallout("[!NOTE]\nRemember this.")).toEqual({ kind: "note", title: "Note", body: "Remember this." });
  });
  it("parses kinds case-insensitively with custom title", () => {
    expect(parseCallout("[!warning] Watch out\nBody")).toEqual({ kind: "warning", title: "Watch out", body: "Body" });
  });
  it("strips blockquote markers from body", () => {
    expect(parseCallout("[TIP]\n> hint")).toBeNull();
    expect(parseCallout("> [!TIP]\n> hint text")).toEqual({ kind: "tip", title: "Tip", body: "hint text" });
  });
  it("returns null for ordinary text", () => {
    expect(parseCallout("just a paragraph")).toBeNull();
  });
});
