import { describe, expect, it } from "vitest";
import {
  formatDiffAnnotationsPrompt,
  formatReviewDiffPrompt,
  parseHunkLines,
} from "./diffAnnotations.js";

describe("diffAnnotations", () => {
  it("computes accurate old/new line numbers from unified diff hunks", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -10,3 +20,4 @@",
      " const keep = 1;",
      "-const oldVal = 2;",
      "+const newVal = 2;",
      "+const added = 3;",
      " export { keep };",
    ].join("\n");
    const parsed = parseHunkLines(patch);
    const hunk = parsed.find((l) => l.kind === "hunk");
    expect(hunk?.annotatable).toBe(false);

    const ctx = parsed.find((l) => l.raw === " const keep = 1;");
    expect(ctx).toMatchObject({ oldLine: 10, newLine: 20, annotatable: true });

    const del = parsed.find((l) => l.raw === "-const oldVal = 2;");
    expect(del).toMatchObject({ oldLine: 11, newLine: null, kind: "del", annotatable: true });

    const add1 = parsed.find((l) => l.raw === "+const newVal = 2;");
    expect(add1).toMatchObject({ oldLine: null, newLine: 21, kind: "add", annotatable: true });

    const add2 = parsed.find((l) => l.raw === "+const added = 3;");
    expect(add2).toMatchObject({ oldLine: null, newLine: 22, kind: "add", annotatable: true });

    const tail = parsed.find((l) => l.raw === " export { keep };");
    expect(tail).toMatchObject({ oldLine: 12, newLine: 23, annotatable: true });
  });

  it("formats batched comments and read-only multi-model review prompt", () => {
    expect(formatDiffAnnotationsPrompt([])).toBe("");
    const text = formatDiffAnnotationsPrompt([
      { id: "1", path: "src/app.ts", line: 21, side: "new", text: "Guard against null" },
      { id: "2", path: "src/app.ts", line: 11, side: "old", text: "Keep fallback" },
    ]);
    expect(text).toContain("`src/app.ts:21` (new): Guard against null");
    expect(text).toContain("`src/app.ts:11` (old): Keep fallback");

    const review = formatReviewDiffPrompt({
      isGitRepo: true,
      branch: "feat/x",
      totalAdditions: 1,
      totalDeletions: 0,
      truncated: false,
      files: [{ path: "a.ts", status: "modified", staged: false, additions: 1, deletions: 0, patch: "+const x = 1;" }],
    });
    expect(review).toContain("read-only code review");
    expect(review).toContain("Do NOT edit files");
    expect(review).toContain("```diff\n+const x = 1;\n```");
  });
});
