import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { SkillRecord } from "@noodlecup/domain";

/** Allowlisted project skill roots relative to the project root. */
export const PROJECT_SKILL_ROOTS = [
  ".agents",
  ".claude",
  ".pi",
  ".opencode",
] as const;

/** Parse simple YAML frontmatter (`name`, `description`, including `|`/`>` blocks). */
export function parseSkillFrontmatter(content: string): Record<string, string> | null {
  const text = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const lines = match[1]!.split(/\r?\n/);
  const out: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!;
    let value = kv[2]!.trim();
    if (value === "|" || value === ">" || value === "|-" || value === ">-" || value === "|+" || value === ">+") {
      const folded = value.startsWith(">");
      const block: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1]!;
        if (next.trim().length === 0) {
          block.push("");
          i++;
          continue;
        }
        if (!/^(?: {2}|\t)/.test(next)) break;
        block.push(next.replace(/^(?: {2}|\t)/, ""));
        i++;
      }
      value = folded
        ? block.join(" ").replace(/\s+/g, " ").trim()
        : block.join("\n").trim();
      out[key] = value;
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quote = value[0];
      value = value.slice(1, -1);
      if (quote === '"') value = value.replace(/\\"/g, '"').replace(/\\n/g, "\n").replace(/\\\\/g, "\\");
      else value = value.replace(/''/g, "'");
    }
    out[key] = value.trim();
  }
  return out;
}

function isInside(rootReal: string, candidateReal: string): boolean {
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep);
}

function scanRoot(
  rootDir: string,
  source: "builtin" | "project" | "user",
  seen: Set<string>,
  out: SkillRecord[],
  allowedBase: string | null,
): void {
  if (!allowedBase) return;
  let rootReal: string;
  try {
    const st = statSync(rootDir);
    if (!st.isDirectory()) return;
    rootReal = realpathSync(rootDir);
  } catch {
    return; // missing/unreadable root is skipped gracefully
  }
  // The root itself (e.g. `<project>/.claude/skills`) must resolve inside the
  // allowlisted project/home base — blocks a symlinked skills directory escape.
  if (!isInside(allowedBase, rootReal) && rootReal !== allowedBase) return;
  const visitedDirs = new Set<string>();
  const walk = (dir: string, dirReal: string): void => {
    if (visitedDirs.has(dirReal)) return;
    visitedDirs.add(dirReal);
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = join(dir, entry.name);
      let real: string;
      try {
        // Resolve every entry; anything escaping the allowlisted root is skipped.
        real = realpathSync(full);
      } catch {
        continue; // broken symlink/unreadable
      }
      if (!isInside(rootReal, real)) continue;
      let st;
      try {
        st = statSync(real);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full, real);
      } else if (st.isFile() && entry.name === "SKILL.md") {
        if (seen.has(real)) continue;
        let content: string;
        try {
          content = readFileSync(real, "utf8");
        } catch {
          continue;
        }
        const fm = parseSkillFrontmatter(content);
        if (!fm) continue;
        const name = (fm.name ?? "").trim();
        if (!name) continue;
        const description = (fm.description ?? "").trim();
        seen.add(real);
        out.push({ name, description, path: full, source });
      }
    }
  };
  walk(rootDir, rootReal);
}

/**
 * Scan allowlisted skill roots:
 * - Optional built-in roots (source "builtin")
 * - `<projectRoot>/{.agents,.claude,.pi,.opencode}/skills/**\/SKILL.md` (source "project")
 * - `~/.agents/skills/**\/SKILL.md` (source "user")
 * Read-only; symlink escapes and unreadable/missing dirs are skipped.
 */
export function scanSkills(
  opts: { projectRoot?: string | null; home?: string; builtinRoots?: string[] } = {},
): SkillRecord[] {
  const out: SkillRecord[] = [];
  const seen = new Set<string>();
  for (const builtinRoot of opts.builtinRoots ?? []) {
    let baseReal: string | null = null;
    try {
      baseReal = realpathSync(builtinRoot);
    } catch {
      continue;
    }
    scanRoot(builtinRoot, "builtin", seen, out, baseReal);
  }
  const home = opts.home ?? homedir();
  let homeReal: string | null = null;
  try {
    homeReal = realpathSync(home);
  } catch {
    homeReal = null;
  }
  const userRoot = resolve(home, ".agents", "skills");
  scanRoot(userRoot, "user", seen, out, homeReal);
  if (opts.projectRoot) {
    let projectReal: string | null = null;
    try {
      projectReal = realpathSync(opts.projectRoot);
    } catch {
      projectReal = null;
    }
    for (const tool of PROJECT_SKILL_ROOTS) {
      scanRoot(join(opts.projectRoot, tool, "skills"), "project", seen, out, projectReal);
    }
  }
  const order: Record<SkillRecord["source"], number> = { project: 0, builtin: 1, user: 2 };
  out.sort((a, b) => {
    if (a.source !== b.source) return order[a.source] - order[b.source];
    return a.name.localeCompare(b.name) || a.path.localeCompare(b.path);
  });
  return out;
}
