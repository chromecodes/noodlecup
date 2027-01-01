/**
 * Pure Brainstorm UI helpers (dual-surface blueprint §6). Zero React, zero
 * DOM — grouping, filtering, and formatting shared by the standalone module
 * nav and the thread-panel companion tab so both surfaces stay identical.
 */
import type {
  BrainstormBoardSummary,
  BrainstormCompileFormat,
  BrainstormDecisionStatus,
  BrainstormTaskStatus,
  BrainstormTemplateId,
} from "../api.js";

/** Starter templates (1-click quick-sketch creation, zero blank-canvas friction). */
export const BRAINSTORM_TEMPLATES: ReadonlyArray<{ id: BrainstormTemplateId; label: string; hint: string }> = [
  { id: "ui_shell", label: "UI Shell", hint: "App wireframe skeleton" },
  { id: "flowchart", label: "Flowchart", hint: "Decision flow" },
  { id: "sequence", label: "Sequence", hint: "Actor message flow" },
  { id: "blank", label: "Blank", hint: "Empty canvas" },
];

export const BRAINSTORM_COMPILE_FORMATS: ReadonlyArray<{ id: BrainstormCompileFormat; label: string }> = [
  { id: "ascii", label: "ASCII" },
  { id: "mermaid", label: "Mermaid" },
  { id: "semantic", label: "Semantic IR" },
];

/**
 * Default board title for a quick sketch opened from a thread. Inherits the
 * thread's title when non-empty (trimmed, capped gently for toolbar hygiene),
 * otherwise falls back to `<templateLabel> Sketch`.
 */
export function defaultBrainstormBoardTitle(
  threadTitle: string | null | undefined,
  templateLabel: string,
): string {
  const cleanThread = (threadTitle ?? "").trim();
  const cleanTemplate = templateLabel.trim() || "Quick";
  if (cleanThread.length > 0) {
    return `${cleanThread} — ${cleanTemplate}`;
  }
  return `${cleanTemplate} Sketch`;
}

/** Case-insensitive substring filter over board titles (`""` keeps everything). */
export function filterBoards<T extends { title: string }>(boards: readonly T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...boards];
  return boards.filter((b) => b.title.toLowerCase().includes(needle));
}

export interface PartitionedBrainstormBoards {
  /** Boards linked to the active thread (most recently updated first). */
  threadBoards: BrainstormBoardSummary[];
  /** Other project-level boards (standalone or linked to another thread; most recently updated first). */
  projectBoards: BrainstormBoardSummary[];
  /** Deduplicated union ordered with thread-linked boards first, then project sketches. */
  allBoards: BrainstormBoardSummary[];
}

/**
 * Merge and partition thread-linked and project-level boards without duplicates.
 * Thread-linked boards always come first; standalone and sibling-thread boards
 * in the same project follow, each sorted by `updatedAt` descending.
 */
export function partitionBrainstormBoards(
  threadBoardsInput: readonly BrainstormBoardSummary[],
  projectBoardsInput: readonly BrainstormBoardSummary[],
  threadId: string | null,
): PartitionedBrainstormBoards {
  const byId = new Map<string, BrainstormBoardSummary>();
  for (const b of projectBoardsInput) byId.set(b.id, b);
  for (const b of threadBoardsInput) byId.set(b.id, b);

  const threadBoards: BrainstormBoardSummary[] = [];
  const projectBoards: BrainstormBoardSummary[] = [];
  for (const b of byId.values()) {
    if (threadId !== null && b.threadId === threadId) {
      threadBoards.push(b);
    } else {
      projectBoards.push(b);
    }
  }
  const byUpdatedDesc = (a: BrainstormBoardSummary, b: BrainstormBoardSummary) => b.updatedAt - a.updatedAt;
  threadBoards.sort(byUpdatedDesc);
  projectBoards.sort(byUpdatedDesc);
  return {
    threadBoards,
    projectBoards,
    allBoards: [...threadBoards, ...projectBoards],
  };
}

export interface BrainstormBoardGroup {
  /** `null` = the "No project" group (always rendered last). */
  projectId: string | null;
  boards: BrainstormBoardSummary[];
}

/**
 * Group board summaries by project; groups follow `projectOrder` first
 * (unknown projects appended by first appearance), `projectId: null` last.
 * Within a group, most recently updated first.
 */
export function groupBoardsByProject(
  boards: readonly BrainstormBoardSummary[],
  projectOrder: readonly string[] = [],
): BrainstormBoardGroup[] {
  const order = new Map<string, number>();
  projectOrder.forEach((id, i) => order.set(id, i));
  const groups = new Map<string | null, BrainstormBoardSummary[]>();
  for (const board of boards) {
    const list = groups.get(board.projectId) ?? [];
    list.push(board);
    groups.set(board.projectId, list);
  }
  return [...groups.entries()]
    .map(([projectId, groupBoards]) => ({
      projectId,
      boards: [...groupBoards].sort((a, b) => b.updatedAt - a.updatedAt),
    }))
    .sort((a, b) => {
      if (a.projectId === null) return 1;
      if (b.projectId === null) return -1;
      const ai = order.get(a.projectId) ?? Number.MAX_SAFE_INTEGER;
      const bi = order.get(b.projectId) ?? Number.MAX_SAFE_INTEGER;
      return ai - bi || a.projectId.localeCompare(b.projectId);
    });
}

/**
 * Honest `~P50–P90 tok` estimate label. `null` (never fabricated) when no
 * range is known; a single bound renders as one number.
 */
export function formatTokenRange(p50: number | null, p90: number | null): string | null {
  const fmt = (n: number): string =>
    n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : String(Math.round(n));
  if (p50 === null && p90 === null) return null;
  if (p50 === null) return `~${fmt(p90!)} tok`;
  if (p90 === null) return `~${fmt(p50)} tok`;
  if (p50 === p90) return `~${fmt(p50)} tok`;
  return `~${fmt(p50)}–${fmt(p90)} tok`;
}

/** Badge variant for a decision lifecycle status. */
export function decisionStatusTone(status: BrainstormDecisionStatus): "muted" | "success" | "destructive" {
  if (status === "accepted") return "success";
  if (status === "rejected") return "destructive";
  return "muted";
}

/** Badge variant for a task execution status. */
export function taskStatusTone(status: BrainstormTaskStatus): "muted" | "accent" | "success" {
  if (status === "done") return "success";
  if (status === "scheduled") return "accent";
  return "muted";
}

const FENCE: Record<BrainstormCompileFormat, string> = {
  ascii: "text",
  mermaid: "mermaid",
  semantic: "json",
};

/**
 * Compiled sketch text injected into the thread composer — never raw
 * Excalidraw stroke/coordinate JSON (blueprint §1 invariant).
 */
export function compileSendText(
  boardTitle: string,
  format: BrainstormCompileFormat,
  content: string,
): string {
  return `**Brainstorm — ${boardTitle}** (${format})\n\n\`\`\`${FENCE[format]}\n${content}\n\`\`\``;
}

/** `YYYY-MM-DDTHH:mm` (datetime-local) → epoch ms; `null` when unparsable. */
export function datetimeLocalToEpochMs(value: string): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/** Epoch ms → `YYYY-MM-DDTHH:mm` in the local zone (datetime-local input). */
export function epochToDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
