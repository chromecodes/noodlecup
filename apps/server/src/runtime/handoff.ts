import type { NormalizedEvent, ThreadEventRecord } from "@noodlecup/domain";

export interface HandoffOptions {
  /** Hard cap on the final prompt length in characters (default 6000). */
  maxChars?: number;
  /** Maximum recent user/assistant turns to include (default 8). */
  maxTurns?: number;
  /** Maximum characters kept per single message (default 400). */
  perMessageChars?: number;
  /** Maximum tool call lines to include (default 12). */
  maxToolLines?: number;
}

const DEFAULTS = { maxChars: 6000, maxTurns: 8, perMessageChars: 400, maxToolLines: 12 };

const REDACTED = "[redacted]";

/**
 * Strips credential-shaped content from free text. The handoff summary rides
 * into a *different* harness's prompt, so secrets must never survive.
 */
function redact(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_\-]{8,}\b/g, REDACTED)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/\-=@]{12,}/gi, `Bearer ${REDACTED}`)
    .replace(/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, REDACTED)
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED)
    .replace(/\bAIza[0-9A-Za-z_\-]{30,}\b/g, REDACTED);
}

function truncate(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Pure cross-harness handoff builder (blueprint §6). Synthesizes a bounded
 * summary of recent conversation state from persisted `thread_events` so a
 * thread switching to a profile with no native session can continue with
 * context. Guarantees:
 *   - output is always <= maxChars characters,
 *   - tool outputs are reduced to names/outcome markers (never raw bodies),
 *   - credential-shaped strings are redacted,
 *   - no giant payloads can leak regardless of event size.
 */
export function buildHandoffPrompt(events: ThreadEventRecord[], opts: HandoffOptions = {}): string {
  const { maxChars, maxTurns, perMessageChars, maxToolLines } = { ...DEFAULTS, ...opts };

  interface Turn { role: "user" | "assistant"; text: string }
  const turns: Turn[] = [];
  const toolLines: string[] = [];
  const pendingTools = new Map<string, number>();

  for (const record of events) {
    let e: NormalizedEvent;
    try { e = JSON.parse(record.payloadJson) as NormalizedEvent; } catch { continue; }
    switch (e.type) {
      case "user_message":
        turns.push({ role: "user", text: e.text });
        break;
      case "assistant_message":
        if (e.text.trim()) turns.push({ role: "assistant", text: e.text });
        break;
      case "tool_call": {
        if (toolLines.length >= maxToolLines) break;
        toolLines.push(`- ${truncate(e.name || "tool", 60)}`);
        pendingTools.set(e.toolCallId, toolLines.length - 1);
        break;
      }
      case "tool_result": {
        const lineIdx = pendingTools.get(e.toolCallId);
        if (lineIdx === undefined) break;
        pendingTools.delete(e.toolCallId);
        const outcome = e.isError ? "failed" : e.output !== undefined ? "ok" : "done";
        toolLines[lineIdx] = `${toolLines[lineIdx]} (${outcome})`;
        break;
      }
      default:
        break;
    }
  }

  const header =
    "The following is an automated handoff summary from a previous AI session on this " +
    "conversation. You are continuing the same conversation with a new session; use this " +
    "summary as context. It is bounded and may omit details.\n\n## Handoff summary\n";

  // Sections are emitted newest-first so the most recent context survives a
  // tight character budget; tool lines stay compact (names/outcomes only).
  const sections: string[] = [];
  let budget = maxChars - header.length;

  const recentTurns = turns.slice(-maxTurns);
  const turnParts: string[] = [];
  for (let i = recentTurns.length - 1; i >= 0; i--) {
    const turn = recentTurns[i]!;
    const label = turn.role === "user" ? "User" : "Assistant";
    turnParts.push(`### ${label}\n${truncate(redact(turn.text), perMessageChars)}`);
  }
  for (const part of turnParts) {
    if (part.length + 1 <= budget) { sections.unshift(part); budget -= part.length + 1; }
    else if (budget > 40) { sections.unshift(truncate(part, budget - 1)); budget = 0; }
  }

  if (toolLines.length) {
    const toolBlock = `### Tools used\n${toolLines.map((l) => truncate(redact(l), 120)).join("\n")}`;
    if (toolBlock.length + 1 <= budget) { sections.unshift(toolBlock); }
    else if (budget > 40) { sections.unshift(truncate(toolBlock, budget - 1)); }
  }

  let out = header + sections.join("\n\n");
  if (out.length > maxChars) out = out.slice(0, maxChars);
  return out;
}