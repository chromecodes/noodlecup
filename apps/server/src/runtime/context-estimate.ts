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

export interface HandoffBudget {
  /** Whether a bounded handoff summary should be injected on model switch. */
  needsHandoff: boolean;
  /** Target character cap for `buildHandoffPrompt` (always within safe bounds). */
  maxChars: number;
  maxTurns: number;
  perMessageChars: number;
  /** Known context window of the target model, or `null` if unknown (never fabricated). */
  targetLimitTokens: number | null;
  /** Known context window of the source model, or `null` if unknown. */
  fromLimitTokens: number | null;
  reason: "smaller_window" | "exceeds_target_budget" | null;
}

const DEFAULT_HANDOFF_MAX_CHARS = 6_000;
const MIN_HANDOFF_MAX_CHARS = 1_500;
const MAX_HANDOFF_MAX_CHARS = 24_000;

/**
 * Pure sizing helper for model-switch context handoff (Bug 7).
 *
 * When switching models on an active thread:
 * - Never fabricates unknown context limits (`null` stays `null`).
 * - Allocates up to 25% of the target model's known context window (~4 chars/token),
 *   clamped to `[1_500, 24_000]` characters.
 * - Triggers a handoff when switching to a smaller context window OR when the
 *   estimated thread context exceeds 80% of the target model's known limit.
 */
export function computeHandoffBudget(opts: {
  fromModel?: string | null;
  toModel?: string | null;
  estimatedTokens: number;
  defaultMaxChars?: number;
}): HandoffBudget {
  const fromLimitTokens = knownContextWindow(opts.fromModel);
  const targetLimitTokens = knownContextWindow(opts.toModel);
  const baseMax = opts.defaultMaxChars ?? DEFAULT_HANDOFF_MAX_CHARS;

  const maxChars =
    targetLimitTokens !== null
      ? Math.max(
          MIN_HANDOFF_MAX_CHARS,
          Math.min(MAX_HANDOFF_MAX_CHARS, Math.round(targetLimitTokens * 0.25 * 4)),
        )
      : baseMax;

  // Scale turns and per-message cap proportionally to maxChars.
  const scale = maxChars / DEFAULT_HANDOFF_MAX_CHARS;
  const maxTurns = Math.max(3, Math.min(20, Math.round(8 * scale)));
  const perMessageChars = Math.max(200, Math.min(1200, Math.round(400 * scale)));

  let needsHandoff = false;
  let reason: HandoffBudget["reason"] = null;

  if (opts.estimatedTokens > 0 && targetLimitTokens !== null) {
    if (opts.estimatedTokens > targetLimitTokens * 0.8) {
      needsHandoff = true;
      reason = "exceeds_target_budget";
    } else if (fromLimitTokens !== null && targetLimitTokens < fromLimitTokens) {
      needsHandoff = true;
      reason = "smaller_window";
    }
  }

  return {
    needsHandoff,
    maxChars,
    maxTurns,
    perMessageChars,
    targetLimitTokens,
    fromLimitTokens,
    reason,
  };
}