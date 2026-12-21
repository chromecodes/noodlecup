import { describe, expect, it } from "vitest";
import { splitMarkdownByHeadings, stripInlineMarkdown } from "./headingSections.js";

describe("splitMarkdownByHeadings", () => {
  it("splits at H2/H3 and keeps intro as headingless section", () => {
    const out = splitMarkdownByHeadings("# Title\nintro\n\n## Alpha\nbody a\n\n### Beta\nbody b");
    expect(out.map((s) => s.heading?.title)).toEqual([undefined, "Alpha", "Beta"]);
    expect(out[0]!.source).toContain("# Title");
    expect(out[1]!.source).toContain("body a");
    expect(out[2]!.heading?.level).toBe(3);
  });
  it("ignores headings inside fenced code", () => {
    const out = splitMarkdownByHeadings("## Real\n\n```md\n## not a heading\n```\n\ntail");
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toContain("## not a heading");
  });
  it("strips inline markdown from titles", () => {
    expect(stripInlineMarkdown("**Bold** `code` [link](https://x.dev)")).toBe("Bold code link");
  });
  it("returns single section for headingless text", () => {
    expect(splitMarkdownByHeadings("just text")).toEqual([{ source: "just text" }]);
  });
});
