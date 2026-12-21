import { describe, expect, it } from "vitest";
import { parseMermaidDirection, swappedDirection, withMermaidDirection } from "./mermaidDirection.js";

describe("mermaidDirection", () => {
  it("parses flowchart directions and normalizes TD/DT aliases", () => {
    expect(parseMermaidDirection("flowchart TB\n A-->B")).toBe("TB");
    expect(parseMermaidDirection("flowchart TD\n A-->B")).toBe("TB");
    expect(parseMermaidDirection("graph LR\n A-->B")).toBe("LR");
    expect(parseMermaidDirection("  flowchart RL\n A-->B")).toBe("RL");
  });
  it("returns null for non-flowchart diagrams", () => {
    expect(parseMermaidDirection("sequenceDiagram\n A->>B: hi")).toBeNull();
    expect(parseMermaidDirection("")).toBeNull();
  });
  it("swaps direction in place, preserving the rest", () => {
    const src = "flowchart TB\n    A[one] --> B[two]";
    expect(withMermaidDirection(src, "LR")).toBe("flowchart LR\n    A[one] --> B[two]");
    expect(withMermaidDirection("sequenceDiagram\n A->>B: hi", "LR")).toBe("sequenceDiagram\n A->>B: hi");
  });
  it("swappedDirection toggles LR<->TB", () => {
    expect(swappedDirection("TB")).toBe("LR");
    expect(swappedDirection("LR")).toBe("TB");
  });
});
