import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseSkillFrontmatter, scanSkills } from "./skill-scanner.js";

const dirs: string[] = [];
function tempDir(prefix = "nc-skill-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
function writeSkill(root: string, tool: string, rel: string, body: string): string {
  const dir = join(root, tool, "skills", rel);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, body);
  return file;
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("parseSkillFrontmatter", () => {
  it("parses plain, quoted, block-scalar and CRLF frontmatter", () => {
    expect(parseSkillFrontmatter("---\nname: alpha\ndescription: Simple skill\n---\n# body")).toEqual({
      name: "alpha",
      description: "Simple skill",
    });
    expect(parseSkillFrontmatter('---\nname: "quoted: name"\ndescription: \'it\'\'s fine\'\n---\nbody')).toEqual({
      name: "quoted: name",
      description: "it's fine",
    });
    expect(parseSkillFrontmatter("---\nname: fold\ndescription: >\n  line one\n  line two\n---\n")).toEqual({
      name: "fold",
      description: "line one line two",
    });
    expect(parseSkillFrontmatter("---\r\nname: literal\r\ndescription: |\r\n  one\r\n  two\r\n---\r\n")).toEqual({
      name: "literal",
      description: "one\ntwo",
    });
    expect(parseSkillFrontmatter("\uFEFF---\n# comment\nname: bom\n---\n")).toEqual({ name: "bom" });
  });

  it("returns null when frontmatter is absent or unterminated", () => {
    expect(parseSkillFrontmatter("# no frontmatter")).toBeNull();
    expect(parseSkillFrontmatter("---\nname: broken\n")).toBeNull();
  });
});

describe("scanSkills", () => {
  it("scans project allowlisted roots + user home, skips missing/unreadable roots", () => {
    const project = tempDir();
    const home = tempDir("nc-skill-home-");
    const claude = writeSkill(project, ".claude", "alpha", "---\nname: alpha\ndescription: From claude\n---\n");
    const agents = writeSkill(project, ".agents", "nested/beta", "---\nname: beta\ndescription: Nested agents\n---\n");
    writeSkill(project, ".pi", "pi-skill", "---\nname: pi-skill\ndescription: Pi\n---\n");
    writeSkill(project, ".opencode", "open-skill", "---\nname: open-skill\ndescription: Open\n---\n");
    // Skipped: missing/invalid frontmatter, non-SKILL filenames.
    const invalidDir = join(project, ".claude", "skills", "invalid");
    mkdirSync(invalidDir, { recursive: true });
    writeFileSync(join(invalidDir, "SKILL.md"), "# no frontmatter\n");
    writeFileSync(join(invalidDir, "README.md"), "---\nname: readme\ndescription: nope\n---\n");
    // Unrelated roots are not scanned.
    writeSkill(project, "other", "ignored", "---\nname: ignored\ndescription: no\n---\n");
    const user = writeSkill(home, ".agents", "user-skill", "---\nname: user-skill\ndescription: User level\n---\n");

    const skills = scanSkills({ projectRoot: project, home });
    expect(skills.map((s) => s.name)).toEqual(["alpha", "beta", "open-skill", "pi-skill", "user-skill"]);
    const byName = Object.fromEntries(skills.map((s) => [s.name, s]));
    expect(byName.alpha).toMatchObject({ description: "From claude", path: claude, source: "project" });
    expect(byName.beta?.path).toBe(agents);
    expect(byName["user-skill"]).toMatchObject({ description: "User level", path: user, source: "user" });
  });

  it("blocks symlinked skill directories/files and escaped skill roots", () => {
    const project = tempDir();
    const home = tempDir("nc-skill-home-");
    const outside = tempDir("nc-skill-outside-");
    writeFileSync(join(outside, "SKILL.md"), "---\nname: escaped-file\ndescription: secret\n---\n");
    const outsideSkillDir = join(outside, "skill");
    mkdirSync(outsideSkillDir, { recursive: true });
    writeFileSync(join(outsideSkillDir, "SKILL.md"), "---\nname: escaped-dir\ndescription: secret\n---\n");

    // Symlink inside a real project skills root pointing outside.
    const realSkillDir = join(project, ".claude", "skills");
    mkdirSync(realSkillDir, { recursive: true });
    symlinkSync(outsideSkillDir, join(realSkillDir, "evil-dir"));
    symlinkSync(join(outside, "SKILL.md"), join(realSkillDir, "evil.md"));
    symlinkSync(join(outside, "SKILL.md"), join(outsideSkillDir, "linked-file"));
    // Valid sibling remains visible.
    writeSkill(project, ".claude", "safe", "---\nname: safe\ndescription: Safe\n---\n");

    const skills = scanSkills({ projectRoot: project, home });
    expect(skills.map((s) => s.name)).toEqual(["safe"]);

    // The entire root dir being a symlink to an outside directory is refused.
    const project2 = tempDir();
    const toolsDir = join(project2, ".claude");
    mkdirSync(toolsDir, { recursive: true });
    symlinkSync(outsideSkillDir, join(toolsDir, "skills"));
    expect(scanSkills({ projectRoot: project2, home }).map((s) => s.name)).toEqual([]);

    // User skill root symlinked outside home is refused.
    const home2 = tempDir("nc-skill-home2-");
    mkdirSync(join(home2, ".agents"), { recursive: true });
    symlinkSync(findSkillsRoot(outside), join(home2, ".agents", "skills"));
    expect(scanSkills({ projectRoot: null, home: home2 }).map((s) => s.name)).toEqual([]);
  });

  it("gracefully returns [] for missing roots and missing project", () => {
    const home = tempDir("nc-skill-empty-");
    expect(scanSkills({ projectRoot: "/nonexistent/nc-project-xyz", home })).toEqual([]);
    expect(scanSkills({ projectRoot: null, home })).toEqual([]);
  });

  it("discovers both built-in Noodlecup SKILL.md playbooks as source builtin", () => {
    const home = tempDir("nc-skill-builtin-");
    const browserSkills = fileURLToPath(new URL("../../../../packages/browser/skills", import.meta.url));
    const serverSkills = fileURLToPath(new URL("../../skills", import.meta.url));
    const skills = scanSkills({
      projectRoot: null,
      home,
      builtinRoots: [browserSkills, serverSkills],
    });
    expect(skills.map((s) => s.name).sort()).toEqual([
      "noodlecup-browser",
      "noodlecup-devtools",
      "noodlecup-orchestration",
    ]);
    for (const s of skills) {
      expect(s.source).toBe("builtin");
      expect(s.description.length).toBeGreaterThan(10);
    }
  });
});

function findSkillsRoot(outside: string): string {
  // Build a directory whose scan contains a valid skill (used as symlink target).
  const dir = join(outside, "rootskills");
  mkdirSync(join(dir, "s"), { recursive: true });
  writeFileSync(join(dir, "s", "SKILL.md"), "---\nname: escaped-root\ndescription: nope\n---\n");
  return dir;
}
