import { describe, it, expect } from "vitest";
import type { ThreadEventRecord } from "@noodlecup/domain";
import { computeHandoffBudget, estimateTokensFromEvents, knownContextWindow } from "./context-estimate.js";

/** Build a persisted event record; `raw` writes payloadJson verbatim (malformed cases). */
function rec(seq: number, payload: unknown, raw = false): ThreadEventRecord {
  const type = typeof payload === "object" && payload !== null ? String((payload as { type?: unknown }).type ?? "?") : "?";
  return {
    id: `evt-${seq}`,
    threadId: "thr-1",
    seq,
    actorId: "user",
    type,
    payloadJson: raw ? String(payload) : JSON.stringify(payload),
    createdAt: 0,
  };
}

describe("knownContextWindow", () => {
  it("maps Gemini to 1M", () => {
    expect(knownContextWindow("gemini-2.5-pro")).toBe(1_000_000);
    expect(knownContextWindow("gemini-2.0-flash")).toBe(1_000_000);
    expect(knownContextWindow("google/gemini-2.5-flash")).toBe(1_000_000);
  });

  it("maps Claude to 200k", () => {
    expect(knownContextWindow("claude-sonnet-4-5")).toBe(200_000);
    expect(knownContextWindow("claude-3-5-haiku-20241022")).toBe(200_000);
    expect(knownContextWindow("anthropic/claude-opus-4")).toBe(200_000);
  });

  it("maps GPT-5 / o3 / o4 / gpt-4.1 to 200k", () => {
    expect(knownContextWindow("gpt-5")).toBe(200_000);
    expect(knownContextWindow("gpt-5-codex")).toBe(200_000);
    expect(knownContextWindow("o3")).toBe(200_000);
    expect(knownContextWindow("o3-mini")).toBe(200_000);
    expect(knownContextWindow("o4-mini")).toBe(200_000);
    expect(knownContextWindow("gpt-4.1")).toBe(200_000);
    expect(knownContextWindow("gpt-4.1-mini")).toBe(200_000);
  });

  it("maps GPT-4o / gpt-4-turbo to 128k", () => {
    expect(knownContextWindow("gpt-4o")).toBe(128_000);
    expect(knownContextWindow("gpt-4o-mini")).toBe(128_000);
    expect(knownContextWindow("gpt-4-turbo")).toBe(128_000);
  });

  it("maps Qwen / DeepSeek / GLM / Llama / Muse / Inkling to 128k, case-insensitively", () => {
    expect(knownContextWindow("qwen3-coder")).toBe(128_000);
    expect(knownContextWindow("Qwen2.5-72B-Instruct")).toBe(128_000);
    expect(knownContextWindow("deepseek-chat")).toBe(128_000);
    expect(knownContextWindow("deepseek-r1")).toBe(128_000);
    expect(knownContextWindow("glm-4.7")).toBe(128_000);
    expect(knownContextWindow("llama-3.3-70b-versatile")).toBe(128_000);
    expect(knownContextWindow("Llama-4-scout")).toBe(128_000);
    expect(knownContextWindow("muse-spark-1")).toBe(128_000);
    expect(knownContextWindow("inkling-1")).toBe(128_000);
  });

  it("maps MiniMax to 200k", () => {
    expect(knownContextWindow("minimax-m2")).toBe(200_000);
    expect(knownContextWindow("MiniMax-Text-01")).toBe(200_000);
  });

  it("returns null for unknown, empty, or missing models", () => {
    expect(knownContextWindow("some-mystery-model")).toBeNull();
    expect(knownContextWindow("mock-1")).toBeNull();
    expect(knownContextWindow("")).toBeNull();
    expect(knownContextWindow(null)).toBeNull();
    expect(knownContextWindow(undefined)).toBeNull();
  });
});

describe("estimateTokensFromEvents", () => {
  it("returns 0 for empty events", () => {
    expect(estimateTokensFromEvents([])).toBe(0);
  });

  it("estimates ~4 chars/token for a single user message", () => {
    expect(estimateTokensFromEvents([rec(1, { type: "user_message", text: "a".repeat(40) })])).toBe(10);
  });

  it("rounds up partial tokens", () => {
    expect(estimateTokensFromEvents([rec(1, { type: "user_message", text: "a" })])).toBe(1);
    expect(estimateTokensFromEvents([rec(1, { type: "user_message", text: "abcde" })])).toBe(2);
  });

  it("accumulates across user, assistant delta/message, and thinking events", () => {
    const events = [
      rec(1, { type: "user_message", text: "a".repeat(40) }), // 40 chars -> 10
      rec(2, { type: "assistant_delta", text: "b".repeat(80) }), // 80 chars -> 20
      rec(3, { type: "assistant_message", text: "c".repeat(40) }), // 40 chars -> 10
      rec(4, { type: "thinking", text: "d".repeat(40) }), // 40 chars -> 10
    ];
    expect(estimateTokensFromEvents(events)).toBe(50);
  });

  it("counts tool_call inputs via JSON.stringify and tool_result output+error", () => {
    const events = [
      rec(1, { type: "tool_call", toolCallId: "t1", name: "sh", input: { q: "cat" } }), // '{"q":"cat"}' = 11 chars
      rec(2, { type: "tool_call", toolCallId: "t2", name: "sh" }), // no input -> '""' = 2 chars
      rec(3, { type: "tool_result", toolCallId: "t1", output: "m".repeat(40), error: "e".repeat(40) }), // 80 chars -> 20
    ];
    expect(estimateTokensFromEvents(events)).toBe(Math.ceil((11 + 2 + 80) / 4));
  });

  it("sums a realistic mix exactly", () => {
    const events = [
      rec(1, { type: "user_message", text: "hello" }), // 5
      rec(2, { type: "assistant_delta", text: "world!!!" }), // 8
      rec(3, { type: "thinking", text: "hmm" }), // 3
      rec(4, { type: "tool_call", toolCallId: "t1", name: "sh", input: { q: "cat" } }), // 11
      rec(5, { type: "tool_result", toolCallId: "t1", output: "meow", error: "x" }), // 4 + 1
    ];
    // (5 + 8 + 3 + 11 + 4 + 1) / 4 = 8
    expect(estimateTokensFromEvents(events)).toBe(8);
  });

  it("ignores lifecycle, permission, status, and error events", () => {
    const events = [
      rec(1, { type: "status", status: "running" }),
      rec(2, { type: "compaction", compactionId: "c1", status: "started" }),
      rec(3, { type: "context_usage", usedTokens: 100, limitTokens: 200, usedPct: 50 }),
      rec(4, { type: "permission_request", requestId: "r1", title: "Allow?" }),
      rec(5, { type: "permission_response", requestId: "r1", decision: "allow" }),
      rec(6, { type: "error", message: "boom" }),
      rec(7, { type: "handoff", profileName: "pi" }),
    ];
    expect(estimateTokensFromEvents(events)).toBe(0);
  });

  it("survives malformed JSON and non-object payloads", () => {
    const events = [
      rec(1, "{not valid json", true),
      rec(2, "42", true),
      rec(3, "null", true),
      rec(4, { type: "user_message", text: "a".repeat(40) }),
      rec(5, "", true),
    ];
    expect(estimateTokensFromEvents(events)).toBe(10);
  });

  it("treats non-string text and missing fields as zero", () => {
    const events = [
      rec(1, { type: "user_message", text: 42 }),
      rec(2, { type: "assistant_delta" }),
      rec(3, { type: "tool_result", toolCallId: "t1" }),
      rec(4, { type: "unknown_future_type", text: "a".repeat(40) }),
    ];
    expect(estimateTokensFromEvents(events)).toBe(0);
  });
});

describe("computeHandoffBudget (Bug 7)", () => {
  it("triggers a handoff when switching to a smaller context window", () => {
    const budget = computeHandoffBudget({
      fromModel: "gemini-2.5-pro",
      toModel: "gpt-4o",
      estimatedTokens: 5_000,
    });
    expect(budget.needsHandoff).toBe(true);
    expect(budget.reason).toBe("smaller_window");
    expect(budget.fromLimitTokens).toBe(1_000_000);
    expect(budget.targetLimitTokens).toBe(128_000);
    expect(budget.maxChars).toBe(24_000);
  });

  it("triggers when estimated context exceeds 80% of target window", () => {
    const budget = computeHandoffBudget({
      fromModel: "gpt-4o",
      toModel: "gpt-4o-mini",
      estimatedTokens: 110_000,
    });
    expect(budget.needsHandoff).toBe(true);
    expect(budget.reason).toBe("exceeds_target_budget");
  });

  it("does not trigger when upgrading to a larger window well within budget", () => {
    const budget = computeHandoffBudget({
      fromModel: "gpt-4o",
      toModel: "gemini-2.5-pro",
      estimatedTokens: 10_000,
    });
    expect(budget.needsHandoff).toBe(false);
    expect(budget.reason).toBeNull();
  });

  it("stays honest when target model context window is unknown", () => {
    const budget = computeHandoffBudget({
      fromModel: "gemini-2.5-pro",
      toModel: "mystery-model",
      estimatedTokens: 50_000,
    });
    expect(budget.targetLimitTokens).toBeNull();
    expect(budget.needsHandoff).toBe(false);
    expect(budget.maxChars).toBe(6_000);
  });
});