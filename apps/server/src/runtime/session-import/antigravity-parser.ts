import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ImportedMessage, ParsedExternalSession } from "./types.js";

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
  for (const line of raw.split("\n")) {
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
    // Unknown line types (tool steps, statuses, …) are skipped honestly.
  }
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
