import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRepositories, openDb } from "@noodlecup/db";
import { ConflictRadar, parseMergeTreeConflicts } from "./conflict-radar.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-radar-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}
function makeRepo(): string {
  const dir = tempDir();
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.email", "test@test.local");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "shared.txt"), "line 1\nline 2\n");
  writeFileSync(join(dir, "clean.txt"), "ok\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "init");
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("parseMergeTreeConflicts", () => {
  it("extracts sorted conflicting paths on exit 1 and returns [] on exit 0", () => {
    expect(parseMergeTreeConflicts("deadbeef\n", 0)).toEqual([]);
    expect(
      parseMergeTreeConflicts("deadbeef\nsrc/b.ts\nsrc/a.ts\n\nAuto-merging src/b.ts\n", 1),
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("ConflictRadar", () => {
  it("detects overlapping edits across sibling worktree branches without mutating disk", async () => {
    const root = makeRepo();
    const wtA = join(tempDir("nc-wt-a-"), "a");
    const wtB = join(tempDir("nc-wt-b-"), "b");
    git(root, "worktree", "add", "-b", "branch-a", wtA, "HEAD");
    git(root, "worktree", "add", "-b", "branch-b", wtB, "HEAD");

    writeFileSync(join(wtA, "shared.txt"), "from A\nline 2\n");
    git(wtA, "add", "shared.txt");
    git(wtA, "commit", "--quiet", "-m", "A edit");

    writeFileSync(join(wtB, "shared.txt"), "from B\nline 2\n");
    git(wtB, "add", "shared.txt");
    git(wtB, "commit", "--quiet", "-m", "B edit");

    const db = openDb(":memory:");
    try {
      const repos = createRepositories(db);
      const project = repos.projects.create({ name: "P", rootPath: root });
      const radar = new ConflictRadar(repos, { debounceMs: 5 });

      const result = await radar.scan(project.id);
      const ab = result.pairs.find((p) => p.branchA === "branch-a" && p.branchB === "branch-b");
      expect(ab).toBeDefined();
      expect(ab?.files).toEqual(["shared.txt"]);

      // Neither main nor sibling working trees were mutated.
      expect(readFileSync(join(root, "shared.txt"), "utf8")).toBe("line 1\nline 2\n");
      expect(git(root, "status", "--porcelain")).toBe("");
      expect(git(wtA, "status", "--porcelain")).toBe("");
      expect(git(wtB, "status", "--porcelain")).toBe("");
    } finally {
      db.close();
    }
  });
});
