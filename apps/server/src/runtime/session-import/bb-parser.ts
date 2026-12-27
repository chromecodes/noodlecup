import {
  MAX_IMPORTED_TOOL_OUTPUT_CHARS,
  iterateBbThreadEvents,
  readBbThreadChildrenTree,
  readBbThreadMeta,
  scanBbThreads,
  truncateWithMarker,
  type ExternalBbEventRow,
  type ExternalBbThreadMeta,
  type ExternalChildRef,
} from "@noodlecup/db";
import type { ImportedMessage, ImportedToolCall, ParsedExternalSession } from "./types.js";

/**
 * Pure parser + thin read-only loader for `bb` (`~/.bb/bb.db`) threads.
 * All SQLite access stays inside `packages/db/src/external-session-reader.ts`.
 *
 * Verified live event shapes:
 * - `client/turn/requested`: `data.input` array of `{ type: 'text', text: string }`
 * - `item/completed` + `item_kind = 'agentMessage'`: `data.item.text`
 * - `item/completed` + `item_kind = 'reasoning'`: `data.item.summary` / `content`
 * - `item/completed` + `item_kind` in `commandExecution | toolCall | fileChange | fileRead | search`
 */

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

export function scanBb(dbPath: string, limit = 200): ExternalBbThreadMeta[] {
  return scanBbThreads(dbPath, { limit });
}

export function loadBbChildren(dbPath: string, rootThreadId: string): ExternalChildRef[] {
  return readBbThreadChildrenTree(dbPath, rootThreadId);
}

export function loadBbSession(dbPath: string, threadId: string): ParsedExternalSession | null {
  const meta = readBbThreadMeta(dbPath, threadId);
  if (!meta) return null;
  const acc = createBbEventAccumulator();
  iterateBbThreadEvents(dbPath, threadId, (ev) => acc.push(ev));
  return {
    id: meta.id,
    title: meta.title,
    subtitle: meta.cwd,
    model: meta.model,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messages: acc.finish(),
  };
}
