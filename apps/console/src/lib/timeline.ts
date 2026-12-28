import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";
import type { HtmlArtifactEvent } from "./phaseT9Types.js";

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
  /** Phase T9.1 — sandboxed HTML artifact rendered by `HtmlArtifactCard`. */
  | { kind: "html_artifact"; key: string; artifactId: string; title: string; previewUrl: string; heightPx?: number | null; seq?: number; at?: number };

function parsePayload(record: ThreadEventRecord): NormalizedEvent | null {
  try { return JSON.parse(record.payloadJson) as NormalizedEvent; } catch { return null; }
}

/**
 * Pure reducer that folds raw persisted `thread_events` into renderable
 * timeline items while preserving thinking/tool/assistant ordering.
 */
export function foldTimeline(records: ThreadEventRecord[], isRunning: boolean): TimelineItem[] {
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
    // Phase T9.1: `html_artifact` is mirrored in `lib/phaseT9Types.ts` until
    // the backend schema lands in `packages/domain` (plan §1 rule 6) — read
    // it defensively through the mirror type instead of the domain union.
    if ((e as { type?: unknown }).type === "html_artifact") {
      settleThinking();
      settleAssistant();
      const artifact = e as unknown as HtmlArtifactEvent;
      if (typeof artifact.artifactId === "string" && artifact.artifactId.length > 0) {
        items.push({
          kind: "html_artifact",
          key: `s${r.seq}`,
          artifactId: artifact.artifactId,
          title: typeof artifact.title === "string" && artifact.title.trim() ? artifact.title : "HTML artifact",
          previewUrl: typeof artifact.previewUrl === "string" ? artifact.previewUrl : "",
          ...(artifact.heightPx !== undefined && artifact.heightPx !== null ? { heightPx: artifact.heightPx } : {}),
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
          seq: r.seq, upToSeq: r.seq, at: r.createdAt,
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
            seq: r.seq, upToSeq: r.seq, at: r.createdAt,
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
          seq: r.seq, upToSeq: r.seq, at: r.createdAt,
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
        // One calm lifecycle row: update the matching compactionId (or the
        // latest active row when the agent omits ids) instead of stacking rows.
        let existing: Extract<TimelineItem, { kind: "compaction" }> | undefined;
        if (e.compactionId) {
          existing = [...items]
            .reverse()
            .find((i): i is Extract<TimelineItem, { kind: "compaction" }> =>
              i.kind === "compaction" && i.compactionId === e.compactionId) as Extract<TimelineItem, { kind: "compaction" }> | undefined;
        }
        if (!existing) {
          existing = [...items]
            .reverse()
            .find((i): i is Extract<TimelineItem, { kind: "compaction" }> =>
              i.kind === "compaction" && (i.status === "started" || i.status === "in_progress")) as Extract<TimelineItem, { kind: "compaction" }> | undefined;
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
        // Context fill lives on thread_sessions / the context endpoint, never
        // as timeline rows.
        break;
    }
  }

  if (!isRunning) {
    settleThinking();
    settleAssistant();
  }
  return items;
}

// ---- Display grouping (blueprint §1) ----

export type ProcessStep =
  | Extract<TimelineItem, { kind: "thinking" }>
  | Extract<TimelineItem, { kind: "tool" }>
  | Extract<TimelineItem, { kind: "permission" }>; // ONLY when decision !== undefined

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

/**
 * Pure grouping pass over folded timeline items: consecutive `thinking`,
 * `tool`, and already-decided `permission` items fold into a single
 * `process_loop` block. Pending permissions and every other kind stay
 * top-level and break any open loop.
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
    if (loop.startedAt !== undefined && loop.endedAt !== undefined) loop.durationMs = Math.max(0, loop.endedAt - loop.startedAt);
    loop.steps.push(item);
  }
  closeLoop();
  return out;
}
