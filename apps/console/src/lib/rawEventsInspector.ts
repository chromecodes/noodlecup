import type { ThreadEventRecord } from "@noodlecup/domain";

/**
 * Pure helpers for the Timeline Raw / UI-processing testing toggle.
 * React-free, DOM-free (safe storage guards), data-driven (zero hardcoded
 * event type lists).
 */

export const TIMELINE_RAW_MODE_PREF_KEY = "noodlecup:timeline-raw-mode";

export interface RawEventTypeCount {
  type: string;
  count: number;
}

/** Pretty-print a `payloadJson` string; falls back to raw text if invalid JSON. */
export function formatRawPayload(payloadJson: string): { formatted: string; validJson: boolean } {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    return { formatted: JSON.stringify(parsed, null, 2), validJson: true };
  } catch {
    return { formatted: payloadJson, validJson: false };
  }
}

/** Dynamic per-type counts ordered by descending frequency then name. */
export function countRawEventTypes(records: readonly ThreadEventRecord[]): RawEventTypeCount[] {
  const counts = new Map<string, number>();
  for (const rec of records) {
    counts.set(rec.type, (counts.get(rec.type) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** Filter raw records by `"all"` or an exact event `type`. */
export function filterRawEvents(
  records: readonly ThreadEventRecord[],
  typeFilter: string,
): ThreadEventRecord[] {
  if (!typeFilter || typeFilter === "all") return [...records];
  return records.filter((rec) => rec.type === typeFilter);
}

/** Serialize records with parsed `payload` objects for copy-paste inspection. */
export function serializeRawEventsJson(records: readonly ThreadEventRecord[]): string {
  const expanded = records.map((rec) => {
    let payload: unknown = rec.payloadJson;
    try {
      payload = JSON.parse(rec.payloadJson);
    } catch {
      /* keep raw string honestly */
    }
    return {
      seq: rec.seq,
      id: rec.id,
      type: rec.type,
      actorId: rec.actorId,
      createdAt: rec.createdAt,
      payload,
    };
  });
  return JSON.stringify(expanded, null, 2);
}

export function readRawModePref(): boolean {
  try {
    return localStorage.getItem(TIMELINE_RAW_MODE_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeRawModePref(enabled: boolean): void {
  try {
    localStorage.setItem(TIMELINE_RAW_MODE_PREF_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
}

// ---- Pi-style linear transcript helpers ----

export interface PiTranscriptEntry {
  key: string;
  seq: number;
  endSeq: number;
  type: string;
  actorId: string;
  createdAt: number;
  payload: Record<string, unknown> | null;
  rawPayloadJson: string;
  /** Coalesced text for assistant_delta / thinking / message blocks. */
  text: string;
  /** How many underlying raw events merged into this entry (1 for normal events). */
  mergedCount: number;
}

function safeParseObject(json: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Turn persisted `ThreadEventRecord[]` into a clean chronological Pi-style
 * transcript: merges consecutive `assistant_delta` (or `thinking`) chunks so
 * streaming prose stays readable while keeping every tool call, tool result,
 * message, error, usage, and lifecycle event un-folded in exact order.
 */
export function coalescePiTranscript(records: readonly ThreadEventRecord[]): PiTranscriptEntry[] {
  const out: PiTranscriptEntry[] = [];
  for (const rec of records) {
    const payload = safeParseObject(rec.payloadJson);
    const chunkText = typeof payload?.text === "string" ? payload.text : "";
    const prev = out[out.length - 1];
    if (
      prev &&
      (rec.type === "assistant_delta" || rec.type === "thinking") &&
      prev.type === rec.type &&
      prev.actorId === rec.actorId
    ) {
      prev.text += chunkText;
      prev.endSeq = rec.seq;
      prev.mergedCount += 1;
      continue;
    }
    out.push({
      key: `${rec.id}:${rec.seq}`,
      seq: rec.seq,
      endSeq: rec.seq,
      type: rec.type,
      actorId: rec.actorId,
      createdAt: rec.createdAt,
      payload,
      rawPayloadJson: rec.payloadJson,
      text: chunkText || (typeof payload?.message === "string" ? payload.message : ""),
      mergedCount: 1,
    });
  }
  return out;
}

/** Concise terminal-style argument preview for a `tool_call` payload. */
export function formatPiToolArgs(input: unknown): string {
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input.replace(/\s+/g, " ").trim().slice(0, 140);
  if (typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const preferred = ["command", "cmd", "path", "filePath", "file_path", "url", "query", "pattern"];
    for (const k of preferred) {
      if (typeof obj[k] === "string" && obj[k].trim().length > 0) {
        return obj[k].replace(/\s+/g, " ").trim().slice(0, 140);
      }
    }
  }
  try {
    return JSON.stringify(input).slice(0, 140);
  } catch {
    return String(input).slice(0, 140);
  }
}

/** Honest single-line token/cost summary (omits unreported null fields). */
export function formatPiUsageLine(payload: Record<string, unknown> | null): string {
  if (!payload) return "usage";
  const parts: string[] = [];
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  const inp = num(payload.inputTokens);
  const out = num(payload.outputTokens);
  const reason = num(payload.reasoningTokens);
  const cacheR = num(payload.cacheReadTokens);
  const cost = num(payload.costUsd);
  if (inp !== null) parts.push(`in ${inp.toLocaleString()}`);
  if (out !== null) parts.push(`out ${out.toLocaleString()}`);
  if (reason !== null && reason > 0) parts.push(`think ${reason.toLocaleString()}`);
  if (cacheR !== null && cacheR > 0) parts.push(`cache ${cacheR.toLocaleString()}`);
  if (cost !== null) parts.push(`$${cost.toFixed(cost < 0.01 ? 4 : 3)}`);
  return parts.length > 0 ? parts.join(" · ") : "usage (no numeric fields)";
}

/** Preview a multi-line text output capped at `maxLines`. */
export function previewLines(text: string, maxLines = 18): { shown: string; hiddenLines: number } {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return { shown: text, hiddenLines: 0 };
  return {
    shown: lines.slice(0, maxLines).join("\n"),
    hiddenLines: lines.length - maxLines,
  };
}
