/**
 * Pure, React-free helpers for inline Git diff annotations and multi-model
 * read-only review prompts (Phase T2 blueprint §3.3–3.4).
 */
import type { ProjectGitDiff } from "@noodlecup/domain";

export type DiffSide = "old" | "new";

export interface DiffAnnotation {
  id: string;
  path: string;
  line: number;
  side: DiffSide;
  text: string;
}

export interface ParsedDiffLine {
  raw: string;
  kind: "meta" | "hunk" | "context" | "add" | "del";
  oldLine: number | null;
  newLine: number | null;
  annotatable: boolean;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Parses unified diff text into lines with accurate old/new line numbers. */
export function parseHunkLines(patch: string): ParsedDiffLine[] {
  if (!patch) return [];
  const rawLines = patch.split("\n");
  const out: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;
  let inHunk = false;

  for (const raw of rawLines) {
    const hunkMatch = HUNK_HEADER_RE.exec(raw);
    if (hunkMatch) {
      oldNum = Number(hunkMatch[1]);
      newNum = Number(hunkMatch[2]);
      inHunk = true;
      out.push({ raw, kind: "hunk", oldLine: null, newLine: null, annotatable: false });
      continue;
    }
    if (
      raw.startsWith("diff --git") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("\\ No newline")
    ) {
      out.push({ raw, kind: "meta", oldLine: null, newLine: null, annotatable: false });
      continue;
    }
    if (!inHunk) {
      out.push({ raw, kind: "meta", oldLine: null, newLine: null, annotatable: false });
      continue;
    }
    if (raw.startsWith("+")) {
      out.push({ raw, kind: "add", oldLine: null, newLine: newNum++, annotatable: true });
    } else if (raw.startsWith("-")) {
      out.push({ raw, kind: "del", oldLine: oldNum++, newLine: null, annotatable: true });
    } else {
      out.push({ raw, kind: "context", oldLine: oldNum++, newLine: newNum++, annotatable: true });
    }
  }
  return out;
}

/** Formats batched inline diff comments into one clean prompt block. */
export function formatDiffAnnotationsPrompt(annotations: readonly DiffAnnotation[]): string {
  const valid = annotations.filter((a) => a.text.trim().length > 0);
  if (valid.length === 0) return "";
  const lines = ["Please address these inline diff review comments:"];
  for (const a of valid) {
    const sideLabel = a.side === "old" ? "old" : "new";
    lines.push(`- \`${a.path}:${a.line}\` (${sideLabel}): ${a.text.trim()}`);
  }
  return lines.join("\n");
}

/**
 * Formats a strictly read-only multi-model diff review prompt (never instructs
 * the reviewer to auto-apply edits).
 */
export function formatReviewDiffPrompt(diff: ProjectGitDiff): string {
  const patch = diff.files
    .map((f) => f.patch)
    .filter((p) => p.trim().length > 0)
    .join("\n");
  const header = [
    "Perform a **read-only code review** of the current working-tree diff below.",
    "Do NOT edit files or apply patches. Report concrete findings with severity (high/medium/low), file, line, and a brief fix hint.",
  ];
  if (diff.branch) header.push(`Branch: \`${diff.branch}\``);
  if (diff.truncated) header.push("Note: server truncated large patches.");
  return `${header.join("\n")}\n\n\`\`\`diff\n${patch}\n\`\`\``;
}
