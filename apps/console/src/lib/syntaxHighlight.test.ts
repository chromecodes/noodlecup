import { describe, expect, it } from "vitest";
import {
  detectHighlightLanguage,
  highlightCodeToLines,
  MAX_HIGHLIGHT_BYTES,
  splitHighlightedHtmlIntoLines,
} from "./syntaxHighlight.js";

describe("detectHighlightLanguage", () => {
  it("maps common extensions and special filenames", () => {
    expect(detectHighlightLanguage("src/App.tsx")).toBe("typescript");
    expect(detectHighlightLanguage("scripts/run.sh")).toBe("bash");
    expect(detectHighlightLanguage("data/config.json")).toBe("json");
    expect(detectHighlightLanguage("Dockerfile")).toBe("dockerfile");
    expect(detectHighlightLanguage("notes.unknownext")).toBeNull();
  });
});

describe("splitHighlightedHtmlIntoLines", () => {
  it("balances span tags across multiline tokens", () => {
    const lines = splitHighlightedHtmlIntoLines('<span class="hljs-comment">/* a\nb */</span>\nconst x = 1;');
    expect(lines).toEqual([
      '<span class="hljs-comment">/* a</span>',
      '<span class="hljs-comment">b */</span>',
      "const x = 1;",
    ]);
  });
});

describe("highlightCodeToLines", () => {
  it("highlights TypeScript code into one HTML string per line", () => {
    const result = highlightCodeToLines("const answer = 42;\nexport default answer;", "index.ts");
    expect(result).not.toBeNull();
    expect(result!.language).toBe("typescript");
    expect(result!.lines).toHaveLength(2);
    expect(result!.lines[0]).toContain("hljs-keyword");
  });

  it("returns null for unsupported extensions or oversized files", () => {
    expect(highlightCodeToLines("hello", "file.unknown")).toBeNull();
    expect(highlightCodeToLines("a".repeat(MAX_HIGHLIGHT_BYTES + 1), "big.ts")).toBeNull();
  });
});
