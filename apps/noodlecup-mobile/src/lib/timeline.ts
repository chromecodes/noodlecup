import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";

export type TimelineItem =
  | { kind: "user"; key: string; text: string; seq?: number; upToSeq?: number; at?: number }
  | { kind: "assistant"; key: string; text: string; streaming: boolean; seq?: number; upToSeq?: number; at?: number }
  | { kind: "thinking"; key: string; text: string; streaming: boolean; seq?: number; upToSeq?: number; at?: number }
  | { kind: "tool"; key: string; toolCallId: string; name: string; input?: string; output?: string; error?: string; done: boolean; seq?: number; upToSeq?: number; at?: number }
  | { kind: "permission"; key: string; requestId: string; title: string; description?: string; decision?: "allow" | "deny"; seq?: number; upToSeq?: number; at?: number }
  | { kind: "error"; key: string; message: string }
  | { kind: "compaction"; key: string; compactionId?: string; status: "started" | "in_progress" | "completed" | "failed" | "cancelled"; error?: string }
  | { kind: "handoff"; key: string; profileName: string }
  | { kind: "notice"; key: string; text: string; status: "idle" | "running" | "error"; seq?: number; at?: number }
  | { kind: "html_artifact"; key: string; artifactId: string; title: string; previewUrl: string; heightPx?: number | null; seq?: number; at?: number };

export type ProcessStep =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>
  | Extract<TimelineItem, { kind: "permission" }>;

export type DisplayTimelineItem =
  | Exclude<TimelineItem, { kind: "thinking" | "tool" }>
  | {
      kind: "process_loop";
      key: string;
      steps: ProcessStep[];
      streaming: boolean;
      thoughtCount: number;
      toolCount: number;
      errorCount: number;
      seq?: number;
      upToSeq?: number;
      startedAt?: number;
      endedAt?: number;
      durationMs?: number;
    };

export type ToolCategory = "read" | "list" | "search" | "command" | "edit" | "other";

export interface FormattedToolAction {
  verb: string;
  target: string;
  category: ToolCategory;
}

export interface ProcessPhase {
  key: string;
  kind: "explore" | "edit";
  summary: string;
  errorCount: number;
  streaming: boolean;
  steps: ProcessStep[];
}

function parsePayload(record: ThreadEventRecord): NormalizedEvent | null {
  try {
    const parsed: unknown = JSON.parse(record.payloadJson);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as NormalizedEvent)
      : null;
  } catch {
    return null;
  }
}

/**
 * Returns the thread-level fallback error banner text when the thread is in
 * `error` status with a `lastError` that is not already shown by an `error`
 * item in the currently loaded timeline slice (matching Console `Timeline.tsx`).
 */
export function getFallbackThreadError(
  thread: { status?: string | null; lastError?: string | null } | null | undefined,
  items: readonly TimelineItem[],
): string | null {
  if (!thread || thread.status !== "error") return null;
  const msg = typeof thread.lastError === "string" ? thread.lastError.trim() : "";
  if (!msg) return null;
  if (items.some((it) => it.kind === "error" && it.message.trim() === msg)) return null;
  return msg;
}

/**
 * Pure reducer that folds raw persisted `thread_events` into renderable
 * timeline items while preserving thinking/tool/assistant ordering.
 */
export function foldTimeline(records: readonly ThreadEventRecord[], isRunning: boolean): TimelineItem[] {
  const items: TimelineItem[] = [];
  let currentAssistant: Extract<TimelineItem, { kind: "assistant" }> | null = null;
  let currentThinking: Extract<TimelineItem, { kind: "thinking" }> | null = null;

  const settleThinking = () => {
    if (currentThinking) {
      currentThinking.streaming = false;
      currentThinking = null;
    }
  };
  const settleAssistant = () => {
    if (currentAssistant) {
      currentAssistant.streaming = false;
      currentAssistant = null;
    }
  };

  for (const r of records) {
    const e = parsePayload(r);
    if (!e) continue;
    if ((e as { type?: unknown }).type === "html_artifact") {
      settleThinking();
      settleAssistant();
      const artifact = e as unknown as {
        artifactId?: unknown;
        title?: unknown;
        previewUrl?: unknown;
        heightPx?: unknown;
      };
      if (typeof artifact.artifactId === "string" && artifact.artifactId.length > 0) {
        items.push({
          kind: "html_artifact",
          key: `s${r.seq}`,
          artifactId: artifact.artifactId,
          title: typeof artifact.title === "string" && artifact.title.trim() ? artifact.title : "HTML artifact",
          previewUrl: typeof artifact.previewUrl === "string" ? artifact.previewUrl : "",
          ...(typeof artifact.heightPx === "number" ? { heightPx: artifact.heightPx } : {}),
          seq: r.seq,
          at: r.createdAt,
        });
      }
      continue;
    }
    switch (e.type) {
      case "user_message":
        settleThinking();
        settleAssistant();
        items.push({ kind: "user", key: `s${r.seq}`, text: e.text, seq: r.seq, upToSeq: r.seq, at: r.createdAt });
        break;
      case "thinking":
        settleAssistant();
        if (currentThinking) {
          currentThinking.text += e.text;
          currentThinking.upToSeq = r.seq;
        } else {
          currentThinking = { kind: "thinking", key: `s${r.seq}`, text: e.text, streaming: true, seq: r.seq, upToSeq: r.seq, at: r.createdAt };
          items.push(currentThinking);
        }
        break;
      case "assistant_delta":
        settleThinking();
        if (!currentAssistant) {
          currentAssistant = { kind: "assistant", key: `s${r.seq}`, text: "", streaming: true, seq: r.seq, upToSeq: r.seq, at: r.createdAt };
          items.push(currentAssistant);
        }
        currentAssistant.text += e.text;
        currentAssistant.upToSeq = r.seq;
        break;
      case "assistant_message":
        settleThinking();
        if (currentAssistant) {
          currentAssistant.text = e.text || currentAssistant.text;
          currentAssistant.streaming = false;
          currentAssistant.upToSeq = r.seq;
        } else {
          items.push({ kind: "assistant", key: `s${r.seq}`, text: e.text, streaming: false, seq: r.seq, upToSeq: r.seq, at: r.createdAt });
        }
        currentAssistant = null;
        break;
      case "tool_call":
        settleThinking();
        settleAssistant();
        items.push({
          kind: "tool",
          key: `s${r.seq}`,
          toolCallId: e.toolCallId,
          name: e.name,
          ...(e.input !== undefined ? { input: JSON.stringify(e.input, null, 2) } : {}),
          seq: r.seq,
          upToSeq: r.seq,
          at: r.createdAt,
          done: false,
        });
        break;
      case "tool_result": {
        settleThinking();
        settleAssistant();
        const existing = [...items]
          .reverse()
          .find((i): i is Extract<TimelineItem, { kind: "tool" }> => i.kind === "tool" && i.toolCallId === e.toolCallId);
        if (existing) {
          existing.done = true;
          if (e.output !== undefined) existing.output = e.output;
          if (e.error) existing.error = e.error;
        } else {
          items.push({
            kind: "tool",
            key: `s${r.seq}`,
            toolCallId: e.toolCallId,
            name: e.name ?? "tool",
            ...(e.output !== undefined ? { output: e.output } : {}),
            ...(e.error ? { error: e.error } : {}),
            seq: r.seq,
            upToSeq: r.seq,
            at: r.createdAt,
            done: true,
          });
        }
        break;
      }
      case "permission_request":
        settleThinking();
        settleAssistant();
        items.push({
          kind: "permission",
          key: `s${r.seq}`,
          requestId: e.requestId,
          title: e.title ?? "Permission requested",
          ...(e.description ? { description: e.description } : {}),
          seq: r.seq,
          upToSeq: r.seq,
          at: r.createdAt,
        });
        break;
      case "permission_response": {
        settleThinking();
        const existing = [...items]
          .reverse()
          .find((i): i is Extract<TimelineItem, { kind: "permission" }> => i.kind === "permission" && i.requestId === e.requestId);
        if (existing) existing.decision = e.decision;
        break;
      }
      case "error":
        settleThinking();
        settleAssistant();
        items.push({ kind: "error", key: `s${r.seq}`, message: e.message });
        break;
      case "compaction": {
        settleThinking();
        settleAssistant();
        let existing: Extract<TimelineItem, { kind: "compaction" }> | undefined;
        if (e.compactionId) {
          existing = [...items]
            .reverse()
            .find((i): i is Extract<TimelineItem, { kind: "compaction" }> =>
              i.kind === "compaction" && i.compactionId === e.compactionId);
        }
        if (!existing) {
          existing = [...items]
            .reverse()
            .find((i): i is Extract<TimelineItem, { kind: "compaction" }> =>
              i.kind === "compaction" && (i.status === "started" || i.status === "in_progress"));
        }
        if (existing) {
          existing.status = e.status;
          if (e.error) existing.error = e.error;
        } else {
          items.push({
            kind: "compaction",
            key: `s${r.seq}`,
            ...(e.compactionId ? { compactionId: e.compactionId } : {}),
            status: e.status,
            ...(e.error ? { error: e.error } : {}),
          });
        }
        break;
      }
      case "handoff":
        settleThinking();
        settleAssistant();
        items.push({ kind: "handoff", key: `s${r.seq}`, profileName: e.profileName });
        break;
      case "status":
        if (e.status !== "running") {
          settleThinking();
          settleAssistant();
        }
        if (typeof e.detail === "string" && e.detail.trim().length > 0) {
          items.push({
            kind: "notice",
            key: `s${r.seq}`,
            text: e.detail.trim(),
            status: e.status,
            seq: r.seq,
            at: r.createdAt,
          });
        }
        break;
      case "context_usage":
        break;
    }
  }

  if (!isRunning) {
    settleThinking();
    settleAssistant();
  }
  return items;
}

/**
 * Group consecutive `thinking`, `tool`, and resolved `permission` items into
 * a collapsible `process_loop` block. Pending permissions stay top-level.
 */
export function groupTimelineForDisplay(items: TimelineItem[]): DisplayTimelineItem[] {
  const out: DisplayTimelineItem[] = [];
  let loop: Extract<DisplayTimelineItem, { kind: "process_loop" }> | null = null;

  const closeLoop = () => {
    if (loop) {
      out.push(loop);
      loop = null;
    }
  };

  for (const item of items) {
    const isLoopStep =
      item.kind === "thinking" ||
      item.kind === "tool" ||
      (item.kind === "permission" && item.decision !== undefined);
    if (!isLoopStep) {
      closeLoop();
      out.push(item);
      continue;
    }
    if (!loop) {
      loop = {
        kind: "process_loop",
        key: item.key,
        steps: [],
        streaming: false,
        thoughtCount: 0,
        toolCount: 0,
        errorCount: 0,
      };
    }
    if (item.kind === "thinking") {
      loop.thoughtCount += 1;
      if (item.streaming) loop.streaming = true;
    } else if (item.kind === "tool") {
      loop.toolCount += 1;
      if (!item.done) loop.streaming = true;
      if (item.error !== undefined) loop.errorCount += 1;
    }
    const stepSeq = "seq" in item ? item.seq : undefined;
    const stepAt = "at" in item ? item.at : undefined;
    if (loop.seq === undefined && stepSeq !== undefined) loop.seq = stepSeq;
    if (stepSeq !== undefined) loop.upToSeq = stepSeq;
    if (loop.startedAt === undefined && stepAt !== undefined) loop.startedAt = stepAt;
    if (stepAt !== undefined) loop.endedAt = stepAt;
    if (loop.startedAt !== undefined && loop.endedAt !== undefined) {
      loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    }
    loop.steps.push(item);
  }
  closeLoop();
  return out;
}

export function classifyTool(name: string): ToolCategory {
  const n = name.toLowerCase();
  if (/(read_file|^read$|view_file|^view$|cat$|open_file)/.test(n)) return "read";
  if (/(^list|list_dir|list_files|^ls$|^glob|^find_by_name)/.test(n)) return "list";
  if (/(grep|search|^rg$|find_in_files)/.test(n)) return "search";
  if (/(edit_file|^edit$|write_file|^write$|patch|replace|create_file|delete_file|remove_file|str_replace|apply_diff)/.test(n)) return "edit";
  if (/(bash|^sh$|run_command|^run$|exec|terminal|shell|command)/.test(n)) return "command";
  return "other";
}

function basenameOf(raw: string): string {
  const trimmed = raw.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return raw;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function truncateSingleLine(raw: string, maxLen = 80): string {
  const one = raw.replace(/\s+/g, " ").trim();
  if (one.length <= maxLen) return one;
  return `${one.slice(0, maxLen - 1)}…`;
}

function parseInputObject(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function pickString(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim().length > 0) return v;
  }
  return null;
}

export function formatToolAction(item: {
  name: string;
  input?: string;
  error?: string;
  done: boolean;
}): FormattedToolAction {
  const category = classifyTool(item.name);
  const obj = parseInputObject(item.input);

  const filePath = pickString(obj, ["path", "file_path", "Path", "target_file", "filePath", "TargetFile"]);
  const cmd = pickString(obj, ["command", "CommandLine", "cmd"]);
  const query = pickString(obj, ["query", "pattern", "regex", "Query", "Pattern"]);
  const dir = pickString(obj, ["dir", "directory", "DirectoryPath", "SearchPath", "cwd"]);

  switch (category) {
    case "read": {
      const target = filePath ? basenameOf(filePath) : item.input ? truncateSingleLine(item.input, 50) : "file";
      return { verb: "Read", target, category };
    }
    case "list": {
      const where = dir ? basenameOf(dir) : filePath ? basenameOf(filePath) : ".";
      return { verb: "Listed", target: `files in ${where}`, category };
    }
    case "search": {
      const q = query ? truncateSingleLine(query, 44) : "";
      const scope = dir ? basenameOf(dir) : filePath ? basenameOf(filePath) : "";
      const target = q && scope ? `${q} in ${scope}` : q || scope || item.name;
      return { verb: "Searched for", target, category };
    }
    case "command": {
      const target = cmd ? truncateSingleLine(cmd, 80) : item.input ? truncateSingleLine(item.input, 80) : item.name;
      return { verb: "Ran", target, category };
    }
    case "edit": {
      const verb = item.error ? "Failed to edit" : item.done ? "Edited" : "Editing";
      const target = filePath === null ? "null" : basenameOf(filePath);
      return { verb, target, category };
    }
    case "other": {
      const target = filePath
        ? basenameOf(filePath)
        : cmd
          ? truncateSingleLine(cmd, 60)
          : query
            ? truncateSingleLine(query, 60)
            : "";
      return { verb: item.name, target, category };
    }
  }
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function summarizePhase(steps: ProcessStep[]): string {
  let reads = 0;
  let lists = 0;
  let searches = 0;
  let commands = 0;
  let edits = 0;
  let others = 0;
  let thoughts = 0;
  let permissions = 0;

  for (const s of steps) {
    if (s.kind === "thinking") { thoughts += 1; continue; }
    if (s.kind === "permission") { permissions += 1; continue; }
    switch (classifyTool(s.name)) {
      case "read": reads += 1; break;
      case "list": lists += 1; break;
      case "search": searches += 1; break;
      case "command": commands += 1; break;
      case "edit": edits += 1; break;
      case "other": others += 1; break;
    }
  }

  const totalTools = reads + lists + searches + commands + edits + others;
  if (edits > 0 && reads === 0 && lists === 0 && searches === 0 && commands === 0 && others === 0) {
    return `Edited ${plural(edits, "file")}`;
  }

  const parts: string[] = [];
  if (reads > 0) parts.push(plural(reads, "file"));
  if (lists > 0) parts.push(plural(lists, "list"));
  if (searches > 0) parts.push(plural(searches, "search", "searches"));
  if (commands > 0) parts.push(`ran ${plural(commands, "command")}`);
  if (edits > 0) parts.push(`edited ${plural(edits, "file")}`);
  if (others > 0) parts.push(plural(others, "action"));

  if (parts.length > 0) {
    const first = parts[0]!;
    const lead = reads > 0 || lists > 0 || searches > 0
      ? `Explored ${first}`
      : first.charAt(0).toUpperCase() + first.slice(1);
    return [lead, ...parts.slice(1)].join(", ");
  }

  if (totalTools === 0 && permissions > 0 && thoughts === 0) {
    return plural(permissions, "approval");
  }
  return thoughts <= 1 ? "Thought" : plural(thoughts, "thought");
}

function stepPhaseKind(step: ProcessStep): "explore" | "edit" | "neutral" {
  if (step.kind === "tool") return classifyTool(step.name) === "edit" ? "edit" : "explore";
  return "neutral";
}

export function groupStepsIntoPhases(steps: ProcessStep[]): ProcessPhase[] {
  const phases: ProcessPhase[] = [];
  let current: ProcessStep[] = [];
  let currentKind: "explore" | "edit" | null = null;

  const flush = () => {
    if (current.length === 0) return;
    const errorCount = current.reduce(
      (n, s) => n + (s.kind === "tool" && s.error ? 1 : 0),
      0,
    );
    const streaming = current.some(
      (s) => (s.kind === "thinking" && s.streaming) || (s.kind === "tool" && !s.done),
    );
    phases.push({
      key: `phase-${current[0]!.key}`,
      kind: currentKind ?? "explore",
      summary: summarizePhase(current),
      errorCount,
      streaming,
      steps: current,
    });
    current = [];
    currentKind = null;
  };

  for (const step of steps) {
    const k = stepPhaseKind(step);
    if (k === "neutral") {
      current.push(step);
      continue;
    }
    if (currentKind === null) {
      currentKind = k;
      current.push(step);
      continue;
    }
    if (currentKind !== k) {
      flush();
      currentKind = k;
    }
    current.push(step);
  }
  flush();
  return phases;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return "<1s";
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin < 60) return remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

/**
 * Deduplicate persisted thread events by `seq` and sort ascending.
 * Existing entries with the same `seq` are replaced by incoming records so
 * confirmed server records overwrite optimistic placeholders cleanly.
 */
export function mergeThreadEvents(
  existing: readonly ThreadEventRecord[],
  incoming: readonly ThreadEventRecord[],
): ThreadEventRecord[] {
  if (incoming.length === 0) return existing as ThreadEventRecord[];
  const bySeq = new Map<number, ThreadEventRecord>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * Defensively convert an unwrapped relay event payload into a `ThreadEventRecord`.
 * Returns `null` when the payload lacks required `threadId`, `seq`, or `type`.
 */
export function relayEventToThreadEventRecord(ev: {
  kind: string;
  threadId?: string;
  seq?: number;
  payload: unknown;
}): ThreadEventRecord | null {
  if (!ev.payload || typeof ev.payload !== "object" || Array.isArray(ev.payload)) {
    return null;
  }
  const rec = ev.payload as Record<string, unknown>;
  const threadId = typeof rec.threadId === "string" ? rec.threadId : ev.threadId;
  const seq = typeof rec.seq === "number" ? rec.seq : ev.seq;
  if (!threadId || typeof seq !== "number" || !Number.isFinite(seq)) {
    return null;
  }
  if (typeof rec.payloadJson === "string") {
    return {
      id: typeof rec.id === "string" ? rec.id : `ev-${threadId}-${seq}`,
      threadId,
      seq,
      type: typeof rec.type === "string" ? rec.type : ev.kind,
      payloadJson: rec.payloadJson,
      createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
    } as ThreadEventRecord;
  }
  const evType = typeof rec.type === "string" ? rec.type : ev.kind;
  return {
    id: typeof rec.id === "string" ? rec.id : `ev-${threadId}-${seq}`,
    threadId,
    seq,
    type: evType,
    payloadJson: JSON.stringify(rec),
    createdAt: typeof rec.createdAt === "number" ? rec.createdAt : Date.now(),
  } as ThreadEventRecord;
}

/** Extract status from a status `ThreadEventRecord`, or `null` otherwise. */
export function extractThreadStatus(record: ThreadEventRecord): "idle" | "running" | "error" | null {
  const p = parsePayload(record);
  if (!p || p.type !== "status") return null;
  if (p.status === "idle" || p.status === "running" || p.status === "error") return p.status;
  return null;
}
