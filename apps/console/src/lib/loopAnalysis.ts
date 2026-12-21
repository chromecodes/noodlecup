import { classifyTool, formatToolAction } from "./processFormat.js";
import { formatDuration } from "./processFormat.js";
import { formatTokens } from "./format.js";
import type { ProcessStep } from "./timeline.js";

export interface LoopAnalysisInput {
  steps: ProcessStep[];
  assistantText?: string;
  /** Explicit elapsed ms; falls back to timestamps when present. */
  durationMs?: number | null;
  startedAt?: number | null;
  endedAt?: number | null;
}

export interface LoopErrorEntry {
  tool: string;
  target: string;
  error: string;
}

export interface TouchedFile {
  path: string;
  status: "read" | "edited" | "failed";
}

export interface LoopAnalysis {
  totalSteps: number;
  toolCalls: number;
  errorCount: number;
  durationMs: number | null;
  breakdown: { reads: number; lists: number; searches: number; commands: number; edits: number; thoughts: number; approvals: number; other: number };
  tokenComposition: { thinking: number; toolInputs: number; toolOutputs: number; assistantReply: number };
  estimatedTokens: number;
  filesTouched: TouchedFile[];
  errors: LoopErrorEntry[];
}

const estTokens = (text: string) => Math.ceil((text ?? "").length / 4);

function inputPath(input?: string): string | null {
  if (!input) return null;
  try {
    const obj = JSON.parse(input) as Record<string, unknown>;
    for (const k of ["path", "file_path", "Path", "target_file", "filePath", "TargetFile"]) {
      const v = obj[k];
      if (typeof v === "string" && v.trim()) return v;
    }
  } catch { /* not json */ }
  return null;
}

function truncate(raw: string, max = 200): string {
  const one = raw.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/**
 * Honest per-loop metrics computed purely from that loop's steps + reply.
 * Tokens are estimates (~4 chars/token, always shown with `~` by callers);
 * duration is null unless timestamps / an explicit duration exist.
 */
export function analyzeLoop(input: LoopAnalysisInput): LoopAnalysis {
  const breakdown = { reads: 0, lists: 0, searches: 0, commands: 0, edits: 0, thoughts: 0, approvals: 0, other: 0 };
  const tokenComposition = { thinking: 0, toolInputs: 0, toolOutputs: 0, assistantReply: estTokens(input.assistantText ?? "") };
  const files = new Map<string, TouchedFile>();
  const errors: LoopErrorEntry[] = [];
  let toolCalls = 0;

  for (const step of input.steps) {
    if (step.kind === "thinking") {
      breakdown.thoughts += 1;
      tokenComposition.thinking += estTokens(step.text);
      continue;
    }
    if (step.kind === "permission") {
      breakdown.approvals += 1;
      continue;
    }
    toolCalls += 1;
    const category = classifyTool(step.name);
    if (category === "read") breakdown.reads += 1;
    else if (category === "list") breakdown.lists += 1;
    else if (category === "search") breakdown.searches += 1;
    else if (category === "command") breakdown.commands += 1;
    else if (category === "edit") breakdown.edits += 1;
    else breakdown.other += 1;

    tokenComposition.toolInputs += estTokens(step.input ?? "");
    tokenComposition.toolOutputs += estTokens(step.output ?? step.error ?? "");

    const formatted = formatToolAction(step);
    const path = inputPath(step.input) ?? (category === "read" || category === "edit" ? formatted.target : null);
    if (path && (category === "read" || category === "edit")) {
      const status: TouchedFile["status"] = step.error ? "failed" : category === "edit" ? "edited" : "read";
      const prev = files.get(path);
      // failed beats read; edited beats read.
      const rank = (s: TouchedFile["status"]) => (s === "failed" ? 2 : s === "edited" ? 1 : 0);
      if (!prev || rank(status) > rank(prev.status)) files.set(path, { path, status });
    }
    if (step.error) {
      errors.push({ tool: step.name, target: formatted.target, error: truncate(step.error) });
    }
  }

  const durationMs =
    input.durationMs !== undefined && input.durationMs !== null
      ? input.durationMs
      : input.startedAt != null && input.endedAt != null
        ? Math.max(0, input.endedAt - input.startedAt)
        : null;

  const estimatedTokens = tokenComposition.thinking + tokenComposition.toolInputs + tokenComposition.toolOutputs + tokenComposition.assistantReply;
  return {
    totalSteps: input.steps.length,
    toolCalls,
    errorCount: errors.length,
    durationMs,
    breakdown,
    tokenComposition,
    estimatedTokens,
    filesTouched: [...files.values()],
    errors,
  };
}

export function formatLoopAnalysisMarkdown(a: LoopAnalysis): string {
  const lines: string[] = [
    "## Loop analysis",
    "",
    `- Steps: ${a.totalSteps}`,
    `- Tool calls: ${a.toolCalls}`,
    `- Errors: ${a.errorCount}`,
    `- Duration: ${a.durationMs !== null ? formatDuration(a.durationMs) : "—"}`,
    `- Estimated tokens: ~${formatTokens(a.estimatedTokens)}`,
    "",
    "### Step breakdown",
    "",
    `- Reads: ${a.breakdown.reads}`,
    `- Lists: ${a.breakdown.lists}`,
    `- Searches: ${a.breakdown.searches}`,
    `- Commands: ${a.breakdown.commands}`,
    `- Edits: ${a.breakdown.edits}`,
    `- Thoughts: ${a.breakdown.thoughts}`,
    `- Approvals: ${a.breakdown.approvals}`,
    `- Other: ${a.breakdown.other}`,
    "",
    "### Token composition (estimated)",
    "",
    `- Thinking: ~${formatTokens(a.tokenComposition.thinking)}`,
    `- Tool inputs: ~${formatTokens(a.tokenComposition.toolInputs)}`,
    `- Tool outputs: ~${formatTokens(a.tokenComposition.toolOutputs)}`,
    `- Assistant reply: ~${formatTokens(a.tokenComposition.assistantReply)}`,
  ];
  if (a.filesTouched.length > 0) {
    lines.push("", "### Files touched", "", ...a.filesTouched.map((f) => `- ${f.path} (${f.status})`));
  }
  if (a.errors.length > 0) {
    lines.push("", "### Errors", "", ...a.errors.map((e) => `- ${e.tool} ${e.target}: ${e.error}`));
  }
  return lines.join("\n");
}
