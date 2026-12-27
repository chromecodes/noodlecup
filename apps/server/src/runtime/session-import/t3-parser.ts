import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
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
import type { ImportedMessage, ImportedToolCall, ParsedExternalSession } from "./types.js";

/**
 * Pure parser + thin read-only loader for T3 Code (`~/.t3/userdata/statev2.sqlite`).
 * All SQLite access stays inside `packages/db/src/external-session-reader.ts`.
 *
 * Verified live payload shapes:
 * - messages: `payload_json.text` with `role` (`user` | `assistant`)
 * - turn items: `reasoning` (`text`), `command_execution` (`output`/`exitCode`),
 *   `dynamic_tool` (`toolName`/`output`), `file_change` (`fileName`/`operation`)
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

function parseTurnItem(item: ExternalT3TurnItemRow): { thinking?: string; tool?: ImportedToolCall } {
  const payload = safeJson(item.payloadJson);
  const type = typeof payload.type === "string" ? payload.type : "";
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
  };
}
