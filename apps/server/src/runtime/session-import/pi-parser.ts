import { closeSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedEvent } from "@noodlecup/domain";
import type { ImportedMessage, ParsedEvent, ParsedExternalSession } from "./types.js";

/**
 * Pi session parser — `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl`
 * (blueprint §1.1). STRICTLY read-only: files are opened with `readFileSync`
 * only; nothing is ever written back.
 *
 * Line types: `session` header, `model_change`, `thinking_level_change`,
 * `message` (roles: user / assistant / toolResult / system). Malformed lines
 * are skipped honestly — a corrupted session still imports its good lines.
 */

interface PiJsonlLine {
  type?: unknown;
  id?: unknown;
  timestamp?: unknown;
  cwd?: unknown;
  message?: unknown;
  provider?: unknown;
  modelId?: unknown;
  [key: string]: unknown;
}

function isoToMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string") {
      parts.push((part as { text: string }).text);
    }
  }
  return parts.join("");
}

function valueToText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" ? encoded : String(value);
}

function piErrorText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.length > 0 ? value : undefined;
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" && encoded.length > 0 ? encoded : undefined;
}

/** Media/non-text descriptor that never leaks inline base64 payloads. */
function describePiPart(part: Record<string, unknown>): string {
  const type = typeof part.type === "string" && part.type ? part.type : "part";
  const meta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(part)) {
    if (key === "type" || key === "data") continue;
    if (value === undefined) continue;
    meta[key] = value;
  }
  return Object.keys(meta).length > 0 ? `[${type}: ${JSON.stringify(meta)}]` : `[${type}]`;
}

function contentTextAndDescriptors(content: unknown): { text: string; descriptors: string[] } {
  if (typeof content === "string") return { text: content, descriptors: [] };
  if (!Array.isArray(content)) return { text: "", descriptors: [] };
  const texts: string[] = [];
  const descriptors: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      texts.push(part);
      continue;
    }
    if (!part || typeof part !== "object") continue;
    const rec = part as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") texts.push(rec.text);
    else descriptors.push(describePiPart(rec));
  }
  return { text: texts.join(""), descriptors };
}

function joinTextAndDescriptors(text: string, descriptors: string[]): string {
  if (descriptors.length === 0) return text;
  return text ? `${text}\n${descriptors.join("\n")}` : descriptors.join("\n");
}

type UsageEvent = Extract<NormalizedEvent, { type: "usage" }>;

function extractPiUsageEvent(usage: unknown): UsageEvent | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const u = usage as Record<string, unknown>;
  const event: UsageEvent = { type: "usage" };
  let any = false;
  const add = (
    key: "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens",
    value: unknown,
  ): void => {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      event[key] = value;
      any = true;
    }
  };
  add("inputTokens", u.input);
  add("outputTokens", u.output);
  add("reasoningTokens", u.reasoning);
  add("cacheReadTokens", u.cacheRead);
  add("cacheWriteTokens", u.cacheWrite);
  const cost = u.cost;
  if (cost && typeof cost === "object" && !Array.isArray(cost)) {
    const total = (cost as Record<string, unknown>).total;
    if (typeof total === "number" && Number.isFinite(total) && total >= 0) {
      event.costUsd = total;
      any = true;
    }
  }
  return any ? event : null;
}

function formatPiSystemEvent(m: Record<string, unknown>): string {
  // System content may be a plain string OR an array of `{type:"text",text}` parts
  // (the verified real shape); textOfContent handles both without dropping text.
  const content = textOfContent(m.content);
  const lines: string[] = [];
  if (content) lines.push(content);
  if (m.sections !== undefined) lines.push(JSON.stringify(m.sections));
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(m)) {
    if (key === "role" || key === "content" || key === "sections" || key === "timestamp") continue;
    if (value === undefined) continue;
    extra[key] = value;
  }
  if (Object.keys(extra).length > 0) lines.push(`metadata: ${JSON.stringify(extra)}`);
  if (lines.length === 0) lines.push("(empty)");
  return `[system] ${lines.join("\n")}`;
}

/**
 * Parse one Pi `.jsonl` session file into a normalized session. Never
 * throws: unreadable files yield an empty (honest) parse result.
 */
export function parsePiSessionFile(filePath: string): ParsedExternalSession {
  const result: ParsedExternalSession = {
    id: "",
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
  const toolOutputs = new Map<string, { output: string; isError: boolean }>();
  const toolNames = new Map<string, string>();
  // Two-pass: `toolResult` lines follow their assistant `toolCall` line, so
  // conversation messages are collected first and outputs attached afterwards.
  const collected: Array<{ msg: ImportedMessage; toolCallIds: string[] }> = [];
  let lineIndex = 0;
  for (const line of raw.split("\n")) {
    lineIndex++;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let obj: PiJsonlLine;
    try {
      obj = JSON.parse(trimmed) as PiJsonlLine;
    } catch {
      continue; // honest skip of corrupted lines
    }
    const ts = isoToMs(obj.timestamp);
    if (ts !== null) {
      if (result.createdAt === null) result.createdAt = ts;
      result.updatedAt = ts;
    }
    if (obj.type === "session") {
      if (typeof obj.id === "string" && obj.id) result.id = obj.id;
      if (typeof obj.cwd === "string" && obj.cwd) result.subtitle = obj.cwd;
      continue;
    }
    if (obj.type === "model_change") {
      const provider = typeof obj.provider === "string" ? obj.provider : "";
      const modelId = typeof obj.modelId === "string" ? obj.modelId : "";
      if (modelId) result.model = provider ? `${provider}/${modelId}` : modelId;
      continue;
    }
    if (obj.type === "thinking_level_change" || obj.type === "context_edit" || obj.type === "session_info") {
      continue; // metadata only (session config/context edits)
    }
    if (obj.type === "custom") {
      const customType = typeof obj.customType === "string" && obj.customType ? obj.customType : "custom";
      const text = `[Custom event: ${customType}]\n${valueToText(obj.data)}`;
      events.push({ event: { type: "assistant_message", text }, createdAt: ts });
      continue;
    }
    if (obj.type === "custom_message") {
      const customType = typeof obj.customType === "string" && obj.customType ? obj.customType : "custom";
      const lines = [`[custom_message: ${customType}]`];
      const content = valueToText(obj.content);
      if (content) lines.push(content);
      if (obj.details !== undefined) lines.push(`details: ${valueToText(obj.details)}`);
      if (obj.display !== undefined) lines.push(`display: ${valueToText(obj.display)}`);
      events.push({ event: { type: "assistant_message", text: lines.join("\n") }, createdAt: ts });
      continue;
    }
    if (obj.type === "compaction") {
      const compactionId = typeof obj.id === "string" && obj.id ? obj.id : undefined;
      events.push({
        event: { type: "compaction", ...(compactionId ? { compactionId } : {}), status: "completed" },
        createdAt: ts,
      });
      const summaryLines = ["[Compaction summary]"];
      if (typeof obj.summary === "string" && obj.summary) summaryLines.push(obj.summary);
      if (obj.tokensBefore !== undefined) summaryLines.push(`tokensBefore: ${String(obj.tokensBefore)}`);
      if (typeof obj.firstKeptEntryId === "string") summaryLines.push(`firstKeptEntryId: ${obj.firstKeptEntryId}`);
      if (obj.details !== undefined) summaryLines.push(`details: ${JSON.stringify(obj.details)}`);
      if (obj.fromHook === true) summaryLines.push("fromHook: true");
      if (obj.systemMessage !== undefined) summaryLines.push(`systemMessage: ${JSON.stringify(obj.systemMessage)}`);
      events.push({ event: { type: "assistant_message", text: summaryLines.join("\n") }, createdAt: ts });
      const usageEvent = extractPiUsageEvent(obj.usage);
      if (usageEvent) events.push({ event: usageEvent, createdAt: ts });
      continue;
    }
    if (obj.type !== "message" || obj.message === null || typeof obj.message !== "object") {
      const type = typeof obj.type === "string" && obj.type ? obj.type : "unknown";
      events.push({
        event: { type: "assistant_message", text: `[Pi event: ${type}]\n${JSON.stringify(obj)}` },
        createdAt: ts,
      });
      continue;
    }
    const m = obj.message as Record<string, unknown>;
    const role = m.role;
    const msgTs = isoToMs(m.timestamp) ?? ts;
    if (role === "toolResult") {
      const callId = typeof m.toolCallId === "string" ? m.toolCallId : "";
      if (callId) {
        toolOutputs.set(callId, {
          output: textOfContent(m.content),
          isError: m.isError === true,
        });
      }
      const parts = contentTextAndDescriptors(m.content);
      const output = joinTextAndDescriptors(parts.text, parts.descriptors);
      const eventError = piErrorText(m.error) ?? piErrorText(m.errorMessage);
      const name =
        typeof m.toolName === "string" && m.toolName
          ? m.toolName
          : callId
            ? toolNames.get(callId)
            : undefined;
      const toolResultEvent: NormalizedEvent = {
        type: "tool_result",
        toolCallId: callId || `toolResult_${lineIndex}`,
        ...(name ? { name } : {}),
        ...(output ? { output } : {}),
        ...(eventError !== undefined ? { error: eventError } : {}),
        isError: m.isError === true || eventError !== undefined,
      };
      events.push({ event: toolResultEvent, createdAt: msgTs });
      continue;
    }
    if (role === "system") {
      events.push({
        event: { type: "assistant_message", text: formatPiSystemEvent(m) },
        createdAt: msgTs,
      });
      continue;
    }
    if (role !== "user" && role !== "assistant") {
      events.push({
        event: {
          type: "assistant_message",
          text: `[Pi message: ${typeof role === "string" ? role : "unknown"}]\n${JSON.stringify(m)}`,
        },
        createdAt: msgTs,
      });
      continue;
    }
    const content = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [];
    const text = textOfContent(m.content);
    const thinkingParts = content
      .filter(
        (p) =>
          p.type === "thinking" &&
          (typeof p.text === "string" || typeof p.thinking === "string"),
      )
      .map((p) => {
        if (typeof p.text === "string" && p.text.length > 0) return p.text;
        return typeof p.thinking === "string" ? p.thinking : "";
      })
      .filter((s) => s.length > 0);
    const toolCallIds: string[] = [];
    for (const p of content) {
      if (p.type === "toolCall" && typeof p.id === "string") {
        toolCallIds.push(p.id);
        if (typeof p.name === "string") toolNames.set(p.id, p.name);
      }
    }
    const msg: ImportedMessage = {
      role,
      text,
      ...(thinkingParts.length > 0 ? { thinking: thinkingParts.join("\n\n") } : {}),
      createdAt: msgTs,
    };
    if (role === "assistant") {
      if (typeof m.model === "string" && m.model) msg.model = m.model;
      const usage = m.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        const cost = usage.cost as Record<string, unknown> | undefined;
        msg.usage = {
          inputTokens: typeof usage.input === "number" ? usage.input : null,
          outputTokens: typeof usage.output === "number" ? usage.output : null,
          // Real Pi fields (verified on disk): reasoning, cacheRead, cacheWrite.
          reasoningTokens: typeof usage.reasoning === "number" ? usage.reasoning : null,
          cacheReadTokens: typeof usage.cacheRead === "number" ? usage.cacheRead : null,
          cacheWriteTokens: typeof usage.cacheWrite === "number" ? usage.cacheWrite : null,
          costUsd: cost && typeof cost.total === "number" ? cost.total : null,
        };
      }
    }
    collected.push({ msg, toolCallIds });

    // Lossless chronological event stream: preserve every content part in order.
    if (role === "user") {
      const parts = contentTextAndDescriptors(m.content);
      const eventText = joinTextAndDescriptors(parts.text, parts.descriptors);
      if (eventText) {
        events.push({ event: { type: "user_message", text: eventText }, createdAt: msgTs });
      }
      continue;
    }
    if (typeof m.content === "string") {
      if (m.content) {
        events.push({ event: { type: "assistant_message", text: m.content }, createdAt: msgTs });
      }
    } else if (Array.isArray(m.content)) {
      let partIndex = 0;
      for (const part of m.content) {
        partIndex++;
        if (!part || typeof part !== "object") {
          const str = typeof part === "string" ? part : valueToText(part);
          if (str) events.push({ event: { type: "assistant_message", text: str }, createdAt: msgTs });
          continue;
        }
        const rec = part as Record<string, unknown>;
        if (rec.type === "thinking") {
          const thinking =
            typeof rec.text === "string" && rec.text.length > 0
              ? rec.text
              : typeof rec.thinking === "string"
                ? rec.thinking
                : typeof rec.text === "string"
                  ? rec.text
                  : "";
          if (thinking) {
            events.push({ event: { type: "thinking", text: thinking }, createdAt: msgTs });
          }
          continue;
        }
        if (rec.type === "text") {
          if (typeof rec.text === "string" && rec.text.length > 0) {
            events.push({ event: { type: "assistant_message", text: rec.text }, createdAt: msgTs });
          }
          continue;
        }
        if (rec.type === "toolCall") {
          const callId =
            typeof rec.id === "string" && rec.id ? rec.id : `toolCall_${lineIndex}_${partIndex}`;
          const name = typeof rec.name === "string" && rec.name ? rec.name : "tool";
          if (typeof rec.id === "string" && rec.id && typeof rec.name === "string") {
            toolNames.set(rec.id, rec.name);
          }
          let input: unknown;
          if (typeof rec.arguments === "string") {
            try {
              input = JSON.parse(rec.arguments) as unknown;
            } catch {
              input = rec.arguments;
            }
          } else if (rec.arguments !== undefined) {
            input = rec.arguments;
          }
          events.push({
            event: {
              type: "tool_call",
              toolCallId: callId,
              name,
              ...(input !== undefined ? { input } : {}),
            },
            createdAt: msgTs,
          });
          continue;
        }
        events.push({
          event: { type: "assistant_message", text: describePiPart(rec) },
          createdAt: msgTs,
        });
      }
    } else if (m.content !== undefined && m.content !== null) {
      events.push({
        event: { type: "assistant_message", text: valueToText(m.content) },
        createdAt: msgTs,
      });
    }
    const usageEvent = extractPiUsageEvent(m.usage);
    if (usageEvent) events.push({ event: usageEvent, createdAt: msgTs });
  }
  for (const { msg, toolCallIds } of collected) {
    result.messages.push(
      toolCallIds.length === 0
        ? msg
        : {
            ...msg,
            tools: toolCallIds.map((callId) => {
              const recorded = toolOutputs.get(callId);
              return {
                id: callId,
                name: toolNames.get(callId) ?? "tool",
                ...(recorded ? { output: recorded.output, isError: recorded.isError } : {}),
              };
            }),
          },
    );
  }
  result.events = events;
  if (!result.id) {
    // Fallback: filename stem after the leading timestamp segment.
    const stem = filePath.split("/").pop() ?? "";
    const underscore = stem.indexOf("_");
    result.id = underscore > 0 ? stem.slice(underscore + 1).replace(/\.jsonl$/, "") : stem.replace(/\.jsonl$/, "");
  }
  return result;
}

/**
 * Discover Pi session files under the allowlisted sessions root.
 * Returns `{ files, error }`; a missing root is an honest empty result.
 */
export function discoverPiSessionFiles(
  sessionsDir: string,
  opts: { limit?: number } = {},
): { files: Array<{ path: string; id: string }>; error: string | null } {
  const out: Array<{ path: string; id: string }> = [];
  let error: string | null = null;
  const limit = Math.max(1, opts.limit ?? 200);
  try {
    const projectDirs = readdirSync(sessionsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    outer: for (const dir of projectDirs) {
      let files: string[];
      try {
        files = readdirSync(join(sessionsDir, dir.name)).filter((f) => f.endsWith(".jsonl"));
      } catch {
        continue;
      }
      for (const f of files) {
        if (out.length >= limit) break outer;
        const path = join(sessionsDir, dir.name, f);
        // Canonical session id = the `session` header id (matches
        // parsePiSessionFile); the filename stem is the stable fallback.
        out.push({ path, id: piHeaderId(path) ?? f.replace(/\.jsonl$/, "") });
      }
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") error = e instanceof Error ? e.message : String(e);
  }
  return { files: out, error };
}

/** Read only the first JSONL line to recover the header session id (cheap). */
function piHeaderId(path: string): string | null {
  try {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(4096);
      const bytes = readSync(fd, buf, 0, buf.length, 0);
      const firstLine = buf.subarray(0, bytes).toString("utf-8").split("\n", 1)[0] ?? "";
      const obj = JSON.parse(firstLine) as { type?: unknown; id?: unknown };
      if (obj.type === "session" && typeof obj.id === "string" && obj.id) return obj.id;
    } finally {
      closeSync(fd);
    }
  } catch {
    /* honest fallback to filename stem */
  }
  return null;
}

/** True when the path exists and is a regular file (containment helper). */
export function isReadableFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
