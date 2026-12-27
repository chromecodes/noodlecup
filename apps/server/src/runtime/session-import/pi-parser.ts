import { closeSync, openSync, readFileSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ImportedMessage, ParsedExternalSession } from "./types.js";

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
  const toolOutputs = new Map<string, { output: string; isError: boolean }>();
  const toolNames = new Map<string, string>();
  // Two-pass: `toolResult` lines follow their assistant `toolCall` line, so
  // conversation messages are collected first and outputs attached afterwards.
  const collected: Array<{ msg: ImportedMessage; toolCallIds: string[] }> = [];
  for (const line of raw.split("\n")) {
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
    if (obj.type !== "message" || obj.message === null || typeof obj.message !== "object") continue;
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
      continue;
    }
    if (role !== "user" && role !== "assistant") continue; // system lines are not conversation turns
    const content = Array.isArray(m.content) ? (m.content as Array<Record<string, unknown>>) : [];
    const text = textOfContent(m.content);
    const thinkingParts = content
      .filter((p) => p.type === "thinking" && typeof p.text === "string")
      .map((p) => p.text as string);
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
