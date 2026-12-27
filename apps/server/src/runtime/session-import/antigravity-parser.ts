import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedEvent } from "@noodlecup/domain";
import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  capJsonStrings,
  truncateWithMarker,
} from "@noodlecup/db";
import type { ImportedMessage, ParsedEvent, ParsedExternalSession } from "./types.js";

/**
 * Antigravity transcript parser
 * (docs/session-import-blueprint.md §1.3). STRICTLY read-only.
 *
 * Scanned roots (allowlisted by the importer):
 *   ~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl
 *   ~/.t3/userdata/providers/antigravity/<provider>/antigravity-acp/brain/<uuid>/.system_generated/logs/transcript.jsonl
 *
 * Line shape: `{ step_index, source, type, status, created_at, content,
 * model?, input_tokens?, cache_read_tokens?, output_tokens? }`.
 * Unknown types and malformed lines are skipped honestly; `truncated_fields`
 * or missing content degrades to empty text, never a crash.
 */

const TRANSCRIPT_RELPATH = join(".system_generated", "logs", "transcript.jsonl");

interface AntigravityLine {
  type?: unknown;
  created_at?: unknown;
  content?: unknown;
  model?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_tokens?: unknown;
  status?: unknown;
  error?: unknown;
  error_code?: unknown;
  thinking?: unknown;
  tool_calls?: unknown;
  media?: unknown;
  tokens?: unknown;
  step_index?: unknown;
  source?: unknown;
  [key: string]: unknown;
}

function isoToMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Strip the `<USER_REQUEST>` wrapper and any `<ADDITIONAL_METADATA>` block. */
export function stripAntigravityWrapper(text: string): string {
  let out = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/g, "");
  const requestMatch = out.match(/<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|$)/);
  if (requestMatch) out = requestMatch[1] ?? "";
  return out.trim();
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function valueToText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" ? encoded : String(value);
}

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

function capText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return truncateWithMarker(value, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
}

function mediaDescriptors(media: unknown): string[] {
  if (!Array.isArray(media) || media.length === 0) return [];
  const descriptors = media.map((entry) => {
    if (!isObj(entry)) return entry;
    const out: Record<string, unknown> = {};
    if (entry.mime_type !== undefined) out.mime_type = entry.mime_type;
    if (entry.uri !== undefined) out.uri = entry.uri;
    return out;
  });
  return [`media: ${JSON.stringify(descriptors)}`];
}

type UsageEvent = Extract<NormalizedEvent, { type: "usage" }>;

function antigravityUsageEvent(obj: AntigravityLine): UsageEvent | null {
  const inputTokens = numOrNull(obj.input_tokens);
  const outputTokens = numOrNull(obj.output_tokens);
  const cacheReadTokens = numOrNull(obj.cache_read_tokens);
  const event: UsageEvent = { type: "usage" };
  let any = false;
  if (inputTokens !== null) {
    event.inputTokens = inputTokens;
    any = true;
  }
  if (outputTokens !== null) {
    event.outputTokens = outputTokens;
    any = true;
  }
  // Real cache_read_tokens passed through when present; no cost is recorded by Antigravity.
  if (cacheReadTokens !== null) {
    event.cacheReadTokens = cacheReadTokens;
    any = true;
  }
  return any ? event : null;
}

function statusIsError(status: unknown): boolean {
  return typeof status === "string" && (status.toUpperCase() === "ERROR" || status === "error");
}

function errorTextOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" && encoded.length > 0 ? encoded : undefined;
}

const TOOL_LIKE_TYPES = new Set([
  "GENERIC",
  "CODE_ACTION",
  "VIEW_FILE",
  "GREP_SEARCH",
  "LIST_DIRECTORY",
]);

function buildAntigravityErrorEvent(
  obj: AntigravityLine,
  type: string,
  createdAt: number | null,
): ParsedEvent {
  const lines: string[] = [];
  const errorText = errorTextOf(obj.error);
  if (errorText) lines.push(errorText);
  if (obj.error_code !== undefined && obj.error_code !== null && String(obj.error_code) !== "") {
    lines.push(`error_code: ${String(obj.error_code)}`);
  }
  if (typeof obj.content === "string" && obj.content) lines.push(obj.content);
  else if (obj.content !== undefined && obj.content !== null) lines.push(valueToText(obj.content));
  if (lines.length === 0) lines.push(`${type || "ERROR"} error`);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (
      key === "type" ||
      key === "error" ||
      key === "error_code" ||
      key === "content" ||
      key === "created_at" ||
      key === "status" ||
      key === "step_index" ||
      key === "source"
    ) {
      continue;
    }
    if (value === undefined) continue;
    extra[key] = stripInlineData(value);
  }
  if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
  return { event: { type: "error", message: lines.join("\n") }, createdAt };
}

function mapAntigravityLine(
  obj: AntigravityLine,
  lineIndex: number,
  createdAt: number | null,
): ParsedEvent[] {
  const type = typeof obj.type === "string" && obj.type ? obj.type : "";
  const events: ParsedEvent[] = [];

  if (type === "USER_INPUT") {
    const content = typeof obj.content === "string" ? obj.content : "";
    const text = stripAntigravityWrapper(content);
    const media = mediaDescriptors(obj.media);
    const lines: string[] = [];
    if (text) lines.push(text);
    lines.push(...media);
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (
        key === "type" ||
        key === "content" ||
        key === "media" ||
        key === "created_at" ||
        key === "step_index" ||
        key === "source" ||
        key === "status"
      ) {
        continue;
      }
      if (value === undefined) continue;
      extra[key] = stripInlineData(value);
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    if (text || media.length > 0 || Object.keys(extra).length > 0) {
      events.push({ event: { type: "user_message", text: lines.join("\n") }, createdAt });
    }
    if (statusIsError(obj.status) || errorTextOf(obj.error) !== undefined) {
      events.push(buildAntigravityErrorEvent(obj, type, createdAt));
    }
    return events;
  }

  if (type === "PLANNER_RESPONSE") {
    if (typeof obj.thinking === "string" && obj.thinking.length > 0) {
      events.push({ event: { type: "thinking", text: obj.thinking }, createdAt });
    }
    if (typeof obj.content === "string" && obj.content.length > 0) {
      events.push({ event: { type: "assistant_message", text: obj.content }, createdAt });
    } else if (obj.content !== undefined && obj.content !== null && typeof obj.content !== "string") {
      const content = valueToText(obj.content);
      if (content) events.push({ event: { type: "assistant_message", text: content }, createdAt });
    }
    const usage = antigravityUsageEvent(obj);
    if (usage) events.push({ event: usage, createdAt });
    if (Array.isArray(obj.tool_calls)) {
      obj.tool_calls.forEach((entry, callIndex) => {
        if (!isObj(entry)) return;
        const name = typeof entry.name === "string" && entry.name ? entry.name : "tool";
        const rest: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(entry)) {
          if (key === "name" || key === "args" || value === undefined) continue;
          rest[key] = value;
        }
        let input: unknown;
        if (entry.args !== undefined && Object.keys(rest).length > 0) {
          input = { args: entry.args, ...rest };
        } else if (entry.args !== undefined) {
          input = entry.args;
        } else if (Object.keys(rest).length > 0) {
          input = rest;
        }
        const step = typeof obj.step_index === "number" || typeof obj.step_index === "string"
          ? String(obj.step_index)
          : String(lineIndex);
        events.push({
          event: {
            type: "tool_call",
            toolCallId: `agy_plan_${step}_${callIndex}`,
            name,
            ...(input !== undefined ? { input: capJsonStrings(input, MAX_IMPORTED_TOOL_OUTPUT_CHARS) } : {}),
          },
          createdAt,
        });
      });
    }
    if (statusIsError(obj.status) || errorTextOf(obj.error) !== undefined) {
      events.push(buildAntigravityErrorEvent(obj, type, createdAt));
    }
    return events;
  }

  if (TOOL_LIKE_TYPES.has(type)) {
    const step = typeof obj.step_index === "number" || typeof obj.step_index === "string"
      ? String(obj.step_index)
      : String(lineIndex);
    const toolCallId = `agy_${type.toLowerCase()}_${step}_${lineIndex}`;
    const input: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (key === "content" || key === "error" || key === "thinking" || key === "tool_calls") continue;
      if (value === undefined) continue;
      input[key] = stripInlineData(value);
    }
    const outputRaw =
      typeof obj.content === "string"
        ? obj.content
        : obj.content !== undefined && obj.content !== null
          ? valueToText(obj.content)
          : undefined;
    const errorText = errorTextOf(obj.error);
    const exitCode =
      typeof obj.exit_code === "number" && obj.exit_code !== 0
        ? true
        : typeof obj.exit_code === "string" && obj.exit_code !== "" && obj.exit_code !== "0";
    const isError = statusIsError(obj.status) || exitCode || errorText !== undefined;
    const name = type.toLowerCase();
    events.push({
      event: {
        type: "tool_call",
        toolCallId,
        name,
        input: capJsonStrings(input, MAX_IMPORTED_TOOL_OUTPUT_CHARS),
      },
      createdAt,
    });
    events.push({
      event: {
        type: "tool_result",
        toolCallId,
        name,
        ...(outputRaw !== undefined && outputRaw.length > 0 ? { output: capText(outputRaw) } : {}),
        ...(errorText !== undefined ? { error: capText(errorText) } : {}),
        isError,
      },
      createdAt,
    });
    return events;
  }

  if (type === "ERROR_MESSAGE") {
    events.push(buildAntigravityErrorEvent(obj, type, createdAt));
    return events;
  }

  if (type === "SYSTEM_MESSAGE" || type === "EPHEMERAL_MESSAGE") {
    const prefix = `[${type}]`;
    const content = typeof obj.content === "string" ? obj.content : valueToText(obj.content);
    const lines = [prefix];
    if (content) lines.push(content);
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (
        key === "type" ||
        key === "content" ||
        key === "created_at" ||
        key === "status" ||
        key === "step_index" ||
        key === "source"
      ) {
        continue;
      }
      if (value === undefined) continue;
      extra[key] = stripInlineData(value);
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
    if (statusIsError(obj.status) || errorTextOf(obj.error) !== undefined) {
      events.push(buildAntigravityErrorEvent(obj, type, createdAt));
    }
    return events;
  }

  if (type === "CHECKPOINT") {
    const step = typeof obj.step_index === "number" || typeof obj.step_index === "string"
      ? String(obj.step_index)
      : String(lineIndex);
    const errorText = errorTextOf(obj.error);
    const status = statusIsError(obj.status) || errorText !== undefined ? "failed" : "completed";
    events.push({
      event: {
        type: "compaction",
        compactionId: `checkpoint_${step}_${lineIndex}`,
        status,
        ...(errorText !== undefined ? { error: capText(errorText)! } : {}),
      },
      createdAt,
    });
    const lines = ["[Checkpoint summary]"];
    if (typeof obj.content === "string" && obj.content) lines.push(obj.content);
    else if (obj.content !== undefined && obj.content !== null) lines.push(valueToText(obj.content));
    if (obj.tokens !== undefined) lines.push(`tokens: ${JSON.stringify(obj.tokens)}`);
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (
        key === "type" ||
        key === "content" ||
        key === "tokens" ||
        key === "created_at" ||
        key === "status" ||
        key === "step_index" ||
        key === "source" ||
        key === "error"
      ) {
        continue;
      }
      if (value === undefined) continue;
      extra[key] = stripInlineData(value);
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
    return events;
  }

  // CONVERSATION_HISTORY and unknown line types: preserve type + content + other fields.
  const label = type || "UNKNOWN";
  const lines = [`[${label}]`];
  const hasContent = obj.content !== undefined && obj.content !== null;
  const content = typeof obj.content === "string" ? obj.content : hasContent ? valueToText(obj.content) : "";
  if (content) lines.push(content);
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === "type" || key === "content" || value === undefined) continue;
    rest[key] = stripInlineData(value);
  }
  if (Object.keys(rest).length > 0) lines.push(`payload: ${JSON.stringify(rest)}`);
  if (statusIsError(obj.status) || errorTextOf(obj.error) !== undefined) {
    events.push(buildAntigravityErrorEvent(obj, label, createdAt));
  }
  events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt });
  return events;
}

/**
 * Parse one Antigravity `transcript.jsonl` (id = owning brain directory
 * name). Never throws.
 */
export function parseAntigravityTranscriptFile(filePath: string, sessionId: string): ParsedExternalSession {
  const result: ParsedExternalSession = {
    id: sessionId,
    title: null,
    subtitle: null,
    model: null,
    createdAt: null,
    updatedAt: null,
    messages: [],
  };
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf-8");
  } catch {
    return result;
  }
  const events: ParsedEvent[] = [];
  let lineIndex = 0;
  for (const line of raw.split("\n")) {
    lineIndex++;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let obj: AntigravityLine;
    try {
      obj = JSON.parse(trimmed) as AntigravityLine;
    } catch {
      continue; // honest skip of corrupted/truncated lines
    }
    const ts = isoToMs(obj.created_at);
    if (ts !== null) {
      if (result.createdAt === null) result.createdAt = ts;
      result.updatedAt = ts;
    }
    events.push(...mapAntigravityLine(obj, lineIndex, ts));
    const content = typeof obj.content === "string" ? obj.content : "";
    if (obj.type === "USER_INPUT") {
      const text = stripAntigravityWrapper(content);
      if (text.length === 0) continue;
      if (result.title === null) {
        // Titles stay tag-free even when the body keeps its XML markers.
        const title = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        result.title = title.length > 0 ? title.slice(0, 120) : text.slice(0, 120);
      }
      result.messages.push({ role: "user", text, createdAt: ts });
      continue;
    }
    if (obj.type === "PLANNER_RESPONSE") {
      const model = typeof obj.model === "string" && obj.model ? obj.model : null;
      if (model) result.model = model;
      const inputTokens = numOrNull(obj.input_tokens);
      const outputTokens = numOrNull(obj.output_tokens);
      const usage =
        inputTokens !== null || outputTokens !== null
          ? { inputTokens, outputTokens, costUsd: null } // Antigravity records no cost → honest null
          : null;
      result.messages.push({
        role: "assistant",
        text: content,
        createdAt: ts,
        model,
        ...(usage ? { usage } : {}),
      });
      continue;
    }
    // Unknown line types (tool steps, statuses, …) are skipped in legacy `messages`.
  }
  result.events = events;
  return result;
}

/**
 * Discover Antigravity transcript files under the given brain roots.
 * A brain dir counts when `<root>/<uuid>/.system_generated/logs/transcript.jsonl`
 * exists. Missing roots are an honest empty result, never a throw.
 */
export function discoverAntigravityTranscripts(
  brainDirs: readonly string[],
  opts: { limit?: number } = {},
): { files: Array<{ path: string; id: string; root: string }>; error: string | null } {
  const out: Array<{ path: string; id: string; root: string }> = [];
  let error: string | null = null;
  const limit = Math.max(1, opts.limit ?? 200);
  for (const brainDir of brainDirs) {
    let entries: string[];
    try {
      entries = readdirSync(brainDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") error = e instanceof Error ? e.message : String(e);
      continue;
    }
    for (const id of entries) {
      if (out.length >= limit) return { files: out, error };
      const path = join(brainDir, id, TRANSCRIPT_RELPATH);
      if (existsSync(path)) out.push({ path, id, root: brainDir });
    }
  }
  return { files: out, error };
}
