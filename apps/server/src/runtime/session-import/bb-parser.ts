import type { NormalizedEvent } from "@noodlecup/domain";
import {
  BB_NOISE_EVENT_TYPES,
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  capJsonStrings,
  iterateBbThreadEvents,
  readBbThreadChildrenTree,
  readBbThreadMeta,
  scanBbThreads,
  truncateWithMarker,
  type ExternalBbEventRow,
  type ExternalBbThreadMeta,
  type ExternalChildRef,
} from "@noodlecup/db";
import type { ImportedMessage, ImportedToolCall, ParsedEvent, ParsedExternalSession } from "./types.js";

/**
 * Pure parser + thin read-only loader for `bb` (`~/.bb/bb.db`) threads.
 * All SQLite access stays inside `packages/db/src/external-session-reader.ts`.
 *
 * Verified live event shapes:
 * - `client/turn/requested`: `data.input` array of `{ type: 'text', text: string }`
 * - `item/completed` + `item_kind = 'agentMessage'`: `data.item.text`
 * - `item/completed` + `item_kind = 'reasoning'`: `data.item.summary` / `content`
 * - `item/completed` + `item_kind` in `commandExecution | toolCall | fileChange | fileRead | search | ...`
 * - `item/started` + streaming item delta events
 * - `system/interaction/lifecycle`, usage, context window, compaction, errors
 */

const NOISE_TYPE_SET = new Set<string>(BB_NOISE_EVENT_TYPES);

function safeJson(raw: string | null): Record<string, unknown> {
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

function extractTextParts(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.trim()) parts.push(item);
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      if (typeof rec.text === "string" && rec.text.trim()) parts.push(rec.text);
    }
  }
  return parts.join("\n");
}

function parseToolFromBbItem(itemKind: string, item: Record<string, unknown>, fallbackId: string): ImportedToolCall {
  const id = typeof item.id === "string" && item.id ? item.id : fallbackId;
  if (itemKind === "commandExecution") {
    const cmd = typeof item.command === "string" ? item.command : "shell";
    const output =
      typeof item.aggregatedOutput === "string"
        ? truncateWithMarker(item.aggregatedOutput, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text
        : undefined;
    const isError = typeof item.exitCode === "number" && item.exitCode !== 0;
    return {
      id,
      name: `command: ${cmd.slice(0, 80)}`,
      ...(output !== undefined ? { output } : {}),
      ...(isError ? { isError: true } : {}),
    };
  }
  if (itemKind === "toolCall") {
    const toolName = typeof item.tool === "string" && item.tool ? item.tool : "tool";
    const rawResult =
      typeof item.result === "string"
        ? item.result
        : item.result !== undefined
          ? JSON.stringify(item.result)
          : undefined;
    const resultStr =
      rawResult !== undefined ? truncateWithMarker(rawResult, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const isError = item.status === "error" || item.status === "failed";
    return {
      id,
      name: toolName,
      ...(resultStr !== undefined ? { output: resultStr } : {}),
      ...(isError ? { isError: true } : {}),
    };
  }
  if (itemKind === "fileRead") {
    const path = typeof item.path === "string" ? item.path : "";
    return { id, name: path ? `read: ${path}` : "fileRead" };
  }
  if (itemKind === "fileChange") {
    return { id, name: "fileChange" };
  }
  if (itemKind === "search") {
    const query = typeof item.query === "string" ? item.query : "";
    return { id, name: query ? `search: ${query.slice(0, 60)}` : "search" };
  }
  return { id, name: itemKind };
}

/** Incremental normalizer: stream ordered `bb` events into `ImportedMessage[]` without retaining raw JSON arrays. */
export function createBbEventAccumulator() {
  const messages: ImportedMessage[] = [];
  let pendingThinking: string[] = [];
  let pendingTools: ImportedToolCall[] = [];
  let lastCreatedAt: number | null = null;

  const flushAssistant = (text: string, createdAt: number | null): void => {
    const thinking = pendingThinking.join("\n").trim();
    const tools = pendingTools;
    pendingThinking = [];
    pendingTools = [];
    if (!text.trim() && !thinking && tools.length === 0) return;
    messages.push({
      role: "assistant",
      text,
      ...(thinking ? { thinking } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      createdAt,
      usage: null,
    });
  };

  const push = (ev: ExternalBbEventRow): void => {
    lastCreatedAt = ev.createdAt;
    const data = safeJson(ev.data);
    if (ev.type === "client/turn/requested") {
      if (pendingThinking.length > 0 || pendingTools.length > 0) {
        flushAssistant("", ev.createdAt);
      }
      const input = Array.isArray(data.input) ? data.input : [];
      const userParts: string[] = [];
      for (const item of input) {
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          if (rec.type === "text" && typeof rec.text === "string" && rec.text.trim()) {
            userParts.push(rec.text);
          }
        }
      }
      const text = userParts.join("\n").trim();
      if (text) {
        messages.push({ role: "user", text, createdAt: ev.createdAt, usage: null });
      }
      return;
    }

    if (ev.type === "item/completed") {
      const item =
        data.item && typeof data.item === "object" && !Array.isArray(data.item)
          ? (data.item as Record<string, unknown>)
          : {};
      const kind = ev.itemKind ?? (typeof item.type === "string" ? item.type : "");
      if (kind === "agentMessage") {
        const text = typeof item.text === "string" ? item.text : "";
        flushAssistant(text, ev.createdAt);
      } else if (kind === "reasoning") {
        const summaryText = extractTextParts(item.summary);
        const contentText = extractTextParts(item.content);
        const combined = [summaryText, contentText].filter((s) => s.trim()).join("\n");
        if (combined) pendingThinking.push(combined);
      } else if (
        kind === "commandExecution" ||
        kind === "toolCall" ||
        kind === "fileChange" ||
        kind === "fileRead" ||
        kind === "search"
      ) {
        pendingTools.push(parseToolFromBbItem(kind, item, ev.itemId ?? ev.id));
      }
      return;
    }

    if (ev.type === "turn/completed") {
      if (pendingThinking.length > 0 || pendingTools.length > 0) {
        flushAssistant("", ev.createdAt);
      }
    }
  };

  const finish = (): ImportedMessage[] => {
    if (pendingThinking.length > 0 || pendingTools.length > 0) {
      flushAssistant("", lastCreatedAt);
    }
    return messages;
  };

  return { push, finish };
}

/** Pure normalizer: convert ordered `bb` event rows into `ImportedMessage[]`. */
export function parseBbEvents(events: readonly ExternalBbEventRow[]): ImportedMessage[] {
  const acc = createBbEventAccumulator();
  for (const ev of events) acc.push(ev);
  return acc.finish();
}

// ============================================================================
// Lossless chronological event stream (blueprint §8)
// ============================================================================

function itemIdOf(item: Record<string, unknown>, ev: ExternalBbEventRow): string {
  if (typeof item.id === "string" && item.id) return item.id;
  if (ev.itemId) return ev.itemId;
  return ev.id;
}

function itemKindOf(item: Record<string, unknown>, ev: ExternalBbEventRow): string {
  if (ev.itemKind) return ev.itemKind;
  return typeof item.type === "string" ? item.type : "";
}

function stripItemFields(item: Record<string, unknown>, omit: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (key === "id" || key === "type" || omit.includes(key)) continue;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function parseJsonValue(raw: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, value: raw };
  }
}

/** Convert a retained `result` override to string output (JSON string → string, objects → JSON). */
function retainedResultToString(raw: string): string {
  const parsed = parseJsonValue(raw);
  if (!parsed.ok) return raw;
  if (typeof parsed.value === "string") return parsed.value;
  if (parsed.value === undefined) return raw;
  const encoded = JSON.stringify(parsed.value);
  return typeof encoded === "string" ? encoded : raw;
}

function stringifyValue(value: unknown): string {
  if (typeof value === "string") return value;
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" ? encoded : String(value ?? "");
}

function extractErrorText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  return stringifyValue(value);
}

function isStatusError(status: unknown): boolean {
  return status === "failed" || status === "error" || status === "cancelled" || status === "canceled";
}

interface BbToolMapping {
  id: string;
  name: string;
  input: Record<string, unknown>;
  output?: string;
  error?: string;
  isError: boolean;
}

function capInput(input: Record<string, unknown>): Record<string, unknown> {
  return capJsonStrings(input, MAX_IMPORTED_TOOL_OUTPUT_CHARS);
}

function mapBbTool(
  kind: string,
  item: Record<string, unknown>,
  ev: ExternalBbEventRow,
  deltaOutput?: string,
): BbToolMapping {
  const id = itemIdOf(item, ev);
  const retained = ev.retainedOutputs;
  const rawItemError = extractErrorText(item.error);
  if (kind === "commandExecution") {
    const cmd = typeof item.command === "string" ? item.command : "shell";
    let rawOutput: string | undefined;
    if (retained?.result !== undefined) rawOutput = retainedResultToString(retained.result);
    else if (retained?.aggregatedOutput !== undefined) rawOutput = retained.aggregatedOutput;
    else if (retained?.output !== undefined) rawOutput = retained.output;
    else if (typeof item.aggregatedOutput === "string") rawOutput = item.aggregatedOutput;
    else if (deltaOutput !== undefined) rawOutput = deltaOutput;
    const output = rawOutput !== undefined ? truncateWithMarker(rawOutput, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const exitError = typeof item.exitCode === "number" && item.exitCode !== 0;
    const isError = exitError || isStatusError(item.status) || error !== undefined;
    return {
      id,
      name: `command: ${cmd.slice(0, 80)}`,
      input: capInput(stripItemFields(item, ["aggregatedOutput", "result", "output"])),
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
      isError,
    };
  }
  if (kind === "toolCall") {
    const toolName = typeof item.tool === "string" && item.tool ? item.tool : "tool";
    let rawResult: string | undefined;
    if (retained?.result !== undefined) rawResult = retainedResultToString(retained.result);
    else if (item.result !== undefined) rawResult = stringifyValue(item.result);
    const output = rawResult !== undefined ? truncateWithMarker(rawResult, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const statusError =
      item.status === "error" || item.status === "failed" || item.status === "cancelled" || item.status === "canceled";
    const isError = statusError || error !== undefined;
    return {
      id,
      name: toolName,
      input: capInput(stripItemFields(item, ["result", "output"])),
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
      isError,
    };
  }
  if (kind === "fileChange") {
    const input = stripItemFields(item, []);
    if (retained?.changes !== undefined) {
      const parsed = parseJsonValue(retained.changes);
      input.changes = parsed.ok ? parsed.value : retained.changes;
    }
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const isError = isStatusError(item.status) || error !== undefined;
    return { id, name: "fileChange", input: capInput(input), ...(error !== undefined ? { error } : {}), isError };
  }
  if (kind === "fileRead") {
    const path = typeof item.path === "string" ? item.path : "";
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const isError = isStatusError(item.status) || error !== undefined;
    return {
      id,
      name: path ? `read: ${path}` : "fileRead",
      input: capInput(stripItemFields(item, [])),
      ...(error !== undefined ? { error } : {}),
      isError,
    };
  }
  if (kind === "search") {
    const query = typeof item.query === "string" ? item.query : "";
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const isError = isStatusError(item.status) || error !== undefined;
    return {
      id,
      name: query ? `search: ${query.slice(0, 60)}` : "search",
      input: capInput(stripItemFields(item, [])),
      ...(error !== undefined ? { error } : {}),
      isError,
    };
  }
  if (kind === "imageView") {
    const path = typeof item.path === "string" ? item.path : "";
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    return {
      id,
      name: path ? `imageView: ${path}` : "imageView",
      input: capInput(stripItemFields(item, [])),
      ...(error !== undefined ? { error } : {}),
      isError: isStatusError(item.status) || error !== undefined,
    };
  }
  if (kind === "webFetch") {
    const url = typeof item.url === "string" ? item.url : "";
    let rawOutput: string | undefined;
    if (retained?.result !== undefined) rawOutput = retainedResultToString(retained.result);
    else if (typeof item.resultText === "string") rawOutput = item.resultText;
    const output = rawOutput !== undefined ? truncateWithMarker(rawOutput, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    return {
      id,
      name: url ? `webFetch: ${url}` : "webFetch",
      input: capInput(stripItemFields(item, ["resultText"])),
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
      isError: isStatusError(item.status) || error !== undefined,
    };
  }
  if (kind === "planSteps") {
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    return {
      id,
      name: "planSteps",
      input: capInput(stripItemFields(item, [])),
      ...(error !== undefined ? { error } : {}),
      isError: isStatusError(item.status) || error !== undefined,
    };
  }
  if (kind === "delegation") {
    const label = typeof item.label === "string" ? item.label : "";
    const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
    return {
      id,
      name: label ? `delegate: ${label}` : "delegation",
      input: capInput(stripItemFields(item, [])),
      ...(error !== undefined ? { error } : {}),
      isError: isStatusError(item.status) || error !== undefined,
    };
  }
  // Unknown future item kinds: preserve the FULL item in input so nothing is dropped.
  const error = rawItemError !== undefined ? truncateWithMarker(rawItemError, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text : undefined;
  return {
    id,
    name: kind || (typeof item.type === "string" && item.type ? item.type : "tool"),
    input: capInput({ ...item }),
    ...(error !== undefined ? { error } : {}),
    isError: isStatusError(item.status) || error !== undefined,
  };
}

function toolPairEvents(mapping: BbToolMapping, createdAt: number | null, overrideError?: string): ParsedEvent[] {
  const call: NormalizedEvent = {
    type: "tool_call",
    toolCallId: mapping.id,
    name: mapping.name,
    input: mapping.input,
  };
  const error = overrideError ?? mapping.error;
  const result: NormalizedEvent = {
    type: "tool_result",
    toolCallId: mapping.id,
    name: mapping.name,
    ...(mapping.output !== undefined ? { output: mapping.output } : {}),
    ...(error !== undefined ? { error } : {}),
    ...(mapping.isError || overrideError !== undefined ? { isError: true } : {}),
  };
  return [
    { event: call, createdAt },
    { event: result, createdAt },
  ];
}

const TOOL_LIKE_KINDS = new Set([
  "commandExecution",
  "toolCall",
  "fileChange",
  "fileRead",
  "search",
  "imageView",
  "webFetch",
  "planSteps",
  "delegation",
]);

function emitStartedOnly(
  kind: string,
  item: Record<string, unknown>,
  ev: ExternalBbEventRow,
  deltaAggregate: string | undefined,
): ParsedEvent[] {
  const at = ev.createdAt;
  const id = itemIdOf(item, ev);
  if (kind === "contextCompaction") {
    return [{ event: { type: "compaction", compactionId: id, status: "started" }, createdAt: at }];
  }
  if (kind === "agentMessage") {
    const itemText = typeof item.text === "string" ? item.text : "";
    const text = itemText || deltaAggregate || "";
    if (text.length === 0) return [];
    return [{ event: { type: "assistant_message", text }, createdAt: at }];
  }
  if (kind === "reasoning") {
    const combined = [extractTextParts(item.summary), extractTextParts(item.content)].filter((s) => s.trim()).join("\n");
    const text = combined || deltaAggregate || "";
    if (text.length === 0) return [];
    return [{ event: { type: "thinking", text }, createdAt: at }];
  }
  if (TOOL_LIKE_KINDS.has(kind) || (kind !== "agentMessage" && kind !== "reasoning" && kind !== "contextCompaction")) {
    const mapping = mapBbTool(kind, item, ev, kind === "commandExecution" ? deltaAggregate : undefined);
    const incomplete = "Incomplete: item started but never completed";
    const overrideError = mapping.error ? `${mapping.error}\n${incomplete}` : incomplete;
    return toolPairEvents(mapping, at, overrideError);
  }
  return [];
}

interface BbDeltaEntry {
  chunks: string[];
  firstIndex: number;
}

function isBbDeltaType(type: string): boolean {
  return (
    type === "item/reasoning/textDelta" ||
    type === "item/agentMessage/delta" ||
    type === "item/commandExecution/outputDelta"
  );
}

function formatUserQuestionAnswer(
  interactionId: string,
  payload: Record<string, unknown>,
  resolution: Record<string, unknown>,
): string {
  const questions = Array.isArray(payload.questions) ? payload.questions.filter(isObj) : [];
  const answers = isObj(resolution.answers) ? resolution.answers : {};
  const lines: string[] = [];
  const consumedKeys = new Set<string>();
  for (const question of questions) {
    const qid = typeof question.id === "string" ? question.id : "";
    const prompt = typeof question.prompt === "string" && question.prompt
      ? question.prompt
      : typeof question.shortLabel === "string" && question.shortLabel
        ? question.shortLabel
        : qid;
    const rawAnswer = qid && isObj(answers[qid]) ? (answers[qid] as Record<string, unknown>) : {};
    if (qid) consumedKeys.add(qid);
    const selectedRaw = Array.isArray(rawAnswer.selected)
      ? rawAnswer.selected
      : rawAnswer.selected !== undefined
        ? [rawAnswer.selected]
        : [];
    const selected = selectedRaw.map((v) => (typeof v === "string" ? v : stringifyValue(v)));
    const options = Array.isArray(question.options) ? question.options.filter(isObj) : [];
    const formattedSelected = selected.map((value) => {
      const option = options.find((o) => stringifyValue(o.value) === value);
      if (!option) return value;
      const label = typeof option.label === "string" && option.label ? option.label : value;
      return label === value ? label : `${label} [value: ${value}]`;
    });
    const parts: string[] = [];
    if (prompt) parts.push(prompt);
    parts.push(`Selected: ${formattedSelected.length > 0 ? formattedSelected.join(", ") : "(none)"}`);
    const freeText =
      typeof rawAnswer.freeText === "string"
        ? rawAnswer.freeText
        : typeof rawAnswer.text === "string"
          ? rawAnswer.text
          : null;
    if (freeText) parts.push(`Answer: ${freeText}`);
    const extraKeys = Object.keys(rawAnswer).filter((k) => k !== "selected" && k !== "freeText" && k !== "text");
    if (extraKeys.length > 0) {
      const extra: Record<string, unknown> = {};
      for (const key of extraKeys) extra[key] = rawAnswer[key];
      parts.push(`Extra: ${JSON.stringify(extra)}`);
    }
    lines.push(parts.join("\n"));
  }
  const extraAnswerKeys = Object.keys(answers).filter((k) => !consumedKeys.has(k));
  if (extraAnswerKeys.length > 0) {
    const extra: Record<string, unknown> = {};
    for (const key of extraAnswerKeys) extra[key] = answers[key];
    lines.push(`Other answers: ${JSON.stringify(extra)}`);
  }
  if (lines.length === 0) {
    return `User answered ${interactionId}:\n${JSON.stringify(resolution)}`;
  }
  return lines.join("\n\n");
}

function formatInteractionEvent(ev: ExternalBbEventRow, data: Record<string, unknown>): ParsedEvent[] {
  const at = ev.createdAt;
  const interaction = asObj(data.interaction);
  if (Object.keys(interaction).length === 0) {
    return [
      {
        event: { type: "assistant_message", text: `[bb event: ${ev.type}] ${ev.data ?? ""}` },
        createdAt: at,
      },
    ];
  }
  const id = typeof interaction.id === "string" && interaction.id ? interaction.id : ev.id;
  const status = typeof interaction.status === "string" ? interaction.status : "";
  const payload = asObj(interaction.payload);
  const kind = typeof payload.kind === "string" ? payload.kind : "";
  const resolution = asObj(interaction.resolution);

  if (status === "pending") {
    const subject = asObj(payload.subject);
    const command = typeof subject.command === "string" ? subject.command : "";
    const title =
      kind === "user_question"
        ? "User question"
        : kind === "approval"
          ? command
            ? `Approve: ${command.slice(0, 120)}`
            : "Approve action"
          : `Permission: ${kind || "request"}`;
    const toolCallId =
      kind === "approval" && typeof subject.itemId === "string" && subject.itemId ? subject.itemId : undefined;
    const event: NormalizedEvent = {
      type: "permission_request",
      requestId: id,
      title,
      description: JSON.stringify(payload),
      ...(toolCallId ? { toolCallId } : {}),
    };
    return [{ event, createdAt: at }];
  }

  if (status === "resolving") return [];

  if (status === "resolved") {
    if (kind === "approval") {
      const decisionRaw = typeof resolution.decision === "string" ? resolution.decision : "";
      return [
        {
          event: {
            type: "permission_response",
            requestId: id,
            decision: decisionRaw.startsWith("allow") ? "allow" : "deny",
          },
          createdAt: at,
        },
      ];
    }
    if (kind === "user_question") {
      const answerText = formatUserQuestionAnswer(id, payload, resolution);
      return [
        {
          event: { type: "permission_response", requestId: id, decision: "allow" },
          createdAt: at,
        },
        { event: { type: "user_message", text: answerText }, createdAt: at },
      ];
    }
    const events: ParsedEvent[] = [];
    const decisionRaw = typeof resolution.decision === "string" ? resolution.decision : "";
    if (decisionRaw) {
      events.push({
        event: {
          type: "permission_response",
          requestId: id,
          decision: decisionRaw.startsWith("allow") ? "allow" : "deny",
        },
        createdAt: at,
      });
    }
    events.push({
      event: {
        type: "assistant_message",
        text: `[bb interaction: ${kind || "unknown"} resolved] ${JSON.stringify(interaction)}`,
      },
      createdAt: at,
    });
    return events;
  }

  if (status === "interrupted") {
    const reason = typeof interaction.statusReason === "string" && interaction.statusReason
      ? interaction.statusReason
      : `Interaction ${id} interrupted`;
    return [{ event: { type: "error", message: reason }, createdAt: at }];
  }

  return [
    {
      event: {
        type: "assistant_message",
        text: `[bb interaction: ${kind || "unknown"} ${status || "unknown"}] ${JSON.stringify(interaction)}`,
      },
      createdAt: at,
    },
  ];
}

function buildErrorEvent(ev: ExternalBbEventRow, data: Record<string, unknown>): NormalizedEvent {
  const lines: string[] = [];
  if (ev.type === "system/error") {
    const message = typeof data.message === "string" ? data.message : "";
    const detail = typeof data.detail === "string" ? data.detail : "";
    if (message) lines.push(message);
    if (detail) lines.push(detail);
    if (data.code !== undefined && data.code !== null && String(data.code) !== "") {
      lines.push(`code: ${String(data.code)}`);
    }
    if (lines.length === 0) lines.push("System error");
    const consumed = new Set(["message", "detail", "code"]);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (!consumed.has(k)) extra[k] = v;
    if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
    return { type: "error", message: lines.join("\n") };
  }
  if (ev.type === "system/thread/interrupted") {
    const reason = typeof data.reason === "string" ? data.reason : "";
    lines.push(reason ? `Thread interrupted: ${reason}` : "Thread interrupted");
    const consumed = new Set(["reason"]);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (!consumed.has(k)) extra[k] = v;
    if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
    return { type: "error", message: lines.join("\n") };
  }
  if (ev.type === "provider/error") {
    const message = typeof data.message === "string" && data.message ? data.message : "Provider error";
    lines.push(message);
    if (typeof data.detail === "string" && data.detail) lines.push(data.detail);
    if (typeof data.willRetry === "boolean") lines.push(`willRetry: ${data.willRetry}`);
    const consumed = new Set(["message", "detail", "willRetry"]);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (!consumed.has(k)) extra[k] = v;
    if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
    return { type: "error", message: lines.join("\n") };
  }
  if (ev.type === "provider/warning") {
    const category = typeof data.category === "string" ? data.category : "";
    const summary = typeof data.summary === "string" && data.summary ? data.summary : "Provider warning";
    lines.push(category ? `[${category}] ${summary}` : summary);
    if (typeof data.details === "string" && data.details) lines.push(data.details);
    const consumed = new Set(["category", "summary", "details"]);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) if (!consumed.has(k)) extra[k] = v;
    if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
    return { type: "error", message: lines.join("\n") };
  }
  // client/turn/rejected
  const message = typeof data.message === "string" && data.message ? data.message : "Turn rejected";
  lines.push(message);
  if (typeof data.reason === "string" && data.reason) lines.push(`reason: ${data.reason}`);
  if (typeof data.requestId === "string" && data.requestId) lines.push(`requestId: ${data.requestId}`);
  const consumed = new Set(["message", "reason", "requestId"]);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!consumed.has(k)) extra[k] = v;
  if (Object.keys(extra).length > 0) lines.push(JSON.stringify(extra));
  return { type: "error", message: lines.join("\n") };
}

function turnFailureMessage(data: Record<string, unknown>): string {
  const err = data.error;
  if (typeof err === "string" && err.length > 0) return err;
  if (isObj(err)) {
    if (typeof err.message === "string" && err.message) return err.message;
    return JSON.stringify(err);
  }
  if (typeof data.message === "string" && data.message) return data.message;
  if (typeof data.detail === "string" && data.detail) return data.detail;
  return "Turn failed";
}

/**
 * Lossless chronological event stream for one `bb` thread (blueprint §8.2).
 * Two-pass: buffers streaming deltas so completed items are emitted once from
 * their completed payload, while started-only/delta-only items are emitted at
 * their first delta (or start) so no content is dropped or duplicated.
 */
export function parseBbEventStream(events: readonly ExternalBbEventRow[]): ParsedEvent[] {
  const completedIds = new Set<string>();
  const startedById = new Map<string, { item: Record<string, unknown>; ev: ExternalBbEventRow }>();
  const deltaByItem = new Map<string, BbDeltaEntry>();

  events.forEach((ev, index) => {
    if (NOISE_TYPE_SET.has(ev.type)) return;
    if (ev.type === "item/completed") {
      const data = safeJson(ev.data);
      const item = asObj(data.item);
      completedIds.add(itemIdOf(item, ev));
    } else if (ev.type === "item/started") {
      const data = safeJson(ev.data);
      const item = asObj(data.item);
      const id = itemIdOf(item, ev);
      if (!startedById.has(id)) startedById.set(id, { item, ev });
    } else if (isBbDeltaType(ev.type)) {
      const data = safeJson(ev.data);
      const itemId = typeof data.itemId === "string" && data.itemId ? data.itemId : ev.itemId;
      const delta = typeof data.delta === "string" ? data.delta : "";
      if (!itemId) return;
      const entry = deltaByItem.get(itemId);
      if (entry) entry.chunks.push(delta);
      else deltaByItem.set(itemId, { chunks: [delta], firstIndex: index });
    }
  });

  const out: ParsedEvent[] = [];
  const emittedStarted = new Set<string>();
  const prevUsage = new Map<
    string,
    { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  >();

  for (let index = 0; index < events.length; index++) {
    const ev = events[index]!;
    if (NOISE_TYPE_SET.has(ev.type)) continue;
    const at = ev.createdAt;
    const data = safeJson(ev.data);

    if (ev.type === "item/started") {
      const item = asObj(data.item);
      const id = itemIdOf(item, ev);
      const kind = itemKindOf(item, ev);
      if (completedIds.has(id)) continue;
      if (deltaByItem.has(id)) continue; // emitted once at first delta
      out.push(...emitStartedOnly(kind, item, ev, undefined));
      emittedStarted.add(id);
      continue;
    }

    if (isBbDeltaType(ev.type)) {
      const itemId = typeof data.itemId === "string" && data.itemId ? data.itemId : ev.itemId;
      if (!itemId) continue;
      if (completedIds.has(itemId) || emittedStarted.has(itemId)) continue;
      const deltaInfo = deltaByItem.get(itemId);
      const aggregate = deltaInfo?.chunks.join("") ?? (typeof data.delta === "string" ? data.delta : "");
      if (deltaInfo && deltaInfo.firstIndex !== index) continue;
      const started = startedById.get(itemId);
      if (started) {
        const kind = itemKindOf(started.item, started.ev);
        out.push(...emitStartedOnly(kind, started.item, ev, aggregate));
        emittedStarted.add(itemId);
      } else {
        const kind =
          ev.type === "item/reasoning/textDelta"
            ? "reasoning"
            : ev.type === "item/agentMessage/delta"
              ? "agentMessage"
              : "commandExecution";
        out.push(...emitStartedOnly(kind, { id: itemId, type: kind }, ev, aggregate));
        emittedStarted.add(itemId);
      }
      continue;
    }

    if (ev.type === "item/completed") {
      const item = asObj(data.item);
      const kind = itemKindOf(item, ev);
      if (Object.keys(item).length === 0 && !kind) continue;
      const id = itemIdOf(item, ev);
      if (kind === "agentMessage") {
        const text = typeof item.text === "string" ? item.text : "";
        if (text.length > 0) out.push({ event: { type: "assistant_message", text }, createdAt: at });
      } else if (kind === "reasoning") {
        const combined = [extractTextParts(item.summary), extractTextParts(item.content)]
          .filter((s) => s.trim())
          .join("\n");
        if (combined.length > 0) out.push({ event: { type: "thinking", text: combined }, createdAt: at });
      } else if (kind === "contextCompaction") {
        const status: "completed" | "failed" | "cancelled" =
          isStatusError(item.status)
            ? "failed"
            : item.status === "cancelled" || item.status === "canceled"
              ? "cancelled"
              : "completed";
        const errorText = extractErrorText(item.error);
        out.push({
          event: {
            type: "compaction",
            compactionId: id,
            status,
            ...(errorText ? { error: truncateWithMarker(errorText, MAX_IMPORTED_TOOL_OUTPUT_CHARS).text } : {}),
          },
          createdAt: at,
        });
      } else {
        const mapping = mapBbTool(kind, item, ev);
        out.push(...toolPairEvents(mapping, at));
      }
      continue;
    }

    if (ev.type === "client/turn/requested") {
      const input = Array.isArray(data.input) ? data.input : [];
      const parts: string[] = [];
      for (const entry of input) {
        if (typeof entry === "string") {
          if (entry.length > 0) parts.push(entry);
          continue;
        }
        if (!isObj(entry)) continue;
        if (entry.type === "text" && typeof entry.text === "string") {
          if (entry.text.length > 0) parts.push(entry.text);
          continue;
        }
        const type = typeof entry.type === "string" && entry.type ? entry.type : "input";
        const rest: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(entry)) if (k !== "type" && v !== undefined) rest[k] = v;
        const keys = Object.keys(rest);
        let value = "";
        if (keys.length === 1) {
          const v = rest[keys[0]!];
          value = typeof v === "string" ? v : stringifyValue(v);
        } else if (keys.length > 1) {
          value = JSON.stringify(rest);
        }
        parts.push(value ? `[${type}] ${value}` : `[${type}]`);
      }
      if (parts.length > 0) {
        out.push({ event: { type: "user_message", text: parts.join("\n") }, createdAt: at });
      }
      continue;
    }

    if (ev.type === "turn/completed") {
      const status = typeof data.status === "string" ? data.status : "";
      if (status === "failed") {
        out.push({ event: { type: "error", message: turnFailureMessage(data) }, createdAt: at });
      } else if (status === "completed" || status === "interrupted" || status === "") {
        out.push({ event: { type: "status", status: "idle" }, createdAt: at });
      } else {
        out.push({ event: { type: "status", status: "idle" }, createdAt: at });
      }
      continue;
    }

    if (
      ev.type === "system/error" ||
      ev.type === "system/thread/interrupted" ||
      ev.type === "provider/error" ||
      ev.type === "provider/warning" ||
      ev.type === "client/turn/rejected"
    ) {
      out.push({ event: buildErrorEvent(ev, data), createdAt: at });
      continue;
    }

    if (ev.type === "system/operation") {
      const operation = typeof data.operation === "string" && data.operation ? data.operation : "operation";
      const status = typeof data.status === "string" && data.status ? data.status : "completed";
      const message = typeof data.message === "string" ? data.message : "";
      let text = `[System operation: ${operation} ${status}]${message ? ` ${message}` : ""}`;
      if (data.metadata !== undefined && data.metadata !== null) {
        text += `\n${JSON.stringify(data.metadata)}`;
      }
      if (status === "failed" || status === "error") {
        out.push({ event: { type: "error", message: text }, createdAt: at });
      } else {
        out.push({ event: { type: "assistant_message", text }, createdAt: at });
      }
      continue;
    }

    if (ev.type === "thread/compacted") {
      out.push({
        event: { type: "compaction", compactionId: ev.id, status: "completed" },
        createdAt: at,
      });
      continue;
    }

    if (ev.type === "thread/contextWindowUsage/updated") {
      const source = isObj(data.contextWindowUsage) ? data.contextWindowUsage : data;
      const used = typeof source.usedTokens === "number" && Number.isFinite(source.usedTokens) ? source.usedTokens : null;
      const limit =
        typeof source.modelContextWindow === "number" &&
        Number.isFinite(source.modelContextWindow) &&
        source.modelContextWindow > 0
          ? source.modelContextWindow
          : null;
      if (used !== null && used >= 0 && limit !== null) {
        const usedPct = Math.min(100, Math.max(0, Math.round((used / limit) * 1000) / 10));
        out.push({
          event: { type: "context_usage", usedTokens: used, limitTokens: limit, usedPct },
          createdAt: at,
        });
      }
      continue;
    }

    if (ev.type === "thread/tokenUsage/updated") {
      const tokenUsage = asObj(data.tokenUsage);
      const total = asObj(tokenUsage.total);
      const readNum = (value: unknown): number | undefined =>
        typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
      const rawInput = readNum(total.inputTokens);
      const rawOutput = readNum(total.outputTokens);
      const rawReasoning = readNum(total.reasoningOutputTokens);
      const rawCacheRead = readNum(total.cacheReadInputTokens) ?? readNum(total.cachedInputTokens);
      const rawCacheWrite = readNum(total.cacheWriteInputTokens);
      const providerKey =
        typeof data.providerThreadId === "string" && data.providerThreadId ? data.providerThreadId : "__default__";
      const prev = prevUsage.get(providerKey) ?? {};
      const next = { ...prev };
      const delta: {
        inputTokens?: number;
        outputTokens?: number;
        reasoningTokens?: number;
        cacheReadTokens?: number;
        cacheWriteTokens?: number;
      } = {};
      const consider = (
        field: "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens",
        current: number | undefined,
      ): void => {
        if (current === undefined) return;
        const previous = prev[field];
        const diff = previous === undefined ? current : current >= previous ? current - previous : current;
        next[field] = current;
        delta[field] = diff;
      };
      consider("inputTokens", rawInput);
      consider("outputTokens", rawOutput);
      consider("reasoningTokens", rawReasoning);
      consider("cacheReadTokens", rawCacheRead);
      consider("cacheWriteTokens", rawCacheWrite);
      prevUsage.set(providerKey, next);
      const entries = Object.entries(delta) as Array<
        ["inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens", number]
      >;
      if (entries.length > 0 && entries.some(([, value]) => value !== 0)) {
        out.push({
          event: { type: "usage", ...Object.fromEntries(entries) },
          createdAt: at,
        });
      }
      continue;
    }

    if (ev.type === "system/interaction/lifecycle") {
      out.push(...formatInteractionEvent(ev, data));
      continue;
    }

    // Unknown non-noise event types are preserved verbatim.
    out.push({
      event: { type: "assistant_message", text: `[bb event: ${ev.type}] ${ev.data ?? ""}` },
      createdAt: at,
    });
  }

  return out;
}

export function scanBb(dbPath: string, limit = 200): ExternalBbThreadMeta[] {
  return scanBbThreads(dbPath, { limit });
}

export function loadBbChildren(dbPath: string, rootThreadId: string): ExternalChildRef[] {
  return readBbThreadChildrenTree(dbPath, rootThreadId);
}

export function loadBbSession(dbPath: string, threadId: string): ParsedExternalSession | null {
  const meta = readBbThreadMeta(dbPath, threadId);
  if (!meta) return null;
  const rows: ExternalBbEventRow[] = [];
  iterateBbThreadEvents(dbPath, threadId, (ev) => {
    rows.push(ev);
  });
  const acc = createBbEventAccumulator();
  for (const ev of rows) acc.push(ev);
  return {
    id: meta.id,
    title: meta.title,
    subtitle: meta.cwd,
    model: meta.model,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messages: acc.finish(),
    events: parseBbEventStream(rows),
  };
}
