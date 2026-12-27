import type { NormalizedEvent } from "@noodlecup/domain";
import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  capJsonStrings,
  readT3ThreadChildrenTree,
  readT3ThreadMessages,
  readT3ThreadMeta,
  readT3ThreadTurnItems,
  scanT3Threads,
  truncateWithMarker,
  type ExternalChildRef,
  type ExternalT3MessageRow,
  type ExternalT3ThreadMeta,
  type ExternalT3TurnItemRow,
} from "@noodlecup/db";
import type { ImportedMessage, ImportedToolCall, ParsedEvent, ParsedExternalSession } from "./types.js";

/**
 * Pure parser + thin read-only loader for T3 Code (`~/.t3/userdata/statev2.sqlite`).
 * All SQLite access stays inside `packages/db/src/external-session-reader.ts`.
 *
 * Verified live payload shapes:
 * - messages: `payload_json.text` with `role` (`user` | `assistant`)
 * - turn items: `reasoning` (`text`), `command_execution` (`input`/`output`/`exitCode`),
 *   `dynamic_tool` (`toolName`/`input`/`output`), `file_change` (`fileName`/`operation`/`diffStr`)
 */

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

function isObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asObj(value: unknown): Record<string, unknown> {
  return isObj(value) ? value : {};
}

function parseTs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
  }
  return null;
}

function firstNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function parseTurnItem(item: ExternalT3TurnItemRow): { thinking?: string; tool?: ImportedToolCall } {
  const payload = safeJson(item.payloadJson);
  const type = typeof payload.type === "string" ? payload.type : item.itemType ?? "";
  const id = typeof payload.id === "string" && payload.id ? payload.id : item.id;
  if (type === "reasoning") {
    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    return text ? { thinking: text } : {};
  }
  if (type === "dynamic_tool") {
    const name = typeof payload.toolName === "string" && payload.toolName ? payload.toolName : "tool";
    const rawOutput =
      typeof payload.output === "string"
        ? payload.output
        : payload.output !== undefined
          ? JSON.stringify(payload.output)
          : undefined;
    const output =
      rawOutput !== undefined ? truncateWithMarker(rawOutput, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const isError = item.status === "failed" || item.status === "error";
    return {
      tool: { id, name, ...(output !== undefined ? { output } : {}), ...(isError ? { isError: true } : {}) },
    };
  }
  if (type === "command_execution") {
    const input = typeof payload.input === "string" ? payload.input : "command";
    const output =
      typeof payload.output === "string"
        ? truncateWithMarker(payload.output, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text
        : undefined;
    const isError = typeof payload.exitCode === "number" && payload.exitCode !== 0;
    return {
      tool: {
        id,
        name: `command: ${input.slice(0, 80)}`,
        ...(output !== undefined ? { output } : {}),
        ...(isError ? { isError: true } : {}),
      },
    };
  }
  if (type === "file_change") {
    const fileName = typeof payload.fileName === "string" ? payload.fileName : "";
    const op = typeof payload.operation === "string" ? payload.operation : "change";
    return {
      tool: { id, name: fileName ? `${op}: ${fileName}` : "file_change" },
    };
  }
  return {};
}

/** Pure normalizer: combine T3 Code messages + turn items into `ImportedMessage[]`. */
export function parseT3MessagesAndItems(
  messageRows: readonly ExternalT3MessageRow[],
  turnItems: readonly ExternalT3TurnItemRow[],
): ImportedMessage[] {
  const thinkingByRun = new Map<string, string[]>();
  const toolsByRun = new Map<string, ImportedToolCall[]>();
  for (const item of turnItems) {
    const runKey = item.runId ?? "__global__";
    const parsed = parseTurnItem(item);
    if (parsed.thinking) {
      const list = thinkingByRun.get(runKey) ?? [];
      list.push(parsed.thinking);
      thinkingByRun.set(runKey, list);
    }
    if (parsed.tool) {
      const list = toolsByRun.get(runKey) ?? [];
      list.push(parsed.tool);
      toolsByRun.set(runKey, list);
    }
  }

  const messages: ImportedMessage[] = [];
  const attachedRuns = new Set<string>();
  for (const row of messageRows) {
    if (row.role !== "user" && row.role !== "assistant") continue;
    const payload = safeJson(row.payloadJson);
    const text = typeof payload.text === "string" ? payload.text : "";
    const runId = typeof payload.runId === "string" ? payload.runId : null;
    if (row.role === "user") {
      if (text.trim()) {
        messages.push({ role: "user", text, createdAt: row.createdAt, usage: null });
      }
      continue;
    }
    // Attach run-scoped reasoning/tools once to the first assistant message of that run.
    let thinking: string | undefined;
    let tools: ImportedToolCall[] | undefined;
    if (runId && !attachedRuns.has(runId)) {
      attachedRuns.add(runId);
      const tList = thinkingByRun.get(runId);
      const toolList = toolsByRun.get(runId);
      if (tList && tList.length > 0) thinking = tList.join("\n");
      if (toolList && toolList.length > 0) tools = toolList;
    }
    if (!text.trim() && !thinking && (!tools || tools.length === 0)) continue;
    messages.push({
      role: "assistant",
      text,
      ...(thinking ? { thinking } : {}),
      ...(tools ? { tools } : {}),
      createdAt: row.createdAt,
      usage: null,
    });
  }

  return messages;
}

// ============================================================================
// Lossless chronological event stream (blueprint §8)
// ============================================================================

/** Structural T3 payload envelope keys not meaningful as tool input fields. */
const T3_ENVELOPE_KEYS = new Set([
  "id",
  "threadId",
  "runId",
  "nodeId",
  "providerThreadId",
  "providerTurnId",
  "nativeItemRef",
  "ordinal",
  "startedAt",
  "completedAt",
  "updatedAt",
  "type",
  "messageId",
  "streaming",
  "createdBy",
  "creationSource",
  "inputIntent",
]);

const MESSAGE_DESCRIPTOR_KEYS = new Set([
  "text",
  "senderThreadId",
  "modelSwitch",
  "freshContext",
  "attachments",
  "context",
  "phase",
  "mediaSizes",
  "title",
  "role",
]);

function capOutput(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  return truncateWithMarker(raw, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text;
}

function stringifyOutput(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" ? encoded : String(value);
}

function errorTextOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" && encoded.length > 0 ? encoded : undefined;
}

function isFailedStatus(status: string | undefined): boolean {
  return status === "failed" || status === "error" || status === "cancelled" || status === "canceled";
}

interface T3ItemView {
  row: ExternalT3TurnItemRow;
  payload: Record<string, unknown>;
  id: string;
  type: string;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
}

function normalizeT3Item(row: ExternalT3TurnItemRow): T3ItemView {
  const payload = safeJson(row.payloadJson);
  const id = typeof payload.id === "string" && payload.id ? payload.id : row.id;
  const type =
    typeof payload.type === "string" && payload.type
      ? payload.type
      : typeof row.itemType === "string" && row.itemType
        ? row.itemType
        : "";
  const status =
    typeof payload.status === "string" && payload.status
      ? payload.status
      : typeof row.status === "string"
        ? row.status
        : "";
  const startedAt = firstNumber(
    row.startedAt,
    parseTs(payload.startedAt),
    parseTs(payload.updatedAt),
    parseTs(payload.completedAt),
  );
  const completedAt = firstNumber(
    row.completedAt,
    parseTs(payload.completedAt),
    parseTs(payload.updatedAt),
    startedAt,
  );
  return { row, payload, id, type, status, startedAt, completedAt };
}

function messageRefId(item: T3ItemView): string | null {
  if (typeof item.payload.messageId === "string" && item.payload.messageId) return item.payload.messageId;
  const prefix = "turn-item:message:";
  if (item.id.startsWith(prefix)) {
    const encoded = item.id.slice(prefix.length);
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }
  return null;
}

/**
 * Strip T3 envelope keys from a turn-item payload, keeping status/title/specific
 * fields and any non-null `parentItemId`. Extra `omit` keys move to the result.
 */
function toolInputOf(
  item: T3ItemView,
  omit: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item.payload)) {
    if (T3_ENVELOPE_KEYS.has(key)) continue;
    if (omit.includes(key)) continue;
    if (key === "parentItemId") {
      if (value !== null && value !== undefined) out[key] = value;
      continue;
    }
    if (value !== undefined) out[key] = value;
  }
  if (out.status === undefined && item.status) out.status = item.status;
  return capJsonStrings(out, MAX_IMPORTED_TOOL_OUTPUT_CHARS);
}

function hasContent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (isObj(value)) return Object.keys(value).length > 0;
  return true;
}

function formatMessageBody(payload: Record<string, unknown>, fallbackText: string): string {
  const rawText = typeof payload.text === "string" ? payload.text : fallbackText;
  const lines: string[] = [];
  if (hasContent(payload.senderThreadId)) {
    lines.push(`senderThreadId: ${stringifyOutput(payload.senderThreadId) ?? ""}`);
  }
  if (hasContent(payload.modelSwitch)) {
    lines.push(`modelSwitch: ${JSON.stringify(payload.modelSwitch)}`);
  }
  if (payload.freshContext !== undefined && payload.freshContext !== null) {
    lines.push(`freshContext: ${String(payload.freshContext)}`);
  }
  if (hasContent(payload.context)) {
    lines.push(`context: ${JSON.stringify(payload.context)}`);
  }
  if (hasContent(payload.attachments)) {
    lines.push(`attachments: ${JSON.stringify(payload.attachments)}`);
  }
  if (hasContent(payload.phase)) {
    lines.push(`phase: ${stringifyOutput(payload.phase) ?? ""}`);
  }
  if (hasContent(payload.mediaSizes)) {
    lines.push(`mediaSizes: ${JSON.stringify(payload.mediaSizes)}`);
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue;
    if (T3_ENVELOPE_KEYS.has(key) || MESSAGE_DESCRIPTOR_KEYS.has(key)) continue;
    extra[key] = value;
  }
  if (Object.keys(extra).length > 0) {
    lines.push(`payload: ${JSON.stringify(extra)}`);
  }
  if (lines.length === 0) return rawText;
  return rawText ? `${rawText}\n${lines.join("\n")}` : lines.join("\n");
}

function toolPair(
  item: T3ItemView,
  spec: {
    name: string;
    input: Record<string, unknown>;
    output?: string;
    error?: string;
    isError?: boolean;
  },
): ParsedEvent[] {
  const callAt = item.startedAt ?? item.completedAt;
  const resultAt = item.completedAt ?? item.startedAt;
  const error = capOutput(spec.error);
  const output = capOutput(spec.output);
  const call: NormalizedEvent = {
    type: "tool_call",
    toolCallId: item.id,
    name: spec.name,
    input: spec.input,
  };
  const result: NormalizedEvent = {
    type: "tool_result",
    toolCallId: item.id,
    name: spec.name,
    ...(output !== undefined ? { output } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(spec.isError || error !== undefined ? { isError: true } : {}),
  };
  return [
    { event: call, createdAt: callAt },
    { event: result, createdAt: resultAt },
  ];
}

function emitToolLike(item: T3ItemView): ParsedEvent[] {
  const p = item.payload;
  const explicitError = errorTextOf(p.error) ?? errorTextOf(p.errorMessage);
  const failed = isFailedStatus(item.status) || isFailedStatus(typeof p.status === "string" ? p.status : undefined);

  if (item.type === "command_execution") {
    const cmd = typeof p.input === "string" ? p.input : typeof p.command === "string" ? p.command : "command";
    const exitError = typeof p.exitCode === "number" && p.exitCode !== 0;
    return toolPair(item, {
      name: `command: ${cmd.slice(0, 80)}`,
      input: toolInputOf(item, ["output", "error", "errorMessage"]),
      output: stringifyOutput(p.output),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: exitError || failed || explicitError !== undefined,
    });
  }
  if (item.type === "dynamic_tool") {
    const toolName =
      typeof p.toolName === "string" && p.toolName
        ? p.toolName
        : typeof p.name === "string" && p.name
          ? p.name
          : "tool";
    return toolPair(item, {
      name: toolName,
      input: toolInputOf(item, ["toolName", "output", "error", "errorMessage"]),
      output: stringifyOutput(p.output),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || p.isError === true || explicitError !== undefined,
    });
  }
  if (item.type === "file_change") {
    const fileName = typeof p.fileName === "string" ? p.fileName : "";
    const op = typeof p.operation === "string" ? p.operation : "change";
    return toolPair(item, {
      name: fileName ? `${op}: ${fileName}` : "file_change",
      input: toolInputOf(item, ["error", "errorMessage"]),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "file_search") {
    const pattern = typeof p.pattern === "string" ? p.pattern : "";
    return toolPair(item, {
      name: pattern ? `search: ${pattern.slice(0, 80)}` : "file_search",
      input: toolInputOf(item, ["results", "error", "errorMessage"]),
      output: stringifyOutput(p.results),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "subagent") {
    const title = typeof p.title === "string" && p.title ? p.title : typeof p.prompt === "string" ? p.prompt : "";
    return toolPair(item, {
      name: title ? `subagent: ${title.slice(0, 80)}` : "subagent",
      input: toolInputOf(item, ["result", "error", "errorMessage"]),
      output: stringifyOutput(p.result),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "todo_list") {
    const planId = typeof p.planId === "string" && p.planId ? p.planId : "";
    return toolPair(item, {
      name: planId ? `todo_list: ${planId}` : "todo_list",
      input: toolInputOf(item, ["error", "errorMessage"]),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "checkpoint") {
    const checkpointId = typeof p.checkpointId === "string" && p.checkpointId ? p.checkpointId : "";
    return toolPair(item, {
      name: checkpointId ? `checkpoint: ${checkpointId}` : "checkpoint",
      input: toolInputOf(item, ["error", "errorMessage"]),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "user_input_request") {
    const requestId = typeof p.requestId === "string" && p.requestId ? p.requestId : "";
    return toolPair(item, {
      name: requestId ? `user_input_request: ${requestId}` : "user_input_request",
      input: toolInputOf(item, ["questionAnswer", "error", "errorMessage"]),
      output: stringifyOutput(p.questionAnswer),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  if (item.type === "run_interrupt_request" || item.type === "run_interrupt_result") {
    return toolPair(item, {
      name: item.type,
      input: toolInputOf(item, ["error", "errorMessage"]),
      ...(explicitError !== undefined ? { error: explicitError } : {}),
      isError: failed || explicitError !== undefined,
    });
  }
  // Unknown future turn-item types: preserve the FULL payload in the tool call.
  const fullPayload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(p)) {
    if (value !== undefined) fullPayload[key] = value;
  }
  if (fullPayload.status === undefined && item.status) fullPayload.status = item.status;
  return toolPair(item, {
    name: item.type || "unknown",
    input: capJsonStrings(fullPayload, MAX_IMPORTED_TOOL_OUTPUT_CHARS),
    ...(explicitError !== undefined ? { error: explicitError } : {}),
    isError: failed || explicitError !== undefined,
  });
}

function mapCompactionStatus(raw: string): "started" | "in_progress" | "completed" | "failed" | "cancelled" {
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "cancelled" || raw === "canceled") return "cancelled";
  if (raw === "running" || raw === "started") return "started";
  if (raw === "in_progress" || raw === "in-progress") return "in_progress";
  return "completed";
}

function mapT3Item(item: T3ItemView, matched: ExternalT3MessageRow | undefined): ParsedEvent[] {
  const p = item.payload;
  const matchedPayload = matched ? safeJson(matched.payloadJson) : {};
  const at = item.completedAt ?? item.startedAt;

  if (item.type === "user_message") {
    const merged: Record<string, unknown> = { ...matchedPayload, ...p };
    const text = formatMessageBody(merged, typeof matchedPayload.text === "string" ? matchedPayload.text : "");
    if (!text) return [];
    return [{ event: { type: "user_message", text }, createdAt: at }];
  }

  if (item.type === "assistant_message") {
    const merged: Record<string, unknown> = { ...matchedPayload, ...p };
    const text = formatMessageBody(merged, typeof matchedPayload.text === "string" ? matchedPayload.text : "");
    if (!text) return [];
    return [{ event: { type: "assistant_message", text }, createdAt: at }];
  }

  if (item.type === "notification") {
    const source = asObj(p.source);
    const kind = typeof source.kind === "string" ? source.kind : "";
    const outcome = typeof p.outcome === "string" ? p.outcome : "";
    const header = `[${kind || "notification"}${outcome ? ` · ${outcome}` : ""}]`;
    const summary = typeof p.summary === "string" ? p.summary : "";
    const matchedText = typeof matchedPayload.text === "string" ? matchedPayload.text : "";
    const lines: string[] = [summary ? `${header} ${summary}` : header];
    const sourceExtra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(source)) if (k !== "kind" && v !== undefined) sourceExtra[k] = v;
    if (Object.keys(sourceExtra).length > 0) {
      lines.push(`source: ${JSON.stringify(source)}`);
    }
    if (matchedText) lines.push(matchedText);
    const extra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(p)) {
      if (value === undefined) continue;
      if (T3_ENVELOPE_KEYS.has(key) || key === "source" || key === "outcome" || key === "summary" || key === "title") {
        continue;
      }
      extra[key] = value;
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    const eventType = matched?.role === "assistant" ? "assistant_message" : "user_message";
    return [{ event: { type: eventType, text: lines.join("\n") }, createdAt: at }];
  }

  if (item.type === "reasoning") {
    let text =
      typeof p.text === "string"
        ? p.text
        : typeof p.summary === "string"
          ? p.summary
          : "";
    if (!text) {
      const stripped: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(p)) {
        if (T3_ENVELOPE_KEYS.has(k) || k === "status") continue;
        if (v !== undefined) stripped[k] = v;
      }
      if (Object.keys(stripped).length > 0) text = JSON.stringify(stripped);
    }
    if (!text) return [];
    return [{ event: { type: "thinking", text }, createdAt: at }];
  }

  if (
    item.type === "command_execution" ||
    item.type === "dynamic_tool" ||
    item.type === "file_change" ||
    item.type === "file_search" ||
    item.type === "subagent" ||
    item.type === "todo_list" ||
    item.type === "checkpoint" ||
    item.type === "user_input_request" ||
    item.type === "run_interrupt_request" ||
    item.type === "run_interrupt_result"
  ) {
    return emitToolLike(item);
  }

  if (item.type === "error") {
    const failure = asObj(p.failure);
    const lines: string[] = [];
    if (typeof failure.class === "string" && failure.class) lines.push(`class: ${failure.class}`);
    const message =
      typeof failure.message === "string" && failure.message
        ? failure.message
        : typeof p.message === "string"
          ? p.message
          : "";
    if (message) lines.push(message);
    if (failure.code !== undefined && failure.code !== null && String(failure.code) !== "") {
      lines.push(`code: ${String(failure.code)}`);
    }
    if (typeof failure.retryable === "boolean") lines.push(`retryable: ${failure.retryable}`);
    const failureExtra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(failure)) {
      if (k === "class" || k === "message" || k === "code" || k === "retryable") continue;
      if (v !== undefined) failureExtra[k] = v;
    }
    if (Object.keys(failureExtra).length > 0) lines.push(`failure: ${JSON.stringify(failureExtra)}`);
    if (p.retry !== undefined) lines.push(`retry: ${JSON.stringify(p.retry)}`);
    if (typeof p.title === "string" && p.title) lines.push(`title: ${p.title}`);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || T3_ENVELOPE_KEYS.has(k)) continue;
      if (k === "failure" || k === "retry" || k === "message" || k === "title") continue;
      extra[k] = v;
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    if (lines.length === 0) lines.push("Error");
    return [{ event: { type: "error", message: lines.join("\n") }, createdAt: at }];
  }

  if (item.type === "system_notice") {
    const level = typeof p.level === "string" ? p.level : "";
    const message = typeof p.message === "string" && p.message ? p.message : "System notice";
    const lines = [`[system_notice${level ? `:${level}` : ""}] ${message}`];
    if (typeof p.title === "string" && p.title) lines.push(`title: ${p.title}`);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || T3_ENVELOPE_KEYS.has(k)) continue;
      if (k === "level" || k === "message" || k === "title") continue;
      extra[k] = v;
    }
    if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
    return [{ event: { type: "error", message: lines.join("\n") }, createdAt: at }];
  }

  if (item.type === "compaction") {
    const rawStatus =
      typeof p.status === "string" && p.status ? p.status : item.status || "completed";
    const error = errorTextOf(p.error);
    const compactionEvent: NormalizedEvent = {
      type: "compaction",
      compactionId: item.id,
      status: mapCompactionStatus(rawStatus),
      ...(error !== undefined ? { error: capOutput(error)! } : {}),
    };
    const events: ParsedEvent[] = [{ event: compactionEvent, createdAt: at }];
    const driver = typeof p.driver === "string" ? p.driver : "";
    const summary = typeof p.summary === "string" ? p.summary : "";
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || T3_ENVELOPE_KEYS.has(k)) continue;
      if (k === "status" || k === "driver" || k === "summary" || k === "error") continue;
      extra[k] = v;
    }
    if (summary || driver || Object.keys(extra).length > 0) {
      const lines = ["[Compaction summary]"];
      if (driver) lines.push(`driver: ${driver}`);
      if (summary) lines.push(summary);
      if (Object.keys(extra).length > 0) lines.push(`payload: ${JSON.stringify(extra)}`);
      events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt: at });
    }
    return events;
  }

  if (item.type === "handoff") {
    const profileName =
      (typeof p.toProviderInstanceId === "string" && p.toProviderInstanceId) ||
      (typeof p.toModel === "string" && p.toModel) ||
      "handoff";
    const events: ParsedEvent[] = [
      { event: { type: "handoff", profileName }, createdAt: at },
    ];
    const summary = typeof p.summary === "string" ? p.summary : "";
    const metadata: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (v === undefined || T3_ENVELOPE_KEYS.has(k)) continue;
      if (k === "summary" || k === "error") continue;
      metadata[k] = v;
    }
    const lines = [`[Handoff: ${profileName}]`];
    if (summary) lines.push(summary);
    if (Object.keys(metadata).length > 0) lines.push(`metadata: ${JSON.stringify(metadata)}`);
    const error = errorTextOf(p.error);
    if (error !== undefined) lines.push(`error: ${error}`);
    events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt: at });
    return events;
  }

  // Unknown future kinds: preserve the full payload as a tool call/result pair.
  return emitToolLike(item);
}

interface OrderedEntry {
  index: number;
  time: number | null;
  events: ParsedEvent[];
}

function compareTimes(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function fallbackMessageEvents(row: ExternalT3MessageRow): ParsedEvent[] {
  const payload = safeJson(row.payloadJson);
  const text = formatMessageBody(
    {
      ...payload,
      ...(row.role !== "user" && row.role !== "assistant" ? { role: row.role } : {}),
    },
    "",
  );
  if (!text) return [];
  const ts = row.createdAt ?? parseTs(payload.timestamp) ?? parseTs(payload.createdAt);
  return [
    {
      event: {
        type: row.role === "user" ? "user_message" : "assistant_message",
        text,
      },
      createdAt: ts,
    },
  ];
}

/** Lossless chronological event stream for one T3 Code thread (blueprint §8.2). */
export function parseT3EventStream(
  messageRows: readonly ExternalT3MessageRow[],
  turnItems: readonly ExternalT3TurnItemRow[],
): ParsedEvent[] {
  const items = turnItems.map(normalizeT3Item);
  const messageItemsExist = items.some(
    (item) =>
      item.type === "user_message" || item.type === "assistant_message" || item.type === "notification",
  );

  // Reconcile message rows against user/assistant/notification items once.
  const consumedMessageIds = new Set<string>();
  const matchedByIndex = new Map<number, ExternalT3MessageRow>();
  items.forEach((item, index) => {
    if (
      item.type !== "user_message" &&
      item.type !== "assistant_message" &&
      item.type !== "notification"
    ) {
      return;
    }
    const ref = messageRefId(item);
    if (!ref) return;
    const row = messageRows.find((r) => r.id === ref && !consumedMessageIds.has(r.id));
    if (row) {
      consumedMessageIds.add(row.id);
      matchedByIndex.set(index, row);
    }
  });
  const unmatchedRows = messageRows.filter((r) => !consumedMessageIds.has(r.id));

  const itemEntries: OrderedEntry[] = [];
  items.forEach((item, index) => {
    const mapped = mapT3Item(item, matchedByIndex.get(index));
    if (mapped.length === 0) return;
    const time =
      mapped.find((e) => e.createdAt !== null)?.createdAt ??
      item.completedAt ??
      item.startedAt ??
      null;
    itemEntries.push({ index, time, events: mapped });
  });

  if (!messageItemsExist) {
    const allEntries: OrderedEntry[] = [...itemEntries];
    unmatchedRows.forEach((row, idx) => {
      const mapped = fallbackMessageEvents(row);
      if (mapped.length === 0) return;
      allEntries.push({
        index: items.length + idx,
        time: mapped[0]?.createdAt ?? row.createdAt ?? null,
        events: mapped,
      });
    });
    allEntries.sort((a, b) => {
      const cmp = compareTimes(a.time, b.time);
      return cmp !== 0 ? cmp : a.index - b.index;
    });
    return allEntries.flatMap((entry) => entry.events);
  }

  const messageEntries = unmatchedRows
    .map((row, idx): OrderedEntry | null => {
      const mapped = fallbackMessageEvents(row);
      if (mapped.length === 0) return null;
      return {
        index: items.length + idx,
        time: mapped[0]?.createdAt ?? row.createdAt ?? null,
        events: mapped,
      };
    })
    .filter((entry): entry is OrderedEntry => entry !== null)
    .sort((a, b) => {
      const cmp = compareTimes(a.time, b.time);
      return cmp !== 0 ? cmp : a.index - b.index;
    });

  const merged: ParsedEvent[] = [];
  let i = 0;
  let m = 0;
  while (i < itemEntries.length || m < messageEntries.length) {
    if (i >= itemEntries.length) {
      merged.push(...messageEntries[m++]!.events);
      continue;
    }
    if (m >= messageEntries.length) {
      merged.push(...itemEntries[i++]!.events);
      continue;
    }
    const itemEntry = itemEntries[i]!;
    const messageEntry = messageEntries[m]!;
    if (compareTimes(messageEntry.time, itemEntry.time) < 0) {
      merged.push(...messageEntries[m++]!.events);
    } else {
      merged.push(...itemEntries[i++]!.events);
    }
  }
  return merged;
}

export function scanT3(dbPath: string, limit = 200): ExternalT3ThreadMeta[] {
  return scanT3Threads(dbPath, { limit });
}

export function loadT3Children(dbPath: string, rootThreadId: string): ExternalChildRef[] {
  return readT3ThreadChildrenTree(dbPath, rootThreadId);
}

export function loadT3Session(dbPath: string, threadId: string): ParsedExternalSession | null {
  const meta = readT3ThreadMeta(dbPath, threadId);
  if (!meta) return null;
  const rows = readT3ThreadMessages(dbPath, threadId);
  const items = readT3ThreadTurnItems(dbPath, threadId);
  return {
    id: meta.id,
    title: meta.title,
    subtitle: meta.cwd,
    model: meta.model,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messages: parseT3MessagesAndItems(rows, items),
    events: parseT3EventStream(rows, items),
  };
}
