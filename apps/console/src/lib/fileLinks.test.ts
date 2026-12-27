import { describe, expect, it } from "vitest";
import {
  buildFileLinkHref,
  buildOpenInPayload,
  decodeFileRefPath,
  fileBasename,
  findFileReferences,
  FILE_LINK_SCHEME,
  linkifyFileReferences,
  normalizeProjectFilePath,
  parseFileLinkHref,
  parseFileReference,
  parseFileUri,
  parseInlineCodeFileReference,
  parseMarkdownFileHref,
  shouldPreserveLinkHref,
  splitTextByFileReferences,
} from "./fileLinks.js";

describe("parseFileReference", () => {
  it("parses path:line:col", () => {
    const ref = parseFileReference("apps/console/src/api.ts:42:7");
    expect(ref).toEqual({ path: "apps/console/src/api.ts", line: 42, column: 7, raw: "apps/console/src/api.ts:42:7" });
  });

  it("parses path:line without column", () => {
    const ref = parseFileReference("src/app.ts:42");
    expect(ref).toMatchObject({ path: "src/app.ts", line: 42, column: null });
  });

  it("parses a bare relative path (no line numbers)", () => {
    const ref = parseFileReference("packages/db/src/schema.ts");
    expect(ref).toMatchObject({ path: "packages/db/src/schema.ts", line: null, column: null });
  });

  it("strips a leading ./ and keeps the rest verbatim", () => {
    const ref = parseFileReference("./docs/plan.md:3");
    expect(ref).toMatchObject({ path: "docs/plan.md", line: 3, column: null });
  });

  it("rejects absolute paths", () => {
    expect(parseFileReference("/etc/passwd:1")).toBeNull();
    expect(parseFileReference("C:/Windows/win.ini:1")).toBeNull();
    expect(parseFileReference("C:\\Windows\\win.ini")).toBeNull();
  });

  it("rejects .. traversal in any segment", () => {
    expect(parseFileReference("../../secrets.txt:1")).toBeNull();
    expect(parseFileReference("src/../etc/passwd")).toBeNull();
    expect(parseFileReference("a/./b.ts")).toBeNull();
  });

  it("rejects URL schemes and hosts", () => {
    expect(parseFileReference("https://example.com/a.ts:1")).toBeNull();
    expect(parseFileReference("file:///home/me/x.ts")).toBeNull();
    expect(parseFileReference("ftp://host/a.ts")).toBeNull();
  });

  it("rejects extensionless final segments (prose guard)", () => {
    expect(parseFileReference("TODO:3")).toBeNull();
    expect(parseFileReference("Makefile:12")).toBeNull();
    expect(parseFileReference("note:1")).toBeNull();
  });

  it("rejects malformed line/column numbers", () => {
    expect(parseFileReference("a.ts:0")).toBeNull();
    expect(parseFileReference("a.ts:-3")).toBeNull();
    expect(parseFileReference("a.ts:abc")).toBeNull();
    expect(parseFileReference("a.ts:1:x")).toBeNull();
  });

  it("rejects whitespace, empty, and control characters", () => {
    expect(parseFileReference("")).toBeNull();
    expect(parseFileReference("   ")).toBeNull();
    expect(parseFileReference("a b.ts:1")).toBeNull();
    // eslint-disable-next-line no-control-regex
    expect(parseFileReference("a\u0007.ts:1")).toBeNull();
  });

  it("rejects empty segments (double slash, trailing slash)", () => {
    expect(parseFileReference("src//app.ts:1")).toBeNull();
    expect(parseFileReference("src/app.ts/:1")).toBeNull();
  });
});

describe("splitTextByFileReferences", () => {
  it("splits mixed text into text + ref segments", () => {
    const segments = splitTextByFileReferences("Fixed in src/app.ts:42 and docs/plan.md");
    const refs = segments.filter((s) => s.type === "ref");
    expect(refs).toHaveLength(2);
    expect((refs[0] as { ref: { path: string; line: number | null } }).ref).toMatchObject({ path: "src/app.ts", line: 42 });
    expect((refs[1] as { ref: { path: string } }).ref).toMatchObject({ path: "docs/plan.md" });
    // Text around the references is preserved.
    const texts = segments.filter((s) => s.type === "text").map((s) => (s as { text: string }).text);
    expect(texts.join("")).toBe("Fixed in  and ");
  });

  it("keeps sentence-trailing dots out of the reference", () => {
    const segments = splitTextByFileReferences("See docs/plan.md.");
    const ref = segments.find((s) => s.type === "ref");
    expect(ref).toMatchObject({ text: "docs/plan.md" });
    expect((ref as { ref: { path: string } }).ref.path).toBe("docs/plan.md");
  });

  it("skips references embedded in URLs", () => {
    const segments = splitTextByFileReferences("https://example.com/src/app.ts:42 and file:///x/y.ts:1");
    expect(segments.filter((s) => s.type === "ref")).toHaveLength(0);
  });

  it("returns the whole text as one segment when nothing matches", () => {
    const segments = splitTextByFileReferences("no references here");
    expect(segments).toEqual([{ type: "text", text: "no references here" }]);
  });

  it("handles empty input", () => {
    expect(splitTextByFileReferences("")).toEqual([]);
  });
});

describe("findFileReferences", () => {
  it("finds and dedupes safe references in order", () => {
    const refs = findFileReferences("a.ts:1 b.ts:2 a.ts:1 c/d.ts");
    expect(refs.map((r) => r.raw)).toEqual(["a.ts:1", "b.ts:2", "c/d.ts"]);
  });
});

describe("link href round-trip", () => {
  it("encodes and decodes a reference safely", () => {
    const ref = parseFileReference("src/app.ts:42:7");
    expect(ref).not.toBeNull();
    const href = buildFileLinkHref(ref!);
    expect(href.startsWith(`${FILE_LINK_SCHEME}://`)).toBe(true);
    expect(parseFileLinkHref(href)).toEqual(ref);
  });

  it("rejects foreign or malformed hrefs", () => {
    expect(parseFileLinkHref("https://example.com/a.ts:1")).toBeNull();
    expect(parseFileLinkHref(`${FILE_LINK_SCHEME}://%E0%A4%A`)).toBeNull();
    expect(parseFileLinkHref(`${FILE_LINK_SCHEME}://${encodeURIComponent("/etc/passwd")}`)).toBeNull();
  });
});

describe("linkifyFileReferences", () => {
  it("linkifies bare references in prose", () => {
    const out = linkifyFileReferences("Broken at src/app.ts:42");
    expect(out).toBe(`Broken at [src/app.ts:42](${FILE_LINK_SCHEME}://${encodeURIComponent("src/app.ts:42")})`);
  });

  it("leaves fenced code blocks untouched", () => {
    const input = ["```ts", "const x = 'src/app.ts:42';", "```"].join("\n");
    expect(linkifyFileReferences(input)).toBe(input);
  });

  it("leaves inline code spans untouched", () => {
    const input = "See `src/app.ts:42` for details.";
    expect(linkifyFileReferences(input)).toBe(input);
  });

  it("linkifies around fenced blocks without corrupting them", () => {
    const input = ["Error in src/app.ts:42", "```", "src/other.ts:9", "```"].join("\n");
    const out = linkifyFileReferences(input);
    expect(out).toContain(`[src/app.ts:42](${FILE_LINK_SCHEME}://`);
    expect(out).toContain("```\nsrc/other.ts:9\n```");
    expect(out).not.toContain(`[src/other.ts:9]`);
  });

  it("does not linkify URL paths", () => {
    const input = "Docs: https://example.com/src/app.ts:42";
    expect(linkifyFileReferences(input)).toBe(input);
  });
});

describe("buildOpenInPayload", () => {
  it("includes line and column when present", () => {
    expect(buildOpenInPayload({ path: "a.ts", line: 3, column: 5 }, "vscode")).toEqual({
      app: "vscode",
      path: "a.ts",
      line: 3,
      column: 5,
    });
  });

  it("omits undefined fields (never sends null)", () => {
    expect(buildOpenInPayload({ path: "a.ts", line: null, column: null }, "zed")).toEqual({
      app: "zed",
      path: "a.ts",
    });
  });
});

describe("version numbers & numeric tokens (Bug 1)", () => {
  it("rejects semver and bare numeric tokens", () => {
    expect(parseFileReference("v26.14.0")).toBeNull();
    expect(parseFileReference("26.14.0")).toBeNull();
    expect(parseFileReference("1.2.3")).toBeNull();
    expect(parseFileReference("V1.0.0-rc1")).toBeNull();
    expect(parseFileReference("v2.6.7-beta.1")).toBeNull();
    expect(parseFileReference("3.14.159")).toBeNull();
    expect(parseFileReference("0.1")).toBeNull();
    expect(parseFileReference("127.0.0.1:4317")).toBeNull();
  });

  it("rejects durations, seconds, sizes, multipliers, and clock/ISO timestamps", () => {
    expect(parseFileReference("12.5s")).toBeNull();
    expect(parseFileReference("0.8ms")).toBeNull();
    expect(parseFileReference("3.2sec")).toBeNull();
    expect(parseFileReference("1.5min")).toBeNull();
    expect(parseFileReference("2.5h")).toBeNull();
    expect(parseFileReference("1.2mb")).toBeNull();
    expect(parseFileReference("4.2kb")).toBeNull();
    expect(parseFileReference("3.5B")).toBeNull();
    expect(parseFileReference("2.4x")).toBeNull();
    expect(parseFileReference("10.5px")).toBeNull();
    expect(parseFileReference("12:30")).toBeNull();
    expect(parseFileReference("00:23:17.123Z")).toBeNull();
    expect(parseFileReference("2026-12-28T00:23:17.123Z")).toBeNull();
  });

  it("does not linkify versions, durations, or timestamps in prose", () => {
    const input = "Node ≥ 22 (v26.14.0) built in 1.85s (450.2ms), used 3.5B tokens at 2026-12-28T00:23:17.123Z.";
    expect(linkifyFileReferences(input)).toBe(input);
  });

  it("resolves plain relative and absolute markdown file hrefs", () => {
    expect(parseMarkdownFileHref("apps/console/src/App.tsx", "/home/me/proj")).toMatchObject({
      path: "apps/console/src/App.tsx",
      line: null,
    });
    expect(parseMarkdownFileHref("/home/me/proj/apps/console/src/App.tsx:42", "/home/me/proj")).toEqual({
      path: "apps/console/src/App.tsx",
      absolutePath: "/home/me/proj/apps/console/src/App.tsx",
      insideProject: true,
      line: 42,
      column: null,
      raw: "App.tsx",
    });
    expect(parseMarkdownFileHref("https://example.com/a.ts", "/home/me/proj")).toBeNull();
    expect(parseMarkdownFileHref("#section", "/home/me/proj")).toBeNull();
  });

  it("still links real file paths with extensions containing letters", () => {
    expect(parseFileReference("video.mp4")?.path).toBe("video.mp4");
    expect(parseFileReference("logs/retrieval-eval-summary.md")?.path).toBe("logs/retrieval-eval-summary.md");
  });

  it("does not corrupt existing markdown links", () => {
    const input = "Reports updated in [retrieval-eval-summary.md](file:///home/me/proj/logs/retrieval-eval-summary.md).";
    expect(linkifyFileReferences(input)).toBe(input);
  });
});

describe("parseFileUri & fileBasename (Bug 2/5)", () => {
  it("converts file:// URI inside project root to relative path", () => {
    const ref = parseFileUri(
      "file:///home/me/proj/logs/retrieval-eval-summary.md#L12",
      "/home/me/proj",
    );
    expect(ref).toEqual({
      path: "logs/retrieval-eval-summary.md",
      absolutePath: "/home/me/proj/logs/retrieval-eval-summary.md",
      insideProject: true,
      line: 12,
      column: null,
      raw: "retrieval-eval-summary.md",
    });
  });

  it("marks file:// URI outside project root as insideProject: false", () => {
    const ref = parseFileUri("file:///other/place/report.md", "/home/me/proj");
    expect(ref?.insideProject).toBe(false);
    expect(ref?.path).toBe("/other/place/report.md");
    expect(ref?.raw).toBe("report.md");
  });

  it("extracts readable basenames", () => {
    expect(fileBasename("/home/me/proj/logs/retrieval-eval-summary.md")).toBe("retrieval-eval-summary.md");
    expect(fileBasename("src/app.ts")).toBe("app.ts");
  });
});

describe("linkifyFileReferences bare file:/// URIs (Item 15)", () => {
  it("converts bare file:/// URI into a clickable markdown link with basename", () => {
    const input = 'See "file:///home/hameed/projects/noodlecup/apps/console/src/App.tsx".';
    expect(linkifyFileReferences(input)).toBe(
      'See "[App.tsx](file:///home/hameed/projects/noodlecup/apps/console/src/App.tsx)".',
    );
  });

  it("preserves #L line fragment and trailing sentence punctuation", () => {
    const input = "Check file:///home/me/proj/src/app.ts#L42, then continue.";
    expect(linkifyFileReferences(input)).toBe(
      "Check [app.ts:42](file:///home/me/proj/src/app.ts#L42), then continue.",
    );
  });

  it("leaves bare file:/// URIs inside inline code and fenced blocks untouched", () => {
    const inline = "Raw `file:///home/me/proj/src/app.ts` stays literal.";
    expect(linkifyFileReferences(inline)).toBe(inline);
    const fenced = "```\nfile:///home/me/proj/src/app.ts\n```";
    expect(linkifyFileReferences(fenced)).toBe(fenced);
  });
});

describe("real thread patterns (thr_py3i8kdrkf)", () => {
  const root = "/home/hameed/projects/my app";

  it("resolves encoded spaces, route groups, and dot-directories inside the project", () => {
    expect(
      parseFileUri("file:///home/hameed/projects/my%20app/src/app/(client)/page.tsx#L42", root),
    ).toEqual({
      path: "src/app/(client)/page.tsx",
      absolutePath: "/home/hameed/projects/my app/src/app/(client)/page.tsx",
      insideProject: true,
      line: 42,
      column: null,
      raw: "page.tsx",
    });
    expect(
      parseFileUri(
        "file:///home/hameed/projects/my%20app/PR%20Doc/.ai-export/build_context.py:12:3",
        root,
      ),
    ).toMatchObject({
      path: "PR Doc/.ai-export/build_context.py",
      insideProject: true,
      line: 12,
      column: 3,
      raw: "build_context.py",
    });
    expect(parseFileReference("src/app/(client)/page.tsx:42")).toMatchObject({
      path: "src/app/(client)/page.tsx",
      line: 42,
      column: null,
    });
    expect(parseFileReference("src/app/[id]/page.tsx")).toMatchObject({
      path: "src/app/[id]/page.tsx",
      line: null,
    });
    expect(parseFileReference(".ai-export/build_context.py")).toMatchObject({
      path: ".ai-export/build_context.py",
      line: null,
    });
  });

  it("marks encoded-space files and directories outside the project as external", () => {
    const file = parseFileUri("file:///home/hameed/projects/other%20repo/README.md", root);
    expect(file).toMatchObject({
      path: "/home/hameed/projects/other repo/README.md",
      absolutePath: "/home/hameed/projects/other repo/README.md",
      insideProject: false,
      raw: "README.md",
    });
    expect(file?.isDirectory).toBeUndefined();
    const dir = parseFileUri("file:///home/hameed/projects/personal_doc", root);
    expect(dir).toMatchObject({
      path: "/home/hameed/projects/personal_doc",
      absolutePath: "/home/hameed/projects/personal_doc",
      insideProject: false,
      isDirectory: true,
      raw: "personal_doc",
    });
    const trailingDir = parseFileUri("file:///home/hameed/projects/personal_doc/", root);
    expect(trailingDir).toMatchObject({
      path: "/home/hameed/projects/personal_doc",
      isDirectory: true,
      insideProject: false,
    });
    expect(parseFileUri("file:///home/hameed/projects/personal_doc/../../etc/passwd")).toBeNull();
    expect(parseFileUri("file:///home/hameed/projects/bad%E0%A4%A.md")).toBeNull();
  });

  it("parses relative and absolute markdown file hrefs with encoded spaces and parens", () => {
    expect(parseMarkdownFileHref("PR%20Doc/notes.md", root)).toMatchObject({
      path: "PR Doc/notes.md",
      raw: "PR%20Doc/notes.md",
      line: null,
      column: null,
    });
    expect(parseMarkdownFileHref("src/app/(client)/page.tsx:42", root)).toMatchObject({
      path: "src/app/(client)/page.tsx",
      line: 42,
    });
    expect(
      parseMarkdownFileHref("/home/hameed/projects/my%20app/PR%20Doc/.ai-export/doc.md:7", root),
    ).toMatchObject({
      path: "PR Doc/.ai-export/doc.md",
      absolutePath: "/home/hameed/projects/my app/PR Doc/.ai-export/doc.md",
      insideProject: true,
      line: 7,
    });
    expect(parseMarkdownFileHref("/home/hameed/projects/my%20app/PR%20Doc", root)).toBeNull();
    expect(parseMarkdownFileHref("file:///home/hameed/projects/personal_doc", root)).toMatchObject({
      insideProject: false,
      isDirectory: true,
    });
  });

  it("preserves existing markdown links containing route-group parens and titles", () => {
    const linked = "[page.tsx](file:///home/me/proj/src/app/(client)/page.tsx)";
    expect(linkifyFileReferences(linked)).toBe(linked);
    const titled = '[notes](file:///home/me/proj/PR%20Doc/notes.md "Notes (v2)")';
    expect(linkifyFileReferences(titled)).toBe(titled);
    const bracket = "[page](file:///home/me/proj/src/app/[id]/page.tsx)";
    expect(linkifyFileReferences(bracket)).toBe(bracket);
  });

  it("linkifies balanced bare file:/// URIs with route groups, spaces, and line/column", () => {
    expect(
      linkifyFileReferences("See file:///home/me/proj/src/app/(client)/page.tsx:42 now."),
    ).toBe(
      "See [page.tsx:42](file:///home/me/proj/src/app/(client)/page.tsx:42) now.",
    );
    expect(
      linkifyFileReferences("file:///home/me/my%20app/PR%20Doc/.ai-export/build_context.py:12:3"),
    ).toBe(
      "[build_context.py:12:3](file:///home/me/my%20app/PR%20Doc/.ai-export/build_context.py:12:3)",
    );
    expect(
      linkifyFileReferences("(see file:///home/me/proj/src/app/(client)/page.tsx)."),
    ).toBe(
      "(see [page.tsx](file:///home/me/proj/src/app/(client)/page.tsx)).",
    );
  });

  it("linkifies relative paren, bracket, leading-dot, and percent-encoded paths in prose", () => {
    const input = "Check src/app/(client)/page.tsx:42, .ai-export/build_context.py, and PR%20Doc/notes.md.";
    const out = linkifyFileReferences(input);
    expect(out).toContain(`[src/app/(client)/page.tsx:42](${FILE_LINK_SCHEME}://${encodeURIComponent("src/app/(client)/page.tsx:42")})`);
    expect(out).toContain(`[.ai-export/build_context.py](${FILE_LINK_SCHEME}://${encodeURIComponent(".ai-export/build_context.py")})`);
    expect(out).toContain(`[PR%20Doc/notes.md](${FILE_LINK_SCHEME}://${encodeURIComponent("PR%20Doc/notes.md")})`);
  });

  it("rejects version, duration, size, timestamp, and command-like tokens with path prefixes", () => {
    for (const token of [
      "logs/12.5s",
      "perf/12.5ms",
      "assets/3.5B",
      "styles/10.5px",
      "releases/26.14.0",
      "tool/1.2.3-rc.1",
      "trace/00:23:17.123Z",
      "logs/2026-12-28T00:23:17.123Z",
    ]) {
      expect(parseFileReference(token), token).toBeNull();
    }
    const prose = "Speed logs/12.5s, size assets/3.5B, at trace/00:23:17.123Z and releases/26.14.0.";
    expect(linkifyFileReferences(prose)).toBe(prose);
    // Real files with numeric-looking ancestors still link.
    expect(parseFileReference("logs/2026/report.md")).toMatchObject({ path: "logs/2026/report.md" });
    expect(parseFileReference("src/v1.2.3/config.ts")).toMatchObject({ path: "src/v1.2.3/config.ts" });
  });

  it("parses only single-token inline-code file references", () => {
    expect(parseInlineCodeFileReference("README.md")).toMatchObject({ path: "README.md", raw: "README.md" });
    expect(parseInlineCodeFileReference("src/app/(client)/page.tsx")).toMatchObject({
      path: "src/app/(client)/page.tsx",
    });
    expect(parseInlineCodeFileReference(".ai-export/build_context.py:12")).toMatchObject({
      path: ".ai-export/build_context.py",
      line: 12,
    });
    expect(parseInlineCodeFileReference("/abs/backup.tar.gz")).toMatchObject({
      path: "/abs/backup.tar.gz",
      absolutePath: "/abs/backup.tar.gz",
      insideProject: false,
    });
    expect(parseInlineCodeFileReference("/abs/backup.tar.gz")?.isDirectory).toBeUndefined();
    expect(
      parseInlineCodeFileReference("file:///home/hameed/projects/my%20app/notes.md#L4", root),
    ).toMatchObject({
      path: "notes.md",
      insideProject: true,
      line: 4,
    });
    expect(parseInlineCodeFileReference("PR%20Doc/notes.md")).toMatchObject({ path: "PR Doc/notes.md" });

    for (const nonFile of [
      "git status",
      "npm run build",
      "pnpm --filter @noodlecup/console test",
      "ls -la",
      "cat src/app.ts:1",
      "ls",
      "Makefile",
      "TODO",
      "v1.2.3",
      "12.5s",
      "3.5B",
      "../secrets.txt",
      "https://example.com/a.ts",
      "/etc/passwd",
      "/tmp/",
    ]) {
      expect(parseInlineCodeFileReference(nonFile), nonFile).toBeNull();
    }
  });

  it("preserves only custom local link schemes for ReactMarkdown urlTransform", () => {
    expect(shouldPreserveLinkHref("file:///home/me/proj/a.ts")).toBe(true);
    expect(shouldPreserveLinkHref(`${FILE_LINK_SCHEME}://src%2Fapp.ts%3A1`)).toBe(true);
    expect(shouldPreserveLinkHref("noodlecup-thread://thr_123")).toBe(true);
    expect(shouldPreserveLinkHref("https://example.com/a.ts")).toBe(false);
    expect(shouldPreserveLinkHref("javascript:alert(1)")).toBe(false);
    expect(shouldPreserveLinkHref("mailto:support")).toBe(false);
    expect(shouldPreserveLinkHref("#section")).toBe(false);
  });
});

describe("path normalization for FilesTab", () => {
  it("decodes percent escapes and normalizes separators once", () => {
    expect(normalizeProjectFilePath("PR%20Doc/notes.md")).toBe("PR Doc/notes.md");
    expect(normalizeProjectFilePath("src\\app\\(client)\\page.tsx")).toBe("src/app/(client)/page.tsx");
    expect(normalizeProjectFilePath("./src/app.ts")).toBe("src/app.ts");
    expect(normalizeProjectFilePath("src//app.ts/")).toBe("src/app.ts");
    expect(normalizeProjectFilePath("%2520.md")).toBe("%20.md");
    expect(decodeFileRefPath("PR%20Doc//file.ts")).toBe("PR Doc/file.ts");
  });

  it("rejects absolute, drive, control, scheme, and traversal paths after decoding", () => {
    for (const unsafe of [
      "",
      "   ",
      "../secrets.txt",
      "src/%2e%2e/%2e%2e/etc/passwd",
      "src/./app.ts",
      "/etc/passwd",
      "%2Fetc%2Fpasswd",
      "C:%5CWindows%5Cwin.ini",
      "file:///home/me/proj/a.ts",
      "src/a%00.ts",
      "src/a%0A.ts",
    ]) {
      expect(normalizeProjectFilePath(unsafe), unsafe).toBeNull();
    }
  });
});