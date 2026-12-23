import { describe, it, expect } from "vitest";
import {
  countTextStats,
  extractWikiLinks,
  findBacklinks,
  getHeadingOutline,
  outgoingLinks,
  resolveWikiLinkTarget,
  wikiTargetBaseName,
} from "./vaultLinks.js";

describe("vaultLinks", () => {
  it("extracts wiki-links with alias and heading, skipping fenced code", () => {
    const content = [
      "# Title",
      "See [[other-note]], [[deep/path/page|Label]] and [[target#Section]].",
      "```",
      "[[not-a-link]]",
      "```",
      "Empty [[]] ignored, duplicate [[other-note]] kept.",
    ].join("\n");
    const links = extractWikiLinks(content);
    expect(links.map((l) => l.target)).toEqual(["other-note", "deep/path/page", "target", "other-note"]);
    expect(links[1]).toMatchObject({ target: "deep/path/page", alias: "Label" });
    expect(links[2]).toMatchObject({ target: "target", heading: "Section" });
    expect(links[0]?.raw).toBe("[[other-note]]");
  });

  it("resolves targets by path then basename, stripping extensions", () => {
    const paths = ["ideas/other-note.md", "deep/path/page.md", "other-note.md"];
    expect(resolveWikiLinkTarget("ideas/other-note", paths)).toBe("ideas/other-note.md");
    expect(resolveWikiLinkTarget("other-note.md", paths)).toBe("other-note.md");
    expect(resolveWikiLinkTarget("other-note", ["ideas/other-note.md", "deep/path/page.md"])).toBe("ideas/other-note.md");
    expect(resolveWikiLinkTarget("missing", paths)).toBeNull();
    expect(wikiTargetBaseName("a/b/note.markdown")).toBe("note");
  });

  it("builds a heading outline reusing headingSections (H1 + H2/H3, fence-aware)", () => {
    const content = [
      "# Top",
      "intro",
      "## Alpha **bold**",
      "body",
      "```",
      "## Not a heading",
      "```",
      "### Beta",
      "## Gamma",
    ].join("\n");
    expect(getHeadingOutline(content)).toEqual([
      { level: 1, title: "Top" },
      { level: 2, title: "Alpha bold" },
      { level: 3, title: "Beta" },
      { level: 2, title: "Gamma" },
    ]);
  });

  it("counts words/lines/bytes", () => {
    expect(countTextStats("hello world\nagain")).toEqual({ words: 3, lines: 2, bytes: 17 });
    expect(countTextStats("")).toEqual({ words: 0, lines: 0, bytes: 0 });
  });

  it("finds backlinks and resolves outgoing links", () => {
    const files = [
      { path: "target.md", content: "# Target\n[[child]]" },
      { path: "child.md", content: "see [[target]]" },
      { path: "unrelated.md", content: "nothing here" },
      { path: "also/deep.md", content: "also [[target.md]]" },
    ];
    expect(findBacklinks(files, "target.md").map((f) => f.path)).toEqual(["child.md", "also/deep.md"]);
    const outgoing = outgoingLinks("# Target\n[[child]] and [[ghost]]", files.map((f) => f.path));
    expect(outgoing.map((l) => l.resolvedPath)).toEqual(["child.md", null]);
  });
});
