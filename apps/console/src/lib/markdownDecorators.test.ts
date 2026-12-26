import { describe, expect, it } from "vitest";
import { decorateProseText } from "./markdownDecorators.js";

describe("decorateProseText", () => {
  it("shades balanced parenthetical prose remarks", () => {
    const segs = decorateProseText("Node ≥ 22 (developed on v26.14.0), TypeScript strict.");
    expect(segs).toEqual([
      { kind: "text", text: "Node ≥ 22 " },
      { kind: "paren", text: "(developed on v26.14.0)" },
      { kind: "text", text: ", TypeScript strict." },
    ]);
  });

  it("handles nested parentheses cleanly", () => {
    const segs = decorateProseText("Value (see note (a)) here");
    expect(segs).toEqual([
      { kind: "text", text: "Value " },
      { kind: "paren", text: "(see note (a))" },
      { kind: "text", text: " here" },
    ]);
  });

  it("leaves unbalanced parens and empty () as plain text", () => {
    expect(decorateProseText("fn() and (unclosed")).toEqual([
      { kind: "text", text: "fn() and (unclosed" },
    ]);
  });

  it("highlights unambiguous positive and negative metrics", () => {
    const segs = decorateProseText("Recall ↑ +12.4%, Latency ↓ -5.2%, status PASS and FAIL.");
    expect(segs.filter((s) => s.kind === "metric-up").map((s) => s.text)).toEqual(["↑", "+12.4%", "PASS"]);
    expect(segs.filter((s) => s.kind === "metric-down").map((s) => s.text)).toEqual(["↓", "-5.2%", "FAIL"]);
  });

  it("does not color hyphenated words, dates, or version numbers", () => {
    const segs = decorateProseText("read-only mode on 2026-12-26 with v26.14.0");
    expect(segs.every((s) => s.kind === "text")).toBe(true);
  });

  it("returns empty array for empty input", () => {
    expect(decorateProseText("")).toEqual([]);
  });
});
