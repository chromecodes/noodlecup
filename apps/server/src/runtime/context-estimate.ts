import type { ThreadEventRecord } from "@noodlecup/domain";

/**
 * Data-driven context-window lookup (context-limit blueprint §1).
 *
 * Case-insensitive regex rules, first match wins. Values are the published
 * context windows; anything not listed returns `null` so callers never
 * fabricate a limit for an unknown model.
 */
const CONTEXT_WINDOW_RULES: ReadonlyArray<{ pattern: RegExp; tokens: number }> = [
  { pattern: /gemini-/i, tokens: 1_000_000 },
  { pattern: /claude-/i, tokens: 200_000 },
  { pattern: /gpt-5/i, tokens: 200_000 },
  { pattern: /o3/i, tokens: 200_000 },
  { pattern: /o4/i, tokens: 200_000 },
  { pattern: /gpt-4\.1/i, tokens: 200_000 },
  { pattern: /gpt-4o/i, tokens: 128_000 },
  { pattern: /gpt-4-turbo/i, tokens: 128_000 },
  { pattern: /qwen/i, tokens: 128_000 },
  { pattern: /deepseek/i, tokens: 128_000 },
  { pattern: /glm/i, tokens: 128_000 },
  { pattern: /minimax/i, tokens: 200_000 },
  { pattern: /llama/i, tokens: 128_000 },
  { pattern: /muse/i, tokens: 128_000 },
  { pattern: /inkling/i, tokens: 128_000 },
];

/** Context window (in tokens) for a known model; `null` when unknown/empty. */
export function knownContextWindow(model: string | null | undefined): number | null {
  if (!model) return null;
  for (const rule of CONTEXT_WINDOW_RULES) {
    if (rule.pattern.test(model)) return rule.tokens;
  }
  return null;
}

/**
 * Rough token estimate from persisted thread events (~4 chars/token).
 *
 * Counts user/assistant/thinking text plus tool-call inputs and tool-result
 * output/errors. Malformed `payloadJson` and non-object payloads are skipped,
 * never thrown; lifecycle events (status/compaction/context_usage/...) carry
 * no prompt text and contribute nothing.
 */
export function estimateTokensFromEvents(events: ThreadEventRecord[]): number {
  let totalChars = 0;
  for (const event of events) {
    let payload: unknown;
    try {
      payload = JSON.parse(event.payloadJson);
    } catch {
      continue; // malformed JSON is skipped, never thrown
    }
    if (typeof payload !== "object" || payload === null) continue;
    const p = payload as Record<string, unknown>;
    switch (p.type) {
      case "user_message":
      case "assistant_delta":
      case "assistant_message":
      case "thinking":
        if (typeof p.text === "string") totalChars += p.text.length;
        break;
      case "tool_call":
        totalChars += JSON.stringify(p.input ?? "").length;
        break;
      case "tool_result":
        if (typeof p.output === "string") totalChars += p.output.length;
        if (typeof p.error === "string") totalChars += p.error.length;
        break;
      default:
        break; // lifecycle / permission / error events carry no prompt text
    }
  }
  return Math.ceil(totalChars / 4);
}