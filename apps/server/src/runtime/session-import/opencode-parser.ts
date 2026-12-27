import type { NormalizedEvent } from "@noodlecup/domain";
import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  capJsonStrings,
  readOpencodeSessionMessages,
  readOpencodeSessionTranscript,
  scanOpencodeSessions,
  truncateWithMarker,
  type ExternalOpencodeMessage,
  type ExternalOpencodeTranscript,
  type ExternalSessionMeta,
} from "@noodlecup/db";
import type { ImportedMessage, ParsedEvent, ParsedExternalSession } from "./types.js";

/**
 * OpenCode source adapter (blueprint §1.2 / §4). ALL SQLite access goes
 * through the read-only reader in `packages/db` (AGENTS.md Rule 2) — this
 * module only normalizes its results. The OpenCode DB is never opened for
 * writing here or anywhere else in this feature.
 */

/** Scan OpenCode sessions (newest first). Missing/mismatched DB → []. */
export function scanOpencode(dbPath: string, limit: number): ExternalSessionMeta[] {
  return scanOpencodeSessions(dbPath, { limit });
}

function safeJson(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseAnyJson(raw: string): unknown {
  if (!raw) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asObj(value: unknown): Record<string, unknown> {
  return isObj(value) ? value : {};
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function hasContent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isObj(value)) return Object.keys(value).length > 0;
  return true;
}

function valueToText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" ? encoded : String(value);
}

/** Remove inline base64/image payloads while preserving file descriptors. */
function stripInlineData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripInlineData);
  if (isObj(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (key === "data" || key === "base64") continue;
      out[key] = stripInlineData(val);
    }
    return out;
  }
  return value;
}

function messageTime(m: ExternalOpencodeMessage, data: Record<string, unknown>): number | null {
  const time = asObj(data.time);
  return (
    numOrNull(time.created) ??
    numOrNull(time.completed) ??
    numOrNull(time.updated) ??
    m.timeCreated ??
    null
  );
}

function formatErrorObject(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  if (!isObj(value)) return valueToText(value);
  const lines: string[] = [];
  if (typeof value.type === "string" && value.type) lines.push(`type: ${value.type}`);
  if (typeof value.message === "string" && value.message) lines.push(value.message);
  const extra: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    if (key === "type" || key === "message" || val === undefined) continue;
    extra[key] = val;
  }
  if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
  if (lines.length === 0) return valueToText(value);
  return lines.join("\n");
}

function capText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return truncateWithMarker(value, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
}

function extraFields(
  data: Record<string, unknown>,
  consumed: ReadonlySet<string>,
): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (consumed.has(key) || value === undefined) continue;
    if (!hasContent(value)) continue;
    extra[key] = value;
  }
  return extra;
}

type UsageEvent = Extract<NormalizedEvent, { type: "usage" }>;

function usageEventFromData(data: Record<string, unknown>): UsageEvent | null {
  const event: UsageEvent = { type: "usage" };
  let any = false;
  const tokens = asObj(data.tokens);
  const cache = asObj(tokens.cache);
  const add = (
    key: "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens",
    value: unknown,
  ): void => {
    const num = numOrNull(value);
    if (num !== null && num >= 0) {
      event[key] = num;
      any = true;
    }
  };
  add("inputTokens", tokens.input);
  add("outputTokens", tokens.output);
  add("reasoningTokens", tokens.reasoning);
  add("cacheReadTokens", cache.read);
  add("cacheWriteTokens", cache.write);
  const cost = numOrNull(data.cost);
  if (cost !== null && cost > 0) {
    event.costUsd = cost;
    any = true;
  }
  return any ? event : null;
}

function statusOfCompaction(raw: string): "started" | "in_progress" | "completed" | "failed" | "cancelled" {
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "cancelled" || raw === "canceled") return "cancelled";
  if (raw === "running" || raw === "started") return "started";
  if (raw === "in_progress" || raw === "in-progress") return "in_progress";
  return "completed";
}

function mapAssistantToolPart(
  m: ExternalOpencodeMessage,
  partData: Record<string, unknown>,
  partOrdinal: number,
  createdAt: number | null,
): ParsedEvent[] {
  const pd = partData;
  const state = asObj(pd.state);
  const callId =
    typeof pd.id === "string" && pd.id
      ? pd.id
      : typeof state.callId === "string" && state.callId
        ? state.callId
        : `tool_${m.id}_${partOrdinal}`;
  const name = typeof pd.name === "string" && pd.name ? pd.name : "tool";

  const input: Record<string, unknown> = {};
  if (state.input !== undefined) input.input = state.input;
  if (state.status !== undefined) input.status = state.status;
  if (state.metadata !== undefined) input.metadata = state.metadata;
  if (state.title !== undefined) input.title = state.title;
  for (const [key, value] of Object.entries(state)) {
    if (
      key === "content" ||
      key === "output" ||
      key === "error" ||
      key === "input" ||
      key === "status" ||
      key === "metadata" ||
      key === "title"
    ) {
      continue;
    }
    if (value !== undefined) input[key] = value;
  }
  for (const [key, value] of Object.entries(pd)) {
    if (key === "type" || key === "id" || key === "name" || key === "state") continue;
    if (value !== undefined) input[key] = value;
  }

  const content = state.content;
  const textParts: string[] = [];
  const descriptors: string[] = [];
  if (Array.isArray(content)) {
    for (const entry of content) {
      if (typeof entry === "string") {
        textParts.push(entry);
        continue;
      }
      if (!isObj(entry)) {
        if (entry !== null && entry !== undefined) descriptors.push(valueToText(entry));
        continue;
      }
      if (entry.type === "text" && typeof entry.text === "string") {
        textParts.push(entry.text);
        continue;
      }
      descriptors.push(`[${typeof entry.type === "string" ? entry.type : "content"}: ${JSON.stringify(stripInlineData(entry))}]`);
    }
  } else if (typeof content === "string") {
    textParts.push(content);
  } else if (content !== undefined && content !== null) {
    descriptors.push(valueToText(stripInlineData(content)));
  }
  let outputFromContent = textParts.join("\n");
  if (descriptors.length > 0) {
    outputFromContent = outputFromContent
      ? `${outputFromContent}\n${descriptors.join("\n")}`
      : descriptors.join("\n");
  }
  if (!outputFromContent && state.output !== undefined) {
    outputFromContent = valueToText(state.output);
  }

  const errorText = capText(formatErrorObject(state.error));
  const outputText = capText(outputFromContent.length > 0 ? outputFromContent : undefined);
  const isError = state.status === "error" || errorText !== undefined;

  const call: NormalizedEvent = {
    type: "tool_call",
    toolCallId: callId,
    name,
    input: capJsonStrings(input, MAX_IMPORTED_TOOL_OUTPUT_CHARS),
  };
  const result: NormalizedEvent = {
    type: "tool_result",
    toolCallId: callId,
    name,
    ...(outputText !== undefined ? { output: outputText } : {}),
    ...(errorText !== undefined ? { error: errorText } : {}),
    isError,
  };
  return [
    { event: call, createdAt },
    { event: result, createdAt },
  ];
}

function mapOpencodeMessage(m: ExternalOpencodeMessage): ParsedEvent[] {
  const data = safeJson(m.data);
  const createdAt = messageTime(m, data);
  const events: ParsedEvent[] = [];

  if (m.type === "user") {
    const text = typeof data.text === "string" ? data.text : "";
    const lines: string[] = [];
    if (text) lines.push(text);
    if (Array.isArray(data.files) && data.files.length > 0) {
      const files = data.files.map((file) => stripInlineData(file));
      lines.push(`files: ${JSON.stringify(files)}`);
    }
    const extra = extraFields(data, new Set(["time", "text", "files"]));
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    if (lines.length > 0) {
      events.push({ event: { type: "user_message", text: lines.join("\n") }, createdAt });
    }
    return events;
  }

  if (m.type === "assistant") {
    for (const part of m.parts) {
      const pd = safeJson(part.data);
      if (part.type === "reasoning") {
        let text = typeof pd.text === "string" ? pd.text : "";
        if (!text) {
          const rest: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(pd)) {
            if (k === "type" || k === "text" || k === "time") continue;
            if (v !== undefined) rest[k] = v;
          }
          if (Object.keys(rest).length > 0) text = JSON.stringify(rest);
        }
        if (text) events.push({ event: { type: "thinking", text }, createdAt });
        continue;
      }
      if (part.type === "text") {
        let text = typeof pd.text === "string" ? pd.text : "";
        const rest: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(pd)) {
          if (k === "type" || k === "text" || k === "time") continue;
          if (v !== undefined) rest[k] = v;
        }
        if (Object.keys(rest).length > 0) {
          text = text ? `${text}\npayload: ${JSON.stringify(rest)}` : JSON.stringify(rest);
        }
        if (text) events.push({ event: { type: "assistant_message", text }, createdAt });
        continue;
      }
      if (part.type === "tool") {
        events.push(...mapAssistantToolPart(m, pd, part.ordinal, createdAt));
        continue;
      }
      events.push({
        event: {
          type: "assistant_message",
          text: `[${part.type || "part"}: ${JSON.stringify(stripInlineData(pd))}]`,
        },
        createdAt,
      });
    }
    if (m.parts.length === 0) {
      if (typeof data.text === "string" && data.text) {
        events.push({ event: { type: "assistant_message", text: data.text }, createdAt });
      } else if (typeof data.content === "string" && data.content) {
        events.push({ event: { type: "assistant_message", text: data.content }, createdAt });
      }
    }
    const usage = usageEventFromData(data);
    if (usage) events.push({ event: usage, createdAt });
    return events;
  }

  if (m.type === "model-switched") {
    const model = asObj(data.model);
    const modelId =
      (typeof model.id === "string" && model.id) ||
      (typeof data.model === "string" && data.model) ||
      "model-switched";
    events.push({ event: { type: "handoff", profileName: modelId }, createdAt });
    return events;
  }

  if (m.type === "compaction") {
    const rawStatus = typeof data.status === "string" && data.status ? data.status : "completed";
    const status = statusOfCompaction(rawStatus);
    const reason = typeof data.reason === "string" ? data.reason : "";
    const errorBody = formatErrorObject(data.error);
    let errorText = errorBody;
    if (errorBody && reason) errorText = `${errorBody}\nreason: ${reason}`;
    else if (!errorBody && reason && status === "failed") errorText = `reason: ${reason}`;
    events.push({
      event: {
        type: "compaction",
        compactionId: m.id,
        status,
        ...(errorText !== undefined ? { error: capText(errorText)! } : {}),
      },
      createdAt,
    });
    const summary = typeof data.summary === "string" ? data.summary : "";
    const rest = extraFields(data, new Set(["time", "status", "summary"]));
    if (summary) {
      const lines = ["[Compaction summary]", summary];
      const metadata = { ...rest };
      if (Object.keys(metadata).length > 0) lines.push(`metadata: ${JSON.stringify(metadata)}`);
      events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
    } else if (Object.keys(rest).length > 0) {
      events.push({
        event: {
          type: "assistant_message",
          text: `[Compaction: ${status}]\n${JSON.stringify(rest)}`,
        },
        createdAt,
      });
    }
    const usage = usageEventFromData(data);
    if (usage) events.push({ event: usage, createdAt });
    return events;
  }

  if (m.type === "idle") {
    const outcome = typeof data.outcome === "string" ? data.outcome : "";
    const errorBody = formatErrorObject(data.error);
    if (outcome === "failed") {
      const lines = [errorBody ?? "Idle failed"];
      lines.push(`outcome: failed`);
      const extra = extraFields(data, new Set(["time", "outcome", "error"]));
      if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
      events.push({ event: { type: "error", message: lines.join("\n") }, createdAt });
    } else {
      events.push({ event: { type: "status", status: "idle" }, createdAt });
      if (outcome && outcome !== "succeeded") {
        const lines = [`[idle: ${outcome}]`];
        const extra = extraFields(data, new Set(["time", "outcome", "error"]));
        if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
        events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
      } else if (errorBody) {
        events.push({ event: { type: "error", message: errorBody }, createdAt });
      }
    }
    return events;
  }

  if (m.type === "synthetic" || m.type === "system") {
    const prefix = m.type === "synthetic" ? "[Synthetic]" : "[System]";
    const lines = [prefix];
    if (typeof data.text === "string" && data.text) lines.push(data.text);
    if (typeof data.description === "string" && data.description) {
      lines.push(`description: ${data.description}`);
    }
    if (data.metadata !== undefined) lines.push(`metadata: ${JSON.stringify(data.metadata)}`);
    const extra = extraFields(data, new Set(["time", "text", "description", "metadata"]));
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    if (lines.length === 1 && !data.description && data.metadata === undefined && Object.keys(extra).length === 0) {
      lines.push("(empty)");
    }
    events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
    return events;
  }

  // Unknown message types: preserve full data + ordered parts verbatim.
  const parts = m.parts.map((p) => ({
    ordinal: p.ordinal,
    type: p.type,
    data: parseAnyJson(p.data),
  }));
  events.push({
    event: {
      type: "assistant_message",
      text: `[OpenCode event: ${m.type}]\n${JSON.stringify({ data, parts })}`,
    },
    createdAt,
  });
  return events;
}

/** Lossless chronological event stream for one OpenCode transcript (blueprint §8.2). */
export function parseOpencodeTranscriptEvents(transcript: ExternalOpencodeTranscript): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  for (const message of transcript.messages) {
    events.push(...mapOpencodeMessage(message));
  }
  return events;
}

/**
 * Load one OpenCode session's turns and normalize them for import.
 * Session-level usage (cost/tokens) is attached to the LAST assistant turn
 * that lacks per-message usage, so aggregate numbers are never duplicated.
 */
export function loadOpencodeSession(dbPath: string, sessionId: string): ParsedExternalSession {
  const meta = scanOpencodeSessions(dbPath, { limit: 2000 }).find((s) => s.id === sessionId) ?? null;
  const turns = readOpencodeSessionMessages(dbPath, sessionId);
  const transcript = readOpencodeSessionTranscript(dbPath, sessionId);
  const messages: ImportedMessage[] = turns.map((t) => ({
    role: t.role,
    text: t.text,
    createdAt: t.createdAt,
    model: t.model,
    usage:
      t.inputTokens !== null || t.outputTokens !== null || t.costUsd !== null ||
      t.reasoningTokens !== null || t.cacheReadTokens !== null || t.cacheWriteTokens !== null
        ? {
            inputTokens: t.inputTokens,
            outputTokens: t.outputTokens,
            reasoningTokens: t.reasoningTokens,
            cacheReadTokens: t.cacheReadTokens,
            cacheWriteTokens: t.cacheWriteTokens,
            costUsd: t.costUsd,
          }
        : null,
    ...(t.tools.length > 0 ? { tools: t.tools.map((tool) => ({ id: tool.id, name: tool.name })) } : {}),
  }));
  return {
    id: sessionId,
    title: meta?.title ?? null,
    subtitle: meta?.directory ?? null,
    model: meta?.model ?? transcript.sessionModel ?? null,
    createdAt: meta?.createdAt ?? null,
    updatedAt: meta?.updatedAt ?? null,
    messages,
    events: parseOpencodeTranscriptEvents(transcript),
  };
}
