import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";

export type TimelineItem =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string; streaming: boolean }
  | { kind: "thinking"; key: string; text: string; streaming: boolean }
  | { kind: "tool"; key: string; toolCallId: string; name: string; input?: string; output?: string; error?: string; done: boolean }
  | { kind: "permission"; key: string; requestId: string; title: string; description?: string; decision?: "allow" | "deny" }
  | { kind: "error"; key: string; message: string }
  | { kind: "compaction"; key: string; compactionId?: string; status: "started" | "in_progress" | "completed" | "failed" | "cancelled"; error?: string }
  | { kind: "handoff"; key: string; profileName: string };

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
    switch (e.type) {
      case "user_message":
        settleThinking();
        settleAssistant();
        items.push({ kind: "user", key: `s${r.seq}`, text: e.text });
        break;
      case "thinking":
        settleAssistant();
        if (currentThinking) {
          currentThinking.text += e.text;
        } else {
          currentThinking = { kind: "thinking", key: `s${r.seq}`, text: e.text, streaming: true };
          items.push(currentThinking);
        }
        break;
      case "assistant_delta":
        settleThinking();
        if (!currentAssistant) {
          currentAssistant = { kind: "assistant", key: `s${r.seq}`, text: "", streaming: true };
          items.push(currentAssistant);
        }
        currentAssistant.text += e.text;
        break;
      case "assistant_message":
        settleThinking();
        if (currentAssistant) {
          currentAssistant.text = e.text || currentAssistant.text;
          currentAssistant.streaming = false;
        } else {
          items.push({ kind: "assistant", key: `s${r.seq}`, text: e.text, streaming: false });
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
    loop.steps.push(item);
  }
  closeLoop();
  return out;
}
