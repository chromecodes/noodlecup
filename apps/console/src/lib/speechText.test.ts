import { describe, expect, it } from "vitest";
import { speechText } from "./speechText.js";

describe("speechText", () => {
  it("strips markdown symbols and reads link text, drops urls", () => {
    expect(speechText("# Title\n\n**Bold** and [docs](https://example.com/x) https://example.com")).toBe("Title Bold and docs");
  });
  it("replaces fenced code with a placeholder", () => {
    expect(speechText("Before\n\n```ts\nconst x = 1;\n```\n\nAfter")).toBe("Before code block omitted. After");
  });
  it("replaces unclosed streaming fence", () => {
    expect(speechText("Working\n\n```ts\nconst x")).toBe("Working code block omitted.");
  });
  it("keeps inline code text and strips callout tags", () => {
    expect(speechText("> [!NOTE] Use `fork()` carefully")).toBe("NOTE: Use fork() carefully");
  });
  it("handles empty input", () => {
    expect(speechText("")).toBe("");
  });
});
