import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  PROJECT_FILES_MAX_INDEXED,
  collectProjectFiles,
  listProjectFiles,
} from "./project-files.js";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "nc-pfiles-"));
  dirs.push(d);
  return d;
}
function put(root: string, rel: string, content = "x"): void {
  const full = join(root, rel);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("collectProjectFiles", () => {
  it("walks deterministically, sorts relative paths, and skips ignored dirs/symlinks", () => {
    const root = tempDir();
    put(root, "src/b.ts");
    put(root, "src/a.ts");
    put(root, "README.md");
    put(root, "docs/guide.md");
    for (const skip of [".git", "node_modules", "dist", "release", ".next"]) {
      put(root, `${skip}/ignored.txt`);
    }
    const outside = tempDir();
    put(outside, "secret.txt");
    symlinkSync(outside, join(root, "linked-dir"));
    symlinkSync(join(outside, "secret.txt"), join(root, "linked.txt"));
    mkdirSync(join(root, "empty"), { recursive: true });

    const res = collectProjectFiles(root);
    expect(res).toEqual({
      files: ["docs/guide.md", "README.md", "src/a.ts", "src/b.ts"],
      truncated: false,
    });
    expect(collectProjectFiles("")).toEqual({ files: [], truncated: false });
    expect(collectProjectFiles(join(root, "missing"))).toEqual({ files: [], truncated: false });
  });

  it("caps indexed files and reports truncation honestly", () => {
    const root = tempDir();
    for (let i = 0; i < 6; i++) put(root, `f${i}.txt`);
    const capped = collectProjectFiles(root, { maxFiles: 3 });
    expect(capped.files).toHaveLength(3);
    expect(capped.truncated).toBe(true);
    expect(PROJECT_FILES_MAX_INDEXED).toBe(2000);
    // maxFiles is clamped to the global 2000 cap.
    expect(collectProjectFiles(root, { maxFiles: 10_000 }).files).toEqual([
      "f0.txt", "f1.txt", "f2.txt", "f3.txt", "f4.txt", "f5.txt",
    ]);
  });
});

describe("listProjectFiles", () => {
  it("matches case-insensitive substrings, then falls back to fuzzy subsequence", () => {
    const root = tempDir();
    put(root, "src/components/Header.tsx");
    put(root, "src/lib/helpers.ts");
    put(root, "tests/header.test.ts");
    put(root, "README.md");

    expect(listProjectFiles(root, { q: "HEADER" })).toEqual({
      files: ["src/components/Header.tsx", "tests/header.test.ts"],
      truncated: false,
    });
    // No substring hit: in-order fuzzy subsequence across the path.
    expect(listProjectFiles(root, { q: "srchdr" }).files).toEqual(["src/components/Header.tsx"]);
    // No match at all yields empty, not an error.
    expect(listProjectFiles(root, { q: "zzzzz" })).toEqual({ files: [], truncated: false });
    expect(listProjectFiles(root).files).toHaveLength(4);
    expect(listProjectFiles(root, { q: "   " }).files).toHaveLength(4);
  });

  it("applies limit and marks truncated when the result set is cut", () => {
    const root = tempDir();
    for (let i = 0; i < 5; i++) put(root, `file-${i}.txt`);
    const limited = listProjectFiles(root, { limit: 2 });
    expect(limited.files).toEqual(["file-0.txt", "file-1.txt"]);
    expect(limited.truncated).toBe(true);
    const exact = listProjectFiles(root, { limit: 5 });
    expect(exact.files).toHaveLength(5);
    expect(exact.truncated).toBe(false);
    // Non-positive / non-finite limits clamp to a safe bound.
    expect(listProjectFiles(root, { limit: 0 }).files).toHaveLength(1);
    expect(listProjectFiles(root, { limit: Number.NaN }).files).toHaveLength(5);
  });

  it("reports truncated when the directory walk itself hit the index cap", () => {
    const root = tempDir();
    // 2001 files exceeds the 2000 index cap.
    for (let i = 0; i < 2001; i++) {
      writeFileSync(join(root, `f-${String(i).padStart(4, "0")}.txt`), "x");
    }
    const res = listProjectFiles(root, { limit: 2000 });
    expect(res.files).toHaveLength(2000);
    expect(res.truncated).toBe(true);
  });
});
